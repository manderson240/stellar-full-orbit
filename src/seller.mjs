import express from 'express';
import { parseTerms } from './terms.mjs';
import { parseJobHeader, formatJobHeader, JobHeaderError } from './arl-job.mjs';
import { parseSpec, explainTx, SpecError } from './policy.mjs';
import { deliverableOf } from './deliverable.mjs';

// The selling side of arl-escrow (spec v0.2.0 sections 3 and 4). Chain access and the transaction
// source are injected, so the checks run without keys or network.

export const MARGIN_SECONDS = 600;

/** Amendment 8c: the vote window must close, with margin, before the kernel lets anyone refund. */
export const safeToSubmit = (now, voteWindow, expiresAt, margin = MARGIN_SECONDS) =>
  now + voteWindow + margin < expiresAt;

/** A failed contract read with this error number is the buyer's mistake, so it is a refusal. Anything else stays a 500. */
const refuseOn = (code, error) => (e) => {
  throw String(e.message).includes(`Error(Contract, #${code})`) ? new Refusal(error) : e;
};

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

class Refusal extends Error {
  constructor(error, status = 402) {
    super(error);
    this.status = status;
  }
}

/**
 * @param {object} o
 * @param {object} o.terms        a 402 body from buildTerms
 * @param {object} o.chain        getJob, getConfig, getToken, now, approveCommittee, waitAccepted, submit, decline
 * @param {Function} o.fetchTx    (source, hash) => tx JSON or null
 * @param {Set<string>} [o.used]  job keys already served
 */
export function createSeller({ terms, chain, fetchTx, used = new Set(), margin = MARGIN_SECONDS }) {
  const t = parseTerms(terms);
  const x = t.extra;
  const pending = [];
  const failures = [];

  async function check(headerValue) {
    let h;
    try {
      h = parseJobHeader(headerValue);
    } catch (e) {
      if (e instanceof JobHeaderError) throw new Refusal(`bad X-ARL-Job: ${e.message}`);
      throw e;
    }
    if (h.network !== t.network || h.contract !== x.jobs) throw new Refusal('job is not on the chain and escrow in the terms');
    const job = await chain.getJob(h.jobId).catch(refuseOn(1, 'no such job on the kernel'));
    if (job.state !== 'Funded') throw new Refusal(`job status is ${job.state}, not Funded`);
    if (job.provider !== t.payTo) throw new Refusal('job provider is not payTo');
    if (job.evaluator !== x.evaluator) throw new Refusal('job evaluator is not extra.evaluator');
    if (job.budget !== t.amount) throw new Refusal('job budget is not the amount');
    const cfg = await chain.getConfig(h.jobId).catch(refuseOn(4, 'job is not configured on the evaluator'));
    if (cfg.specHash !== x.specHash) throw new Refusal('configured specHash differs from the terms');
    if (cfg.threshold !== x.threshold) throw new Refusal('configured threshold differs from the terms');
    if (!same(cfg.committee, x.committee)) throw new Refusal('configured committee differs from the terms');
    if (x.asset && (await chain.getToken(h.contract)) !== x.asset) throw new Refusal('kernel token is not extra.asset');
    const now = await chain.now();
    if (Number(cfg.voteWindow) !== Number(x.voteWindow)) throw new Refusal('configured voteWindow differs from the terms');
    if (job.expiresAt - now < Number(x.voteWindow) + Number(x.challengeWindow)) {
      throw new Refusal('time left before expiry does not cover the vote and challenge windows');
    }
    let spec;
    try {
      spec = parseSpec(cfg.spec);
    } catch (e) {
      if (e instanceof SpecError) throw new Refusal(`spec refused: ${e.message}`);
      throw e;
    }
    let tx;
    try {
      tx = await fetchTx(spec.source, spec.tx_hash);
    } catch {
      throw new Refusal('transaction source could not be read');
    }
    if (!tx) throw new Refusal('transaction is not readable at the source');
    return { h, job, cfg, spec, tx };
  }

  const app = express();
  app.get('/explain', async (req, res) => {
    const header = req.get('X-ARL-Job');
    if (!header) return res.status(402).json(terms);
    try {
      const { h, job, cfg, spec, tx } = await check(header);
      const key = formatJobHeader(h);
      if (used.has(key)) throw new Refusal('job already used', 409);
      used.add(key);
      let deliverable;
      let manifest;
      try {
        if (!safeToSubmit(await chain.now(), Number(x.voteWindow), job.expiresAt, margin)) {
          await chain.decline(h.jobId);
          throw new Refusal('job expires too soon to settle, declined');
        }
        manifest = explainTx(spec, cfg.specHash, tx); // before any commitment, so a throw leaves the job free
        deliverable = deliverableOf(manifest);
        await chain.approveCommittee(h.jobId);
      } catch (e) {
        if (!(e instanceof Refusal)) used.delete(key);
        throw e;
      }
      pending.push(submitWhenAccepted(h.jobId, job.expiresAt, deliverable).catch((e) => {
        failures.push(e);
        console.error(`seller: submit path failed for job ${key}: ${e.message}`);
        return 'failed';
      }));
      res.set('X-ARL-Job', header).set('X-ARL-Deliverable', deliverable).status(200).json(manifest);
    } catch (e) {
      if (!(e instanceof Refusal)) {
        console.error(`seller: request failed: ${e.message}`); // the buyer gets no detail
        return res.status(500).json({ error: 'seller failure' });
      }
      const body = e.status === 402 ? { ...terms, error: e.message } : { error: e.message };
      res.status(e.status).json(body);
    }
  });

  // Step 3 of section 4: submit once the committee has accepted. The time rule is checked again
  // here because the wait takes time, and a late submit would lose the race to claim_refund.
  async function submitWhenAccepted(jobId, expiresAt, deliverable) {
    await chain.waitAccepted(jobId, x.threshold);
    if (!safeToSubmit(await chain.now(), Number(x.voteWindow), expiresAt, margin)) {
      await chain.decline(jobId);
      return 'declined';
    }
    await chain.submit(jobId, deliverable);
    return 'submitted';
  }

  return { app, check, failures, settled: () => Promise.all(pending) };
}
