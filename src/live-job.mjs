import { deliverableOf } from './deliverable.mjs';
import { keccak256, keccakHex, toHex } from './keccak.mjs';
import { NETWORK, POLICY, SOURCE_ALLOWLIST, explainTx, parseSpec, specBytes } from './policy.mjs';
import { tally } from './compare.mjs';

// One new job on the deployed contracts, from funding to payout, with a person casting the votes.
// The demo page and `npm run try` both use it. The wallet, the reader and Horizon are passed in.

export const PRICE = '1000000000'; // 100 XLM in stroops
export const THRESHOLD = 2;
const VOTE_WINDOW = 86400; // a day, so a visitor who walks away and comes back can still vote
const EXPIRES_IN = 172800;
const ZERO = '0x' + '00'.repeat(32);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Reads until `good` accepts the answer. Horizon and the RPC can trail the ledger by a few seconds. */
export async function until(read, good, what, sleep, tries = 20) {
  let last = 'no answer';
  for (let i = 0; i < tries; i++) {
    try {
      const got = await read();
      if (good(got)) return got;
      last = 'not there yet';
    } catch (e) {
      last = String(e?.message ?? e);
    }
    await sleep(1500);
  }
  throw new Error(`${what} could not be read (${last})`);
}

/**
 * Makes the accounts, opens the job, lets the reviewers join and hands in the answer.
 * The work is a summary of the transaction that made this job's own accounts, so it never existed before.
 * With honest false the seller changes the fee in its answer. `say` gets each transaction as it lands.
 * A guest's key is somewhere else, so they join by themselves and this does not wait for it.
 * Calling it again with the same `steps` map carries on: a step that worked, or is still on its way, is not sent again.
 */
export async function openJob({ wallet, reader, fetchTx, honest, steps = new Map(), say = () => {}, sleep = pause }) {
  if (!steps.has('txs')) steps.set('txs', []);
  const txs = steps.get('txs');
  const once = (label, act) => {
    if (!steps.has(label)) {
      const doing = act().then((r) => { const step = { label, txHash: r.txHash }; txs.push(step); say(step); return r; });
      steps.set(label, doing);
      doing.catch(() => steps.delete(label));
    }
    return steps.get(label);
  };

  const made = await once('Accounts made and filled', () => wallet.fund());
  const spec = specBytes({ policy: POLICY, network: NETWORK, tx_hash: made.txHash, source: SOURCE_ALLOWLIST[0] });
  const specHash = toHex(keccak256(spec));
  if (wallet.guest && !steps.has('from')) steps.set('from', await until(() => reader.ledger(), Boolean, 'the ledger number', sleep));
  // Kept for a second try after a lost answer, because only the very same call can take its result. A call that surely failed gets a new one.
  if (!steps.has('ends')) steps.set('ends', (await until(() => reader.now(), Boolean, 'the ledger time', sleep)) + EXPIRES_IN);
  const { jobId } = await once('Buyer opens the job and locks the money', () => wallet.open({
    client: wallet.buyer, provider: wallet.seller, budget: PRICE, expiresAt: steps.get('ends'),
    taskHash: keccakHex(`task:${made.txHash}`), specUri: `${SOURCE_ALLOWLIST[0]}/transactions/${made.txHash}`,
    spec, specHash, committee: wallet.committee, threshold: THRESHOLD, voteWindow: VOTE_WINDOW,
  }).catch((e) => {
    if (!e.unknown) steps.delete('ends');
    throw e;
  }));
  await once('Seller approves the reviewers', () => wallet.approveCommittee(jobId));
  await Promise.all(wallet.committee.map((m, i) => m !== wallet.guest && once(`Reviewer ${i + 1} joins`, () => wallet.accept(jobId, m))));

  const readTx = (s) => until(() => fetchTx(s.source, s.tx_hash), Boolean, 'the transaction to summarise', sleep);
  const truth = explainTx(parseSpec(spec), specHash, await readTx(parseSpec(spec)));
  const answer = honest ? truth : { ...truth, fee_charged: '1' };
  await once('Seller hands in the answer', () => wallet.submit(jobId, deliverableOf(answer)));

  // From here on it is the reviewers' side: the request and the seller's fingerprint are read back from the chain.
  const held = await until(() => reader.getJob(jobId), (j) => j.state === 'Submitted', `job ${jobId}`, sleep);
  const cfg = await until(() => reader.getConfig(jobId), Boolean, `job ${jobId}`, sleep);
  const asked = parseSpec(cfg.spec);
  const again = explainTx(asked, cfg.specHash, await readTx(asked));
  return { jobId, budget: held.budget, answer, again, workHash: held.workHash, redone: deliverableOf(again), txs, votes: [], from: steps.get('from') };
}

