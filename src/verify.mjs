import { readFileSync, readdirSync } from 'node:fs';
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
    return { jobId: j.jobId, outcome: j.outcome, deliverable, tally: tallyState, settleTx: j.settleTx ?? 'pending deploy', problems };
  });
}

export function loadSnapshots(dir = SNAP) {
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
    .map((f) => ({ file: f, snap: JSON.parse(readFileSync(join(dir, f), 'utf8')) }));
}

export function report(snaps, log = console.log) {
  let bad = 0;
  let recorded = 0;
  for (const { file, snap } of snaps) {
    const rows = verifySnapshot(snap);
    log(`${file}: ${snap.fixture ? 'FIXTURE, not testnet evidence' : 'recorded'} (${rows.length} jobs)`);
    for (const r of rows) {
      log(`  job ${r.jobId} ${r.outcome.padEnd(9)} deliverable ${r.deliverable.padEnd(8)} tally ${r.tally.padEnd(8)} settle tx ${r.settleTx}`);
      for (const p of r.problems) log(`  PROBLEM ${p}`);
      bad += r.problems.length;
    }
    if (!snap.fixture) recorded += rows.length;
  }
  log(recorded === 0 ? 'RESULT: no recorded testnet job was verified (fixture only, pending deploy)' : `RESULT: ${recorded} recorded jobs checked`);
  return bad;
}

export function main(argv = process.argv.slice(2)) {
  if (!argv.includes('--offline')) {
    console.error('Live verify needs deployed ids and a reachable RPC. Status: pending deploy. Use --offline to read docs/snapshot/.');
    return 2;
  }
  const snaps = loadSnapshots();
  if (snaps.length === 0) { console.error('docs/snapshot/ holds no snapshot'); return 1; }
  return report(snaps) === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main());
