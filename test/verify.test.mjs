import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deliverableOf } from '../src/deliverable.mjs';
import { verifySnapshot, tally } from '../src/compare.mjs';
import { loadSnapshots, report, checkLive, main as verifyMain } from '../src/verify.mjs';
import { main as demoMain } from '../src/demo.mjs';
import { main as termsMain } from '../src/terms-cli.mjs';
import { IDS, acct, PENDING, fixtureSnapDir } from './helpers.mjs';

const SNAP_DIR = fixtureSnapDir();
const DEPLOY = fileURLToPath(PENDING);
const fixture = () => structuredClone(loadSnapshots(SNAP_DIR).find((s) => s.file === 'fixture.json').snap);
const quiet = () => {};
const D = { snapDir: SNAP_DIR, deploymentsPath: DEPLOY };

test('the shipped snapshot is marked as a fixture and the report says no recorded job was verified', () => {
  const lines = [];
  const bad = report([{ file: 'fixture.json', snap: fixture() }], (l) => lines.push(l));
  assert.equal(bad, 0);
  assert.ok(lines[0].includes('FIXTURE, not testnet evidence'));
  assert.ok(lines.at(-1).includes('no recorded testnet job was verified'));
  assert.equal(fixture().fixture, true);
});

test('verify: a changed manifest byte is a deliverable mismatch', () => {
  const s = fixture();
  s.jobs[0].manifest.fee_charged = '1';
  const rows = verifySnapshot(s);
  assert.equal(rows[0].deliverable, 'MISMATCH');
  assert.match(rows[0].problems[0], /deliverable/);
  assert.equal(report([{ file: 'x.json', snap: s }], quiet), 1);
});

test('verify: a recorded outcome the committee counts do not support is a tally mismatch', () => {
  const s = fixture();
  s.jobs[1].rejections = 1; // 1 of 3 at threshold 2 leaves the threshold reachable
  assert.equal(verifySnapshot(s)[1].tally, 'MISMATCH');
});

test('verify: a work hash with no recorded manifest is reported', () => {
  const s = fixture();
  s.jobs[0].manifest = null;
  assert.match(verifySnapshot(s)[0].problems[0], /no manifest/);
});

test('tally is the upstream rule', () => {
  assert.equal(tally(4, 3, 0, 2), 'rejected');
  assert.equal(tally(5, 2, 0, 2), 'pending');
  assert.equal(tally(3, 2, 2, 0), 'completed');
});

test('exit codes: fixture only is 3 unless allowed, live without deployment is 2', async () => {
  const e = console.error; const l = console.log;
  console.error = quiet; console.log = quiet;
  try {
    assert.equal(await verifyMain(['--offline'], D), 3);
    assert.equal(await verifyMain(['--offline', '--allow-fixture'], D), 0);
    assert.equal(await verifyMain([], D), 2);
    assert.equal(await demoMain(['--offline'], D), 3);
    assert.equal(await demoMain(['--offline', '--allow-fixture'], D), 0);
  } finally { console.error = e; console.log = l; }
});

test('checkLive compares kernel state, work hash and vote counts with each recorded job', async () => {
  const none = { committeeSize: 3, threshold: 2, approvals: 0, rejections: 0 };
  const snap = { jobs: [{ ...none, jobId: '4', outcome: 'completed', workHash: '0x' + 'aa'.repeat(32), approvals: 2 }, { ...none, jobId: '5', outcome: 'expired', workHash: null }] };
  const config = { committee: ['a', 'b', 'c'], threshold: 2, approvals: 0, rejections: 0 };
  const getConfig = async (id) => ({ ...config, approvals: id === '4' ? 2 : 0 });
  const getJob = async (id) => ({ state: id === '4' ? 'Completed' : 'Expired', workHash: id === '4' ? '0x' + 'aa'.repeat(32) : null });
  const reader = (state, workHash) => ({ getConfig, getJob: async () => ({ state, workHash }) });
  const snaps = [{ file: 't.json', snap }];
  assert.equal(await checkLive(snaps, { getConfig, getJob }, quiet), 0);
  for (const change of [{ approvals: 1 }, { rejections: 1 }, { threshold: 3 }, { committee: ['a'] }]) {
    const changed = async (id) => ({ ...(await getConfig(id)), ...(id === '4' ? change : {}) });
    assert.equal(await checkLive(snaps, { getConfig: changed, getJob }, quiet), 1, JSON.stringify(change));
  }
  assert.equal(await checkLive(snaps, { getConfig, getJob: async (id) => ({ ...(await getJob(id)), ...(id === '4' ? { workHash: '0x' + 'bb'.repeat(32) } : {}) }) }, quiet), 1, 'work hash alone');
  assert.equal(await checkLive(snaps, reader('Funded', null), quiet), 2);
  assert.equal(await checkLive([{ file: 'f.json', snap: { fixture: true, jobs: snap.jobs } }], reader('Funded', null), quiet), 0, 'a fixture is never read from chain');
});