/** Counts the votes known so far, by seat. A seat without a vote is undefined. */
export function standing(job) {
  const yes = job.votes.filter(Boolean).length;
  return tally(3, THRESHOLD, yes, job.votes.filter((v) => v === false).length);
}

/** The next reviewer whose key is in this wallet and who has not voted, or -1. */
export const nextSeat = (wallet, job) => wallet.committee.findIndex((m, i) => m !== wallet.guest && job.votes[i] === undefined);

/** Reads from the chain what the guest did, and adds what is new to the job. True once their vote is known. */
export async function readGuest({ wallet, reader, job, say = () => {} }) {
  const seat = wallet.committee.indexOf(wallet.guest);
  if (seat < 0 || job.votes[seat] !== undefined) return true;
  const { cursor, joined, voted } = await reader.getSeat(job.jobId, wallet.guest, job.from);
  job.from = cursor; // the next read goes on from here
  const add = (label, { txHash }) => {
    if (job.txs.some((t) => t.txHash === txHash)) return;
    const step = { label: `Reviewer ${seat + 1} ${label}, from another browser`, txHash };
    job.txs.push(step);
    say(step);
  };
  if (joined) add('joins', joined);
  if (!voted) return false;
  job.votes[seat] = voted.approve;
  add(`votes ${voted.approve ? 'yes' : 'no'}`, voted);
  return true;
}

/** One reviewer's vote, cast as decided by the person. Returns 'pending', 'completed' or 'rejected'. */
export async function castVote({ wallet, job, approve, say = () => {} }) {
  const seat = nextSeat(wallet, job);
  const { txHash } = await wallet.vote(job.jobId, wallet.committee[seat], approve, approve ? job.workHash : ZERO, job.redone);
  const step = { label: `Reviewer ${seat + 1} votes ${approve ? 'yes' : 'no'}`, txHash };
  job.votes[seat] = approve;
  job.txs.push(step);
  say(step);
  return standing(job);
}

/** Triggers the payout or the refund, then reads from the chain how the job ended and what the fees were. */
export async function settle({ wallet, reader, fetchTx, job, say = () => {}, sleep = pause }) {
  if (!job.settledBy) { // a second call after a failed read only reads
    job.settledBy = (await wallet.finalize(job.jobId)).txHash;
    // The money has moved at this point, so the link is shown before anything else can go wrong.
    const step = { label: job.votes.filter(Boolean).length >= THRESHOLD ? 'The seller is paid' : 'The buyer is refunded', txHash: job.settledBy };
    job.txs.push(step);
    say(step);
  }
  const txHash = job.settledBy;
  const end = await until(() => reader.getJob(job.jobId), (j) => j.state === 'Completed' || j.state === 'Rejected', `the money moved in transaction ${txHash}, but the end state`, sleep);
  const paid = end.state === 'Completed';
  // Fees are a detail at the end, so a slow Horizon leaves them out instead of failing the job.
  const fees = await Promise.all(job.txs.slice(1).map((t) => until(() => fetchTx(SOURCE_ALLOWLIST[0], t.txHash), Boolean, 'fee', sleep, 3)))
    .then((list) => String(list.reduce((sum, t) => sum + BigInt(t.fee_charged), 0n)), () => null);
  return { state: end.state, paid, budget: end.budget, txHash, fees };
}
