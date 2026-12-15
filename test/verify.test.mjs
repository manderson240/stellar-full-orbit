import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifySnapshot, loadSnapshots, report, tally, main as verifyMain } from '../src/verify.mjs';
import { main as demoMain } from '../src/demo.mjs';
import { main as termsMain } from '../src/terms-cli.mjs';
import { IDS, acct } from './helpers.mjs';

const fixture = () => structuredClone(loadSnapshots().find((s) => s.file === 'fixture.json').snap);
const quiet = () => {};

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

test('exit codes: offline works, live is not wired and says pending deploy', () => {
  const e = console.error; const l = console.log;
  console.error = quiet; console.log = quiet;
  try {
    assert.equal(verifyMain(['--offline']), 0);
    assert.equal(verifyMain([]), 2);
    assert.equal(demoMain(['--offline']), 0);
    assert.equal(demoMain(['--live']), 2);
    assert.equal(demoMain([]), 2);
  } finally { console.error = e; console.log = l; }
});

test('npm run terms refuses while deployments are pending and invents nothing', () => {
  const err = [];
  const out = [];
  assert.equal(termsMain(undefined, (x) => out.push(x), (x) => err.push(x)), 1);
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
