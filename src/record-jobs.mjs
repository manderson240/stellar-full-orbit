import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { buildTerms } from './terms.mjs';
import { createSeller } from './seller.mjs';
import { formatJobHeader } from './arl-job.mjs';
import { deliverableOf } from './deliverable.mjs';
import { keccakHex, keccak256, toHex } from './keccak.mjs';
import { runMember, runKeeper } from './member.mjs';
import { fetchTx as horizonTx } from './horizon.mjs';
import { specBytes, parseSpec, explainTx } from './policy.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SNAPSHOT = 'docs/snapshot/testnet.json';
const KINDS = ['approved', 'rejected', 'declined', 'expired', 'late-submit'];
const END_STATE = { approved: 'Completed', rejected: 'Rejected', declined: 'Rejected', expired: 'Expired', 'late-submit': 'Expired' };
const SHORT_EXPIRY = 150; // seconds, for the two jobs that must pass their expiry

/** True only when `f` throws and the error text names the expected contract error. Else false with the raw text. */
async function refusedWith(f, expected) {
  try {
    await f();
    return { ok: false, error: 'the call succeeded' };
  } catch (e) {
    const error = String(e.message ?? e).slice(0, 300);
    return { ok: expected.test(error), error };
  }
}

/**
 * Runs five jobs on the deployed contracts and writes docs/jobs.json and docs/snapshot/testnet.json.
 *   approved, rejected (provider submits a wrong result), declined, expired, and the late submit
 *   refund race (submit near expiry, claim_refund wins, a late vote and a late finalize both fail).
 * `chain` is the object from chain.mjs. Each job is written to disk once the kernel shows its expected end state.
 */
