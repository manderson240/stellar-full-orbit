import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, BASE_FEE, Contract, Networks, TransactionBuilder, nativeToScVal } from '@stellar/stellar-sdk';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deliverableOf } from '../src/deliverable.mjs';
import { stepOf, recordSteps, writeSteps } from '../src/record-steps.mjs';
import { acct, ctr } from './helpers.mjs';

const HASH = 'cd'.repeat(32);
const u64 = (n) => nativeToScVal(n, { type: 'u64' });
const addr = (a) => nativeToScVal(a, { type: 'address' });
const bytes = (n) => nativeToScVal(new Uint8Array(32).fill(n));
const tx = (fn, args, over = {}) => ({
  hash: HASH, ledger: 9, created_at: '2026-12-15T16:10:33Z', source_account: acct(4), successful: true,
  envelope_xdr: new TransactionBuilder(new Account(acct(4), '0'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(ctr(3)).call(fn, ...args)).setTimeout(30).build().toXDR(),
  ...over,
});
const base = { by: acct(4), at: '2026-12-15T16:10:33Z', ledger: 9, tx: HASH };

test('stepOf reads the function, the job and what a vote named from the transaction itself', () => {
  assert.deepEqual(stepOf(tx('vote', [u64(2), addr(acct(4)), nativeToScVal(false), bytes(0), bytes(0xab)])),
    { jobId: '2', step: { fn: 'vote', ...base, approve: false, evidence: '0x' + 'ab'.repeat(32) } });
  assert.deepEqual(stepOf(tx('submit', [u64(3), bytes(0xab), bytes(0)])), { jobId: '3', step: { fn: 'submit', ...base, workHash: '0x' + 'ab'.repeat(32) } });
  assert.deepEqual(stepOf(tx('accept', [u64(2), addr(acct(4))])), { jobId: '2', step: { fn: 'accept', ...base } });
});

test('recordSteps keeps the asked jobs in ledger order, reads transfers for the first and last, and refuses a failed transaction', async () => {
  const [open, vote, end] = ['11', '22', '33'].map((h) => h.repeat(32));
  const txs = {
    [open]: tx('open', [addr(acct(4))], { hash: open, ledger: 1 }),
    [end]: tx('finalize', [u64(2)], { hash: end, ledger: 5 }),
  };
  const later = tx('accept', [u64(2), addr(acct(4))], { hash: vote, ledger: 3 });
  const other = tx('accept', [u64(7), addr(acct(4))], { ledger: 2 });
  const read = async (path) => {
    if (path.startsWith('/accounts/')) return { _embedded: { records: [other, later] } };
    if (path.endsWith('/operations')) return { _embedded: { records: [{ asset_balance_changes: [{ asset_type: 'native', from: 'a', to: 'b', amount: '1.0000000' }] }] } };
    return txs[path.split('/').at(-1)];
  };
  const args = { jobs: [{ jobId: '2', openTx: open, settleTx: end }], accounts: ['x'], read };
  const [job] = await recordSteps(args);
  assert.deepEqual(job.steps.map((s) => s.fn), ['open', 'accept', 'finalize']);
  assert.deepEqual(job.steps[0].transfers, [{ from: 'a', to: 'b', stroops: '10000000' }]);
  assert.equal(job.steps[1].transfers, undefined);
  txs[end].successful = false;
  await assert.rejects(recordSteps(args), /did not succeed/);
});

test('the hash file holds the hash of exactly what steps.json holds', () => {
  const root = mkdtempSync(join(tmpdir(), 'steps-'));
  mkdirSync(join(root, 'docs'));
  writeSteps({ schema: 1, jobs: [{ jobId: '2' }] }, root);
  const file = readFileSync(join(root, 'docs/steps.json'), 'utf8');
  assert.equal(readFileSync(join(root, 'docs/steps.json.keccak256'), 'utf8').trim(), deliverableOf(JSON.parse(file)));
});
