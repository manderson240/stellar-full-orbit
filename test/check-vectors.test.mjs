import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadVectors, runVectors, PIN, OUT_OF_SCOPE } from '../src/check-vectors.mjs';

test('the vendored vectors file is the pinned upstream file', () => {
  assert.equal(loadVectors().sha, PIN);
});

test('15 of 18 upstream vectors pass and the 3 dispute vectors are named out of scope', () => {
  const rows = runVectors(loadVectors().vectors);
  assert.equal(rows.length, 18);
  assert.equal(rows.filter((r) => r.status === 'pass').length, 15);
  assert.deepEqual(rows.filter((r) => r.status === 'out of scope').map((r) => r.name).sort(), [...OUT_OF_SCOPE].sort());
  assert.equal(rows.filter((r) => r.status === 'FAIL').length, 0);
});

test('the checker can fail: a tampered bundle is not accepted as valid', () => {
  const { vectors } = loadVectors();
  const t = structuredClone(vectors);
  t.valid[0].evidence.settlement.votes[0].deliverable = '0x' + '00'.repeat(32);
  const row = runVectors(t).find((r) => r.name === 'reexec-completed');
  assert.equal(row.status, 'FAIL');
  const u = structuredClone(vectors);
  u.invalid.find((v) => v.name === 'double-vote').evidence.settlement.votes.pop();
  assert.equal(runVectors(u).find((r) => r.name === 'double-vote').status, 'FAIL');
});

test('rejection waits for the threshold to be out of reach (upstream rule at n=4, t=3)', async () => {
  // Same bundle shape as reexec-rejected but with 4 members and threshold 3: 1 rejection is early, 2 is decided.
  const { checkEvidence } = await import('../src/evidence.mjs');
  const { canonicalize } = await import('../src/jcs.mjs');
  const { keccakHex } = await import('../src/keccak.mjs');
  const { vectors } = loadVectors();
  const mk = (rejects) => {
    const ev = structuredClone(vectors.valid.find((v) => v.name === 'reexec-rejected').evidence);
    const h = (x) => keccakHex(canonicalize(x));
    ev.task.verification.committee_size = 4;
    ev.task.verification.threshold = 3;
    ev.settlement.config.threshold = 3;
    ev.settlement.config.committee.push('0x6666666666666666666666666666666666666666');
    ev.settlement.description = undefined;
    ev.settlement.job.description = `arl-task:${h(ev.task)} ipfs://x`;
    ev.proof.task_hash = h(ev.task);
    ev.settlement.votes = ev.settlement.votes.slice(0, rejects).map((v) => ({ ...v, approve: false }));
    return ev;
  };
  assert.throws(() => checkEvidence(mk(1)), /threshold was still reachable/);
  assert.equal(checkEvidence(mk(2)).rejections, 2);
});