export async function recordJobs({ chain, d, fetchTx = horizonTx, log = console.log, root = ROOT, listen = (app) => app.listen(0), resume = false }) {
  const spec = specBytes(JSON.parse(readFileSync(`${root}docs/spec.json`, 'utf8')));
  if (toHex(keccak256(spec)) !== d.specHash) throw new Error('docs/spec.json does not hash to specHash in docs/deployments.json');
  const terms = buildTerms(d);
  const [m1, m2] = d.committee;
  let recorded = [];
  let snapJobs = [];
  const jobsPath = `${root}docs/jobs.json`;
  if (existsSync(jobsPath)) {
    const prior = JSON.parse(readFileSync(jobsPath, 'utf8')).jobs ?? [];
    if (prior.length > 0 && !resume) throw new Error(`docs/jobs.json already holds ${prior.length} jobs. Refusing to overwrite them. Pass --resume to add the missing kinds.`);
    if (prior.length > 0) {
      const file = JSON.parse(readFileSync(jobsPath, 'utf8'));
      const snap = JSON.parse(readFileSync(`${root}${SNAPSHOT}`, 'utf8'));
      for (const [name, doc] of [['docs/jobs.json', file], [SNAPSHOT, snap]]) {
        if (doc.network !== d.network || doc.kernel !== d.jobs || doc.evaluator !== d.evaluator) {
          throw new Error(`${name} was recorded on another network, kernel or evaluator than docs/deployments.json. Refusing to resume. Move the old file away if you redeployed.`);
        }
      }
      recorded = prior;
      snapJobs = snap.jobs;
    }
  }
  const done = (kind) => recorded.some((j) => j.kind === kind);

  const open = async (label, expiresIn) => {
    const expiresAt = (await chain.now()) + Number(expiresIn);
    const r = await chain.open({
      client: d.buyer, provider: d.payTo, budget: d.amount, expiresAt, taskHash: keccakHex(`task:${label}`), specUri: d.specUri,
      spec, specHash: d.specHash, committee: d.committee, threshold: d.threshold, voteWindow: d.voteWindow,
    });
    log(`${label}: opened job ${r.jobId}`);
    return { jobId: r.jobId, openTx: r.txHash, expiresAt };
  };
  const members = (jobId) => [m1, m2].map((member) => runMember({ chain, jobId, member, fetchTx, sleep: (ms) => chain.sleep(ms) }));
  const sleepUntil = async (t) => { while ((await chain.now()) < t) await chain.sleep(4000); };
  const specDoc = parseSpec(spec);
  const honest = async () => {
    const tx = await fetchTx(specDoc.source, specDoc.tx_hash);
    return explainTx(specDoc, d.specHash, tx);
  };
  const finish = async (o, { kind, outcome, manifest = null, voteTxs = [], settleTx, notes }) => {
    const [job, cfg] = [await chain.getJob(o.jobId), await chain.getConfig(o.jobId)];
    if (job.state !== END_STATE[kind]) throw new Error(`job ${o.jobId} (${kind}) is ${job.state}, expected ${END_STATE[kind]}. It was not recorded.`);
    recorded.push({ kind, jobId: o.jobId, outcome, kernelState: job.state, openTx: o.openTx, voteTxs, settleTx, snapshot: SNAPSHOT, ...(notes ? { notes } : {}) });
    snapJobs.push({
      jobId: o.jobId, outcome, workHash: job.workHash, manifest, committeeSize: cfg.committee.length, threshold: cfg.threshold,
      approvals: cfg.approvals, rejections: cfg.rejections, settleTx,
    });
    mkdirSync(dirname(`${root}${SNAPSHOT}`), { recursive: true });
    writeFileSync(`${root}docs/jobs.json`, JSON.stringify({ schema: 1, status: recorded.length === KINDS.length ? 'recorded' : 'partial', network: d.network, kernel: d.jobs, evaluator: d.evaluator, jobs: recorded }, null, 2) + '\n');
    const snapshot = { network: d.network, kernel: d.jobs, evaluator: d.evaluator, jobs: snapJobs };
    writeFileSync(`${root}${SNAPSHOT}`, JSON.stringify(snapshot, null, 2) + '\n');
    writeFileSync(`${root}${SNAPSHOT}.keccak256`, deliverableOf(snapshot) + '\n');
    log(`${o.jobId}: ${outcome}, kernel state ${job.state}`);
  };

  // 1. approved: the real seller answers, two members approve, the keeper finalizes.
  if (!done('approved')) {
    const o = await open('approved', d.expiresIn);
    const seller = createSeller({ terms, chain, fetchTx });
    const server = listen(seller.app);
    let manifest;
    try {
      const header = formatJobHeader({ network: d.network, contract: d.jobs, jobId: o.jobId });
      const res = await fetch(`http://127.0.0.1:${server.address().port}/explain`, { headers: { 'X-ARL-Job': header } });
      if (res.status !== 200) throw new Error(`seller answered ${res.status}: ${await res.text()}`);
      manifest = await res.json();
      await Promise.all([...members(o.jobId), seller.settled()]);
    } finally {
      server.close();
    }
    const k = await runKeeper({ chain, jobId: o.jobId });
    await finish(o, { kind: 'approved', outcome: 'completed', manifest, settleTx: k.txHash });
  }

  // 2. rejected: the provider submits the hash of a wrong manifest, honest members reject.
  if (!done('rejected')) {
    const o = await open('rejected', d.expiresIn);
    await chain.approveCommittee(o.jobId);
    const wrong = { ...(await honest()), fee_charged: '1' };
    const memberRuns = members(o.jobId);
    await chain.waitAccepted(o.jobId, d.threshold);
    await chain.submit(o.jobId, deliverableOf(wrong));
    await Promise.all(memberRuns);
    const k = await runKeeper({ chain, jobId: o.jobId });
    await finish(o, { kind: 'rejected', outcome: 'rejected', manifest: wrong, settleTx: k.txHash });
  }

  // 3. declined: the provider refuses a funded job and the client is refunded at once.
  if (!done('declined')) {
    const o = await open('declined', d.expiresIn);
    const r = await chain.decline(o.jobId);
    await finish(o, { kind: 'declined', outcome: 'declined', settleTx: r.txHash });
  }

  // 4. expired: nobody acts, anyone claims the refund after expiry.
  if (!done('expired')) {
    const o = await open('expired', SHORT_EXPIRY);
    await sleepUntil(o.expiresAt);
    const r = await chain.claimRefund(o.jobId);
    await finish(o, { kind: 'expired', outcome: 'expired', settleTx: r.txHash });
  }

  // 5. late submit refund race: the provider submits close to expiry, claim_refund wins.
  if (!done('late-submit')) {
    const o = await open('late-submit', SHORT_EXPIRY);
    await chain.approveCommittee(o.jobId);
    await chain.accept(o.jobId, m1);
    await sleepUntil(o.expiresAt - 30);
    const manifest = await honest();
    await chain.submit(o.jobId, deliverableOf(manifest));
    await sleepUntil(o.expiresAt);
    // After expiry and before the refund the job is still Submitted, so the contract answers Expired.
    const lateVote = await refusedWith(() => chain.vote(o.jobId, m1, true, deliverableOf(manifest), deliverableOf(manifest)), /\bExpired\b|Contract, #18\b/);
    const refund = await chain.claimRefund(o.jobId);
    // After the refund the job is Expired in the kernel, so the evaluator's own finalize check answers BadState (#3).
    const lateFinalize = await refusedWith(() => chain.finalize(o.jobId), /\bBadState\b|Contract, #3\b/);
    await finish(o, {
      kind: 'late-submit', outcome: 'expired-after-late-submit', manifest, settleTx: refund.txHash,
      notes: {
        lateVoteRefused: lateVote.ok, lateFinalizeRefused: lateFinalize.ok,
        ...(lateVote.ok ? {} : { lateVoteError: lateVote.error }), ...(lateFinalize.ok ? {} : { lateFinalizeError: lateFinalize.error }),
      },
    });
  }
  return { recorded, snapJobs };
}

export async function main(argv = process.argv.slice(2)) {
  const d = JSON.parse(readFileSync(`${ROOT}docs/deployments.json`, 'utf8'));
  if (d.jobs === null) { console.error('pending deploy: run npm run deploy first.'); return 1; }
  const { liveChain } = await import('./serve.mjs');
  try {
    const { chain } = liveChain(d);
    await recordJobs({ chain, d, resume: argv.includes('--resume') });
  } catch (e) {
    console.error(`record-jobs stopped: ${e.message}`);
    return 1;
  }
  console.log('five jobs recorded. Run npm run verify and npm run demo next.');
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main();
