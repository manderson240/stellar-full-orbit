import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { rpc } from '@stellar/stellar-sdk';
import { fetchTx } from './horizon.mjs';
import { castVote, openJob, settle } from './live-job.mjs';
import { RPC_URL, createReader } from './rpc.mjs';
import { createWallet } from './wallet.mjs';

// Opens a new job on testnet and asks you for each reviewer's vote. It needs no key: the accounts are
// made for this run and forgotten at the end.
//   npm run try                                    asks
//   npm run try -- --seller wrong --votes no,no    does not ask

const EXPLORER = 'https://testnet.steexp.com/tx/';

const USAGE = 'usage: npm run try -- [--seller honest|wrong] [--votes yes,no,yes]';

/** The two options, or an error text. */
export function parseArgs(argv) {
  const o = { honest: null, votes: null };
  for (let i = 0; i < argv.length; i += 2) {
    const [k, v] = [argv[i], argv[i + 1]];
    if (k === '--seller' && ['honest', 'wrong'].includes(v)) o.honest = v === 'honest';
    else if (k === '--votes' && /^(yes|no)(,(yes|no)){1,2}$/.test(v ?? '')) o.votes = v.split(',').map((x) => x === 'yes');
    else return { error: USAGE };
  }
  if (o.votes?.length === 2 && o.votes[0] !== o.votes[1]) return { error: `${USAGE}\nOne yes and one no leave the job open, so name the third vote too.` };
  return o;
}

/** Asks until the answer is a clear yes or no, because a vote cannot be taken back. */
export async function askYesNo(ask, question) {
  for (;;) {
    const a = (await ask(`${question} [y/n] `)).trim();
    if (/^(y|yes)$/i.test(a)) return true;
    if (/^(n|no)$/i.test(a)) return false;
  }
}

export async function runTry({ wallet, reader, readTx = fetchTx, honest, vote, log = console.log, sleep }) {
  const say = ({ label, txHash }) => log(`${label.padEnd(42)} ${EXPLORER}${txHash}`);
  const job = await openJob({ wallet, reader, fetchTx: readTx, honest, say, sleep });
  log(`\njob ${job.jobId}: summarise transaction ${job.again.tx_hash}`);
  for (const k of ['successful', 'ledger', 'operation_count', 'fee_charged']) {
    log(`  ${k.padEnd(16)} seller ${String(job.answer[k]).padEnd(10)} redone ${String(job.again[k]).padEnd(10)} ${job.answer[k] === job.again[k] ? 'same' : 'DIFFERENT'}`);
  }
  log(`  fingerprints ${job.workHash === job.redone ? 'match' : 'DO NOT MATCH'}: on chain ${job.workHash}, redone ${job.redone}\n`);
  let state = 'pending';
  while (state === 'pending') state = await castVote({ wallet, job, approve: await vote(job.votes.length), say });
  const end = await settle({ wallet, reader, fetchTx: readTx, job, say, sleep });
  log(`\nRESULT: job ${job.jobId} is ${end.state} on testnet, ${Number(end.budget) / 1e7} XLM ${end.paid ? 'went to the seller' : 'went back to the buyer'}${end.fees ? `, contract fees ${Number(end.fees) / 1e7} XLM` : ''}`);
  return end;
}

async function main(argv = process.argv.slice(2)) {
  const o = parseArgs(argv);
  if (o.error) { console.error(o.error); return 2; }
  const d = JSON.parse(readFileSync(new URL('../docs/deployments.json', import.meta.url), 'utf8'));
  const server = new rpc.Server(RPC_URL, { timeout: 15000 });
  const asker = o.honest === null || o.votes === null ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const yes = (q) => askYesNo((text) => asker.question(text), q);
  try {
    const honest = o.honest ?? (await yes('Should the seller tell the truth?'));
    const vote = async (i) => (o.votes ? o.votes[i] : yes(`Reviewer ${i + 1}, pay the seller?`));
    await runTry({
      wallet: createWallet({ server, kernel: d.jobs, evaluator: d.evaluator, router: d.router }),
      reader: createReader({ server, kernel: d.jobs, evaluator: d.evaluator }), honest, vote,
    });
    return 0;
  } catch (e) {
    console.error(`try stopped: ${e.message}`);
    return 1;
  } finally {
    asker?.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main();
