import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordJobs } from '../src/record-jobs.mjs';
import { verifySnapshot } from '../src/verify.mjs';
import { keccak256, toHex } from '../src/keccak.mjs';
import { specBytes } from '../src/policy.mjs';
import { FakeChain, IDS, fixtureTxs, specFor, acct, AMOUNT, WINDOW, NOW } from './helpers.mjs';

const tx = fixtureTxs[0];

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'rec-')) + '/';
  mkdirSync(`${root}docs`);
  const spec = specFor(tx);
  writeFileSync(`${root}docs/spec.json`, new TextDecoder().decode(spec));
  const d = {
    network: 'stellar:testnet', jobs: IDS.kernel, evaluator: IDS.evaluator, router: IDS.kernel, asset: IDS.asset, payTo: IDS.payTo,
    buyer: acct(7), committee: IDS.committee, threshold: 2, amount: AMOUNT, specUri: 'https://x.example/spec.json',
    specHash: toHex(keccak256(specBytes(JSON.parse(new TextDecoder().decode(spec))))), voteWindow: WINDOW, expiresIn: '86400',
  };
  return { root, d };
}

test('five jobs are recorded, written to docs, and the snapshot passes verify', async () => {
  const { root, d } = setup();
  const chain = new FakeChain();
  const { recorded, snapJobs } = await recordJobs({ chain, d, fetchTx: async () => tx, log: () => {}, root });
  assert.deepEqual(recorded.map((j) => j.outcome), ['completed', 'rejected', 'declined', 'expired', 'expired-after-late-submit']);
  assert.deepEqual(recorded.map((j) => j.kernelState), ['Completed', 'Rejected', 'Rejected', 'Expired', 'Expired']);
  assert.ok(recorded.every((j) => j.openTx && j.settleTx), 'every job has an open tx and a settle tx');
  const jobs = JSON.parse(readFileSync(`${root}docs/jobs.json`, 'utf8'));
  assert.equal(jobs.status, 'recorded');
  assert.equal(jobs.jobs.length, 5);
  const snap = JSON.parse(readFileSync(`${root}docs/snapshot/testnet.json`, 'utf8'));
  assert.equal(snap.fixture, undefined);
  const rows = verifySnapshot(snap);
  assert.equal(rows.flatMap((r) => r.problems).length, 0);
  assert.equal(rows[0].tally, 'matches');
  assert.equal(rows[1].tally, 'matches');
  assert.equal(rows[1].deliverable, 'matches');
  assert.equal(snapJobs[1].rejections, 2);
});

test('the late submit job shows the refund winning and the late vote and finalize refused', async () => {
  const { root, d } = setup();
  const { recorded } = await recordJobs({ chain: new FakeChain(), d, fetchTx: async () => tx, log: () => {}, root });
  assert.deepEqual(recorded[4].notes, { lateVoteRefused: true, lateFinalizeRefused: true });
});

test('a spec.json that does not hash to specHash stops the recorder before any chain write', async () => {
  const { root, d } = setup();
  const chain = new FakeChain();
  await assert.rejects(recordJobs({ chain, d: { ...d, specHash: '0x' + '00'.repeat(32) }, fetchTx: async () => tx, log: () => {}, root }), /does not hash/);
  assert.deepEqual(chain.log, []);
});
