import { deliverableOf } from './deliverable.mjs';

// The checks on a recorded job, with no file or network access of their own, so the command line
// (verify.mjs) and the demo page (web/page.mjs) run the same code.

/** The committee decision rule, same as the evaluator's `tally`. */
export function tally(n, threshold, approvals, rejections) {
  if (approvals >= threshold) return 'completed';
  if (rejections > n - threshold) return 'rejected';
  return 'pending';
}

/** A recorded snapshot must equal the hash written next to it, so an edit to any field shows without the network. */
export function hashProblems(snap, pinned, what = 'snapshot') {
  if (snap.fixture) return [];
  if (!pinned) return [`${what} hash: no .keccak256 file next to this ${what}`];
  const got = deliverableOf(snap);
  return got === pinned ? [] : [`${what} hash: ${got} is not the recorded ${pinned}, so a field was changed`];
}

/** Checks one snapshot object. Returns one row per job. A mismatch never throws, it is reported. */
export function verifySnapshot(snap) {
  return snap.jobs.map((j) => {
    const problems = [];
    let deliverable = 'n/a';
    if (j.manifest) {
      deliverable = deliverableOf(j.manifest) === j.workHash ? 'matches' : 'MISMATCH';
      if (deliverable === 'MISMATCH') problems.push(`deliverable: keccak256 of the manifest is not ${j.workHash}`);
    } else if (j.workHash) problems.push('deliverable: kernel holds a work hash but no manifest is recorded');
    let tallyState = 'n/a';
    if (j.outcome === 'completed' || j.outcome === 'rejected') {
      const want = tally(j.committeeSize, j.threshold, j.approvals, j.rejections);
      tallyState = want === j.outcome ? 'matches' : 'MISMATCH';
      if (tallyState === 'MISMATCH') problems.push(`tally: ${j.approvals} approvals and ${j.rejections} rejections of ${j.committeeSize} at threshold ${j.threshold} give ${want}, chain says ${j.outcome}`);
    }
    return { jobId: j.jobId, outcome: j.outcome, deliverable, tally: tallyState, settleTx: j.settleTx ?? (snap.fixture ? 'none, fixture' : 'none recorded'), problems };
  });
}

const KERNEL_STATE = { completed: 'Completed', rejected: 'Rejected', declined: 'Rejected', expired: 'Expired', 'expired-after-late-submit': 'Expired' };

/** One recorded job against what the kernel and the evaluator hold now. One row per compared field. */
export async function compareJob(j, reader) {
  const [job, cfg] = await Promise.all([reader.getJob(j.jobId), reader.getConfig(j.jobId)]);
  const rows = [
    ['state', KERNEL_STATE[j.outcome], job.state],
    ['workHash', j.workHash ?? null, job.workHash ?? null],
    ['committeeSize', j.committeeSize, cfg.committee.length],
    ...['threshold', 'approvals', 'rejections'].map((k) => [k, j[k], cfg[k]]),
  ].map(([field, recorded, live]) => ({ field, recorded, live, ok: recorded === live }));
  return { rows, ok: rows.every((r) => r.ok), job, cfg };
}
