import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordJobs } from '../src/record-jobs.mjs';
import { verifySnapshot } from '../src/compare.mjs';
import { deliverableOf } from '../src/deliverable.mjs';
import { keccak256, toHex } from '../src/keccak.mjs';
import { specBytes } from '../src/policy.mjs';
import { FakeChain, IDS, fixtureTxs, specFor, acct, ctr, AMOUNT, WINDOW, NOW } from './helpers.mjs';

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
  assert.equal(readFileSync(`${root}docs/snapshot/testnet.json.keccak256`, 'utf8').trim(), deliverableOf(snap));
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

const quiet = { log: () => {} };
const jobsFile = (root) => JSON.parse(readFileSync(`${root}docs/jobs.json`, 'utf8'));

test('jobs.json says partial until all five exist, a rerun refuses to overwrite it, and a job that never ended is not written', async () => {
  const { root, d } = setup();
  const chain = new FakeChain();
  chain.decline = async () => { throw new Error('rpc down'); };
  await assert.rejects(recordJobs({ chain, d, fetchTx: async () => tx, root, ...quiet }), /rpc down/);
  const partial = jobsFile(root);
  assert.equal(partial.status, 'partial');
  assert.deepEqual(partial.jobs.map((j) => j.kind), ['approved', 'rejected']);
  await assert.rejects(recordJobs({ chain: new FakeChain(), d, fetchTx: async () => tx, root, ...quiet }), /already holds 2 jobs.*--resume/);
  assert.equal(jobsFile(root).jobs.length, 2, 'nothing was overwritten');
  const other = setup();
  const stuck = new FakeChain();
  stuck.submit = async () => { throw new Error('submit timed out'); };
  await assert.rejects(recordJobs({ chain: stuck, d: other.d, fetchTx: async () => tx, root: other.root, ...quiet }), /job 1 \(approved\) is Funded, expected Completed/);
  assert.ok(!existsSync(`${other.root}docs/jobs.json`), 'the stuck job was not recorded');
});

test('--resume appends the missing kinds, keeps the earlier ids, and ends recorded', async () => {
  const { root, d } = setup();
  const broken = new FakeChain();
  broken.decline = async () => { throw new Error('rpc down'); };
  await assert.rejects(recordJobs({ chain: broken, d, fetchTx: async () => tx, root, ...quiet }));
  const before = jobsFile(root).jobs;
  const chain = new FakeChain();
  await recordJobs({ chain, d, fetchTx: async () => tx, root, resume: true, ...quiet });
  const after = jobsFile(root);
  assert.equal(after.status, 'recorded');
  assert.deepEqual(after.jobs.map((j) => j.kind), ['approved', 'rejected', 'declined', 'expired', 'late-submit']);
  assert.deepEqual(after.jobs.slice(0, 2), before, 'earlier entries are untouched');
  assert.equal(chain.log.filter((l) => l === 'open').length, 3, 'only the three missing kinds ran');
  const snap = JSON.parse(readFileSync(`${root}docs/snapshot/testnet.json`, 'utf8'));
  assert.equal(snap.jobs.length, 5);
});

test('late vote and late finalize count as refused only when the error names the contract error', async () => {
  const { root, d } = setup();
  const chain = new FakeChain();
  const real = chain.finalize.bind(chain);
  chain.finalize = async (id) => {
    if (chain.job.state === 'Expired') throw new Error('rpc connection reset');
    return real(id);
  };
  const { recorded } = await recordJobs({ chain, d, fetchTx: async () => tx, root, ...quiet });
  const n = recorded[4].notes;
  assert.equal(n.lateVoteRefused, true, 'the fake vote error is Expired, number 18');
  assert.equal(n.lateFinalizeRefused, false, 'a broken connection is not a contract refusal');
  assert.match(n.lateFinalizeError, /connection reset/);
});

test('--resume refuses a jobs.json or snapshot recorded for another kernel, evaluator or network', async () => {
  const { root, d } = setup();
  const broken = new FakeChain();
  broken.decline = async () => { throw new Error('rpc down'); };
  await assert.rejects(recordJobs({ chain: broken, d, fetchTx: async () => tx, root, ...quiet }));
  const other = { ...d, jobs: ctr(77) };
  const chain = new FakeChain();
  await assert.rejects(recordJobs({ chain, d: other, fetchTx: async () => tx, root, resume: true, ...quiet }), /docs\/jobs.json was recorded on another/);
  await assert.rejects(recordJobs({ chain, d: { ...d, evaluator: ctr(78) }, fetchTx: async () => tx, root, resume: true, ...quiet }), /another network, kernel or evaluator/);
  await assert.rejects(recordJobs({ chain, d: { ...d, network: 'stellar:mainnet' }, fetchTx: async () => tx, root, resume: true, ...quiet }), /another network, kernel or evaluator/);
  // a snapshot that disagrees is refused too, even when jobs.json matches
  const snapPath = `${root}docs/snapshot/testnet.json`;
  const snap = JSON.parse(readFileSync(snapPath, 'utf8'));
  writeFileSync(snapPath, JSON.stringify({ ...snap, kernel: ctr(79) }));
  await assert.rejects(recordJobs({ chain, d, fetchTx: async () => tx, root, resume: true, ...quiet }), /snapshot\/testnet.json was recorded on another/);
  assert.deepEqual(chain.log, [], 'no chain write happened');
});
