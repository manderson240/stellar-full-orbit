import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Networks, TransactionBuilder, scValToNative } from '@stellar/stellar-sdk';
import { deliverableOf } from './deliverable.mjs';
import { toHex } from './keccak.mjs';

// Lists every transaction of the paid job and the rejected job for the demo page. It reads public
// Horizon data only, needs no key and sends nothing. Who called what, and what a vote named, is
// decoded from each signed transaction, not typed by hand.

const HORIZON = 'https://horizon-testnet.stellar.org';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = 'docs/steps.json';

/** One Horizon transaction as { jobId, step }, or null when it is not a contract call. `open` carries no job id. */
export function stepOf(t) {
  const [op] = TransactionBuilder.fromXDR(t.envelope_xdr, Networks.TESTNET).operations;
  if (op.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract') return null;
  const call = op.func.invokeContract;
  const fn = call.functionName.toString();
  const args = call.args.map(scValToNative);
  const step = { fn, by: t.source_account, at: t.created_at, ledger: t.ledger, tx: t.hash };
  if (fn === 'submit') step.workHash = toHex(args[1]);
  if (fn === 'vote') Object.assign(step, { approve: args[2], evidence: toHex(args[4]) });
  return { jobId: String(args[0]), step };
}

const stroops = (amount) => String(BigInt(amount.replace('.', ''))); // Horizon prints seven decimals

/** @param {{jobs:{jobId:string,openTx:string,settleTx:string}[], accounts:string[], read:(path:string)=>Promise<object>}} o */
export async function recordSteps({ jobs, accounts, read }) {
  const pages = await Promise.all(accounts.map((a) => read(`/accounts/${a}/transactions?limit=200&order=asc`)));
  const calls = pages.flatMap((p) => p._embedded.records).map((t) => ({ t, ...stepOf(t) })).filter((c) => c.step);
  const ended = async (hash) => {
    const [t, ops] = await Promise.all([read(`/transactions/${hash}`), read(`/transactions/${hash}/operations`)]);
    const transfers = ops._embedded.records.flatMap((o) => o.asset_balance_changes ?? [])
      .map(({ from, to, amount }) => ({ from, to, stroops: stroops(amount) }));
    return { t, step: { ...stepOf(t).step, transfers } };
  };
  return Promise.all(jobs.map(async ({ jobId, openTx, settleTx }) => {
    const [first, last] = await Promise.all([ended(openTx), ended(settleTx)]);
    const between = calls.filter((c) => c.jobId === jobId && c.step.fn !== 'open' && c.t.hash !== settleTx);
    const all = [first, ...between, last];
    for (const { t } of all) if (!t.successful) throw new Error(`transaction ${t.hash} did not succeed`);
    return { jobId, steps: all.map((c) => c.step).sort((a, b) => a.ledger - b.ledger) };
  }));
}

/** Writes docs/steps.json and the hash of exactly that file next to it. */
export function writeSteps(out, root = ROOT) {
  writeFileSync(`${root}/${OUT}`, JSON.stringify(out, null, 2) + '\n');
  writeFileSync(`${root}/${OUT}.keccak256`, deliverableOf(out) + '\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const json = (f) => JSON.parse(readFileSync(`${ROOT}/${f}`, 'utf8'));
  const d = json('docs/deployments.json');
  const read = async (path) => {
    const res = await fetch(HORIZON + path, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`Horizon answered ${res.status} for ${path}`);
    return res.json();
  };
  const jobs = await recordSteps({
    jobs: json('docs/jobs.json').jobs.filter((j) => ['approved', 'rejected'].includes(j.kind)),
    accounts: [d.payTo, ...d.committee], read,
  });
  const out = { schema: 1, network: d.network, source: HORIZON, readOn: new Date().toISOString().slice(0, 10), jobs };
  writeSteps(out);
  console.log(`${OUT}: ${jobs.map((j) => `job ${j.jobId}, ${j.steps.length} transactions`).join('; ')}`);
}