/** A temp snapshot dir with one recorded job, its hash file, and filled deployment ids. */
function recordedDir(edit = (s) => s) {
  const dir = mkdtempSync(join(tmpdir(), 'rec-'));
  const { fixture: _, ...snap } = fixture();
  writeFileSync(join(dir, 'testnet.json.keccak256'), deliverableOf(snap) + '\n');
  writeFileSync(join(dir, 'testnet.json'), JSON.stringify(edit(snap)));
  const deploymentsPath = join(mkdtempSync(join(tmpdir(), 'dep-')), 'd.json');
  writeFileSync(deploymentsPath, JSON.stringify({ jobs: IDS.kernel, evaluator: IDS.evaluator }));
  return { snapDir: dir, deploymentsPath };
}

test('verify --offline reports any changed field of a recorded snapshot, and a missing hash file', async () => {
  const l = console.log;
  console.log = quiet;
  try {
    assert.equal(await verifyMain(['--offline'], recordedDir()), 0);
    // One more yes vote still gives the same outcome, and a settle hash is never recomputed. Only the file hash shows either.
    assert.equal(await verifyMain(['--offline'], recordedDir((s) => { s.jobs[0].approvals = 3; return s; })), 1);
    assert.equal(await verifyMain(['--offline'], recordedDir((s) => { s.jobs[0].settleTx = 'ab'.repeat(32); return s; })), 1);
    const gone = recordedDir();
    rmSync(join(gone.snapDir, 'testnet.json.keccak256'));
    assert.equal(await verifyMain(['--offline'], gone), 1);
  } finally { console.log = l; }
});

test('with no network verify exits 4 and names --offline in one line', async () => {
  const e = console.error; const l = console.log;
  const lines = [];
  console.error = (x) => lines.push(x); console.log = quiet;
  const down = () => { throw Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' }); };
  const createReader = () => ({ getJob: async () => down(), getConfig: async () => down() });
  try {
    assert.equal(await verifyMain([], { ...recordedDir(), createReader }), 4);
    assert.equal(await verifyMain([], { ...recordedDir((s) => { s.jobs[0].approvals = 3; return s; }), createReader }), 1);
  } finally { console.error = e; console.log = l; }
  assert.equal(lines.length, 2);
  assert.match(lines[0], /EAI_AGAIN.*--offline/);
  assert.ok(!lines[0].includes('\n'));
});

test('npm run terms refuses while deployments are pending and invents nothing', () => {
  const err = [];
  const out = [];
  assert.equal(termsMain(DEPLOY, (x) => out.push(x), (x) => err.push(x)), 1);
  assert.deepEqual(out, []);
  assert.match(err[0], /pending deploy/);
});

test('npm run terms prints the 402 body once every value is set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'terms-'));
  const path = join(dir, 'd.json');
  writeFileSync(path, JSON.stringify({
    status: 'test', network: 'stellar:testnet', jobs: IDS.kernel, evaluator: IDS.evaluator, router: IDS.kernel, asset: IDS.asset,
    payTo: IDS.payTo, committee: IDS.committee, threshold: 2, amount: '50000000', specUri: 'https://x.example/s.json',
    specHash: IDS.specHash, voteWindow: 3600, expiresIn: 86400,
  }));
  const out = [];
  assert.equal(termsMain(path, (x) => out.push(x), () => {}), 0);
  const body = JSON.parse(out[0]);
  assert.equal(body.accepts[0].scheme, 'arl-escrow');
  assert.equal(body.accepts[0].extra.committee.length, 3);
  assert.ok(acct(1));
});

test('a recorded job without a settle transaction is not called a fixture', () => {
  const snap = JSON.parse(readFileSync(new URL('../docs/snapshot/testnet.json', import.meta.url), 'utf8'));
  snap.jobs[0].settleTx = null;
  assert.equal(verifySnapshot(snap)[0].settleTx, 'none recorded');
  assert.equal(verifySnapshot({ ...snap, fixture: true })[0].settleTx, 'none, fixture');
});
