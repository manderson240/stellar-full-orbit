import { parseSpec, explainTx, SpecError } from './policy.mjs';
import { deliverableOf } from './deliverable.mjs';
import { tally } from './compare.mjs';

const ZERO = '0x' + '00'.repeat(32);

/**
 * One committee member for one job. Reads the request from chain, accepts, waits for the submit,
 * re-runs the policy, then votes. A transaction that cannot be read is retried until the window
 * or the job expires, and only then does the member abstain. It never sees the seller's bytes.
 * @returns {Promise<'approved'|'rejected'|'abstained'|'refused'>}
 */
export async function runMember({ chain, jobId, member, fetchTx, sleep, pollMs = 2000 }) {
  const cfg = await chain.getConfig(jobId);
  let spec;
  try {
    spec = parseSpec(cfg.spec);
  } catch (e) {
    if (e instanceof SpecError) return 'refused';
    throw e;
  }
  if (!cfg.committee.includes(member)) return 'refused';
  const job0 = await chain.getJob(jobId);
  if ((await chain.now()) >= job0.expiresAt) return 'abstained';
  if (!cfg.accepted?.includes(member)) await chain.accept(jobId, member);

  let job = await chain.getJob(jobId);
  while (job.state === 'Funded') {
    if ((await chain.now()) >= job.expiresAt) return 'abstained';
    await sleep(pollMs);
    job = await chain.getJob(jobId);
  }
  if (job.state !== 'Submitted') return 'abstained';

  let tx = null;
  for (;;) {
    try {
      tx = await fetchTx(spec.source, spec.tx_hash);
    } catch {
      tx = null;
    }
    if (tx) break;
    const c = await chain.getConfig(jobId);
    const now = await chain.now();
    const windowOver = c.voteStart !== 0 && now > c.voteStart + c.voteWindow;
    if (windowOver || now >= job.expiresAt) return 'abstained';
    await sleep(pollMs);
  }

  const mine = deliverableOf(explainTx(spec, cfg.specHash, tx));
  const approve = mine === job.workHash;
  await chain.vote(jobId, member, approve, approve ? job.workHash : ZERO, mine);
  return approve ? 'approved' : 'rejected';
}

/**
 * The permissionless finalize keeper. A decided approval that nobody finalizes before expires_at
 * can lose to claim_refund, so run it soon after the votes. Anyone may. In this repository `record-jobs` runs it. It returns the
 * last kernel state it read, or 'Expired' past expires_at even if nobody refunded yet, and the tx hash if its own finalize call returned one.
 * @returns {Promise<{state:string, txHash:string|null}>}
 */
export async function runKeeper({ chain, jobId, sleep = (ms) => chain.sleep(ms), pollMs = 3000, maxPolls = 5000 }) {
  let lastError = null;
  let txHash = null; // kept across polls, so a failed read right after finalize does not lose it
  for (let polls = 0; polls < maxPolls; polls++) {
    const job = await chain.getJob(jobId);
    if (job.state !== 'Submitted') return { state: job.state, txHash };
    const now = await chain.now();
    if (now >= job.expiresAt) return { state: 'Expired', txHash };
    const cfg = await chain.getConfig(jobId);
    const decided = tally(cfg.committee.length, cfg.threshold, cfg.approvals, cfg.rejections) !== 'pending';
    const windowOver = cfg.voteStart !== 0 && now > cfg.voteStart + cfg.voteWindow;
    if (decided || windowOver) {
      try {
        txHash = (await chain.finalize(jobId))?.txHash ?? null;
        return { state: (await chain.getJob(jobId)).state, txHash };
      } catch (e) {
        lastError = e;
        // another keeper may have finalized first, or the read failed. The next poll reads again
      }
    }
    await sleep(pollMs);
  }
  throw new Error(`keeper gave up on job ${jobId} after ${maxPolls} polls${lastError ? `, last error: ${lastError.message}` : ''}`);
}
