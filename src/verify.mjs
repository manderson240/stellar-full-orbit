import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { deliverableOf } from './deliverable.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SNAP = join(ROOT, 'docs', 'snapshot');

/** The committee decision rule, same as the evaluator's `tally`. */
export function tally(n, threshold, approvals, rejections) {
  if (approvals >= threshold) return 'completed';
  if (rejections > n - threshold) return 'rejected';
  return 'pending';
}

/** A recorded snapshot must equal the hash written next to it, so an edit to any field shows without the network. */
export function hashProblems(snap, pinned) {
  if (snap.fixture) return [];
  if (!pinned) return ['snapshot hash: no .keccak256 file next to this snapshot'];
  const got = deliverableOf(snap);
  return got === pinned ? [] : [`snapshot hash: ${got} is not the recorded ${pinned}, so a field was changed`];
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
    return { jobId: j.jobId, outcome: j.outcome, deliverable, tally: tallyState, settleTx: j.settleTx ?? 'none, fixture', problems };
  });
}

export function loadSnapshots(dir = SNAP) {
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
    .map((f) => {
      const pin = join(dir, `${f}.keccak256`);
      return { file: f, snap: JSON.parse(readFileSync(join(dir, f), 'utf8')), pinned: existsSync(pin) ? readFileSync(pin, 'utf8').trim() : null };
    });
}

export function report(snaps, log = console.log) {
  let bad = 0;
  let recorded = 0;
  for (const { file, snap, pinned } of snaps) {
    const rows = verifySnapshot(snap);
    log(`${file}: ${snap.fixture ? 'FIXTURE, not testnet evidence' : 'recorded'} (${rows.length} jobs)`);
    for (const r of rows) {
      log(`  job ${r.jobId} ${r.outcome.padEnd(25)} deliverable ${r.deliverable.padEnd(8)} tally ${r.tally.padEnd(8)} settle tx ${r.settleTx}`);
      for (const p of r.problems) log(`  PROBLEM ${p}`);
      bad += r.problems.length;
    }
    for (const p of hashProblems(snap, pinned)) { log(`  PROBLEM ${p}`); bad += 1; }
    if (!snap.fixture) recorded += rows.length;
  }
  log(recorded === 0 ? 'RESULT: no recorded testnet job was verified (fixture only)' : `RESULT: ${recorded} recorded jobs checked`);
  return bad;
}

const KERNEL_STATE = { completed: 'Completed', rejected: 'Rejected', declined: 'Rejected', expired: 'Expired', 'expired-after-late-submit': 'Expired' };

/** Recorded (non fixture) jobs only, as [snapshot, job] pairs. */
export const recordedJobs = (snaps) => snaps.filter(({ snap }) => !snap.fixture).flatMap(({ snap }) => snap.jobs.map((j) => [snap, j]));

const COUNTS = ['threshold', 'approvals', 'rejections'];

/** Compares each recorded job with the kernel (state, work hash) and the evaluator (committee size, vote counts). Returns the problem count. */
export async function checkLive(snaps, reader, log = console.log) {
  let bad = 0;
  for (const [, j] of recordedJobs(snaps)) {
    const [job, cfg] = await Promise.all([reader.getJob(j.jobId), reader.getConfig(j.jobId)]);
    const want = KERNEL_STATE[j.outcome];
    const ok = job.state === want && (j.workHash ?? null) === (job.workHash ?? null)
      && cfg.committee.length === j.committeeSize && COUNTS.every((k) => cfg[k] === j[k]);
    log(`  live job ${j.jobId}: kernel ${job.state}, snapshot ${j.outcome}, votes ${cfg.approvals} yes ${cfg.rejections} no, ${ok ? 'matches' : 'MISMATCH'}`);
    if (!ok) bad += 1;
  }
  return bad;
}

const DEPLOYMENTS = join(ROOT, 'docs', 'deployments.json');

/**
 * Exit codes: 0 checked, 1 a problem, 2 not deployed yet, 3 only the fixture was checked, 4 testnet could not be read.
 * `--offline` reads docs/snapshot/ only. Without it the kernel is read from the public RPC as well.
 * `--allow-fixture` (with `--offline`) accepts a run that checked nothing but the fixture.
 */
export async function main(argv = process.argv.slice(2), { createReader: make, snapDir = SNAP, deploymentsPath = DEPLOYMENTS } = {}) {
  const offline = argv.includes('--offline');
  const snaps = loadSnapshots(snapDir);
  if (snaps.length === 0) { console.error('docs/snapshot/ holds no snapshot'); return 1; }
  let bad = report(snaps);
  const recorded = recordedJobs(snaps).length;
  if (!offline) {
    const d = JSON.parse(readFileSync(deploymentsPath, 'utf8'));
    if (d.jobs === null || d.evaluator === null) {
      console.error('Live verify needs deployed ids. Status: pending deploy. Use --offline --allow-fixture to read the fixture.');
      return 2;
    }
    if (recorded === 0) { console.error('docs/snapshot/ holds no recorded job to check against the chain.'); return 3; }
    const reader = (make ?? (await import('./rpc.mjs')).createReader)({ kernel: d.jobs, evaluator: d.evaluator });
    try {
      bad += await checkLive(snaps, reader);
    } catch (e) {
      console.error(`Could not read Stellar testnet (${e.code ?? e.message}), so nothing was compared with the chain. Check the network, or add \`-- --offline\` to check the recorded copy only.`);
      return bad === 0 ? 4 : 1;
    }
  } else if (recorded === 0 && !argv.includes('--allow-fixture')) {
    console.error('Only the fixture was checked, so nothing here is testnet evidence. Pass --allow-fixture to accept that.');
    return 3;
  }
  return bad === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main());
