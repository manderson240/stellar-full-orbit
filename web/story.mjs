import { compareJob, hashProblems, verifySnapshot } from '../src/compare.mjs';

// The recorded data turned into the scenes the page shows, and the live check. No DOM in here, so
// Node tests cover all of it. page.mjs only puts the results on the screen.

export const EXPLORER = 'https://testnet.steexp.com/tx/';
const HORIZON = 'https://horizon-testnet.stellar.org/transactions/';

const SEAT = ['First reviewer', 'Second reviewer', 'Third reviewer'];
const short = (id) => `${id.slice(0, 4)}…${id.slice(-4)}`;
export const print = (hash) => `${hash.slice(0, 6)}…${hash.slice(-4)}`;
export const xlm = (stroops) => `${Number(stroops) / 1e7} XLM`;
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const clock = (iso) => `${iso.slice(11, 19)} UTC`;

/** @param {{deployments:object, job:object, steps:object[]}} o job is one row of docs/snapshot/testnet.json, steps and readOn come from docs/steps.json */
export function buildStory({ deployments: d, job, steps, readOn }) {
  const only = (fn) => steps.filter((s) => s.fn === fn);
  const [[open], [agreed], accepts, [submit], votes, [end]] = ['open', 'approve_committee', 'accept', 'submit', 'vote', 'finalize'].map(only);
  const seatOf = (s) => d.committee.indexOf(s.by);
  const seats = (list, value) => d.committee.map((_, i) => { const s = list.find((x) => seatOf(x) === i); return s ? value(s) : 'empty'; });
  const link = (label, s) => ({ label, at: clock(s.at), hash: s.tx });
  const paid = job.outcome === 'completed';
  const [locked] = open.transfers;
  const [moved] = end.transfers;
  const seconds = (Date.parse(end.at) - Date.parse(open.at)) / 1000;
  const joined = seats(accepts, () => 'joined');
  const voted = seats(votes, (v) => (v.approve ? 'yes' : 'no'));
  const m = job.manifest;

  const scenes = [
    {
      title: `The buyer locks ${xlm(locked.stroops)}`,
      text: `The buyer wants a summary of one Stellar transaction. One signature creates the job, names ${job.committeeSize} reviewers and puts the money in the escrow contract.`,
      facts: [['Money locked', xlm(locked.stroops)], ['From the buyer', short(locked.from)], ['Into the escrow', short(locked.to)], ['Yes votes needed', `${job.threshold} of ${job.committeeSize}`]],
      txs: [link('Job opened', open)],
      payment: open.tx,
      coin: 'escrow', seats: seats([]),
    },
    {
      title: 'Both sides settle on the reviewers',
      text: `The buyer named them. The seller has to approve the same list before any reviewer can join. ${accepts.length} of the ${job.committeeSize} joined.`,
      facts: accepts.map((s) => [SEAT[seatOf(s)], `${short(s.by)} joined`]),
      txs: [link('Seller approves the list', agreed), ...accepts.map((s) => link(`${SEAT[seatOf(s)]} joins`, s))],
      coin: 'escrow', seats: joined,
    },
    {
      title: paid ? 'The seller hands in the answer' : 'The seller hands in a wrong answer',
      text: paid
        ? 'Only a fingerprint of the answer goes on chain. Three of the answer’s fields are below.'
        : `I made this one wrong on purpose. The seller says the fee was ${m.fee_charged} stroop, and the transaction it describes shows another number.`,
      facts: [['Did it succeed?', m.successful ? 'Yes' : 'No'], ['Ledger', String(m.ledger)], ['Fee', `${m.fee_charged} ${m.fee_charged === '1' ? 'stroop' : 'stroops'}`], ['Fingerprint on chain', print(submit.workHash)]],
      txs: [link('Answer handed in', submit)],
      about: m.tx_hash,
      coin: 'escrow', seats: joined,
    },
    {
      title: paid ? 'Two reviewers vote yes' : 'Two reviewers vote no',
      text: paid
        ? 'Each reviewer program did the job again and got the same fingerprint as the seller. The third reviewer never joined, and two votes were enough.'
        : 'Each reviewer program did the job again and got a different fingerprint from the seller. With two no votes, two yes votes can no longer be reached.',
      facts: [['Seller’s fingerprint', print(submit.workHash)], ...[...votes].sort((a, b) => seatOf(a) - seatOf(b)).map((v) => [SEAT[seatOf(v)], `${v.approve ? 'Yes' : 'No'}, got ${print(v.evidence)}`])],
      txs: votes.map((v) => link(`${SEAT[seatOf(v)]} votes ${v.approve ? 'yes' : 'no'}`, v)),
      coin: 'escrow', seats: voted,
    },
    {
      title: paid ? `The seller is paid ${xlm(moved.stroops)}` : `The buyer gets ${xlm(moved.stroops)} back`,
      text: `The vote is in, so anyone can trigger the ${paid ? 'payout' : 'refund'}. It came ${seconds} seconds after the money was locked.`,
      facts: [['Money moved', xlm(moved.stroops)], ['Out of the escrow', short(moved.from)], [paid ? 'To the seller' : 'Back to the buyer', short(moved.to)]],
      txs: [link(paid ? 'Paid out' : 'Refunded', end)],
      payment: end.tx,
      coin: paid ? 'seller' : 'buyer', seats: voted,
    },
  ];
  const source = `The job ran on ${day(open.at)}. I read its transactions from Horizon on ${day(readOn)}.`;
  return { jobId: job.jobId, paid, source, scenes };
}

/** The steps come from Horizon, so they must tell the same story as the snapshot and deployments.json. */
function stepProblems({ steps, job, deployments: d }) {
  const votes = (approve) => steps.filter((s) => s.fn === 'vote' && s.approve === approve).length;
  const moved = (s) => (s.transfers ?? []).map((t) => `${t.stroops} from ${t.from} to ${t.to}`).join();
  const [open, submit, end] = ['open', 'submit', 'finalize'].map((fn) => steps.find((s) => s.fn === fn));
  const winner = job.outcome === 'completed' ? d.payTo : d.buyer;
  return [
    ['money locked', moved(open), `${d.amount} from ${d.buyer} to ${d.jobs}`],
    ['fingerprint', submit.workHash, job.workHash],
    ['votes', `${votes(true)} yes, ${votes(false)} no`, `${job.approvals} yes, ${job.rejections} no`],
    ['money moved', moved(end), `${d.amount} from ${d.jobs} to ${winner}`],
    ['last transaction', end.tx, job.settleTx],
  ].filter(([, shown, recorded]) => shown !== recorded).map(([what, shown, recorded]) => `steps, ${what}: ${shown} is not the recorded ${recorded}`);
}

/** The snapshot holds no amount, buyer or seller, so those come from deployments.json and are compared with the kernel. */
const moneyRows = (d, job) => [['amount', d.amount, job.budget], ['buyer', d.buyer, job.client], ['seller', d.payTo, job.provider]]
  .map(([field, recorded, live]) => ({ field, recorded, live, ok: recorded === live }));

const within = (promise, ms) => {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000} seconds`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

/**
 * The checks `npm run verify` makes, for one job, plus the money and the steps shown. `openReader` loads the chain reader on demand.
 * verdict: match, mismatch (recorded copy or chain disagrees), unreachable (nothing was compared).
 */
export async function runCheck({ snap, pinned, deployments, steps, stepsPinned, jobId, openReader, timeoutMs = 20000 }) {
  const at = snap.jobs.findIndex((j) => j.jobId === jobId);
  const problems = [...hashProblems(snap, pinned), ...hashProblems(steps, stepsPinned, 'steps'), ...verifySnapshot(snap)[at].problems,
    ...stepProblems({ steps: steps.jobs.find((j) => j.jobId === jobId).steps, job: snap.jobs[at], deployments })];
  let rows = [];
  let error = null;
  try {
    const live = await within(openReader().catch((e) => { throw Object.assign(e, { ours: true }); }).then((reader) => compareJob(snap.jobs[at], reader)), timeoutMs);
    rows = [...live.rows, ...moneyRows(deployments, live.job)];
  } catch (e) {
    const why = String(e?.message ?? e);
    error = e?.ours
      ? `This page could not load its own Stellar code (${why}). Reload the page to try again.`
      : `This browser could not read Stellar testnet (${why}). Testnet may be down, or the call was blocked.`;
  }
  const wrong = problems.length > 0 || rows.some((r) => !r.ok);
  return { jobId, verdict: wrong ? 'mismatch' : error ? 'unreachable' : 'match', rows, problems, error };
}

export const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const out = (hash, label) => `<a href="${EXPLORER}${esc(hash)}" target="_blank" rel="noopener noreferrer">${label}</a>`;

export function sceneHtml(s, i, n) {
  return `<p class="count">Step ${i + 1} of ${n}</p>
<h2 tabindex="-1">${esc(s.title)}</h2>
<p>${esc(s.text)}${s.about ? ` ${out(s.about, 'See the transaction it describes')}.` : ''}</p>
<dl>${s.facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
<h3>On the Stellar explorer</h3>
<ul class="txs">${s.txs.map((t) => `<li>${out(t.hash, `${esc(t.label)}<span>${esc(t.at)}</span>`)}</li>`).join('')}</ul>${s.payment ? `\n<p><a href="${HORIZON}${esc(s.payment)}/operations" target="_blank" rel="noopener noreferrer">See the payment itself</a>, raw data under asset_balance_changes.</p>` : ''}`;
}

const FIELD = { state: 'State', workHash: 'Fingerprint', committeeSize: 'Reviewers', threshold: 'Votes needed', approvals: 'Yes votes', rejections: 'No votes', amount: 'Money', buyer: 'Buyer', seller: 'Seller' };
const value = ({ field }, v) => {
  if (v == null) return 'none';
  if (field === 'amount') return xlm(v);
  if (field === 'buyer' || field === 'seller') return short(v);
  return field === 'workHash' ? print(v) : v;
};

export function checkHtml(r) {
  const head = {
    match: ['It matches', `Testnet holds the same ${r.rows.length} values for job ${r.jobId} as the recorded copy.`],
    mismatch: ['It does not match', `The recorded copy of job ${r.jobId} on this page is not what it should be. The lines below say where.`],
    unreachable: ['Nothing was compared', `Job ${r.jobId} was not read. The steps above are still the recorded copy.`],
  }[r.verdict];
  const lines = [...r.problems, ...(r.error ? [r.error] : [])];
  const table = r.rows.length === 0 ? '' : `<table><thead><tr><th scope="col">Value</th><th scope="col">Recorded</th><th scope="col">Testnet now</th></tr></thead>
<tbody>${r.rows.map((x) => `<tr class="${x.ok ? 'ok' : 'bad'}"><th scope="row">${FIELD[x.field]}</th><td>${esc(value(x, x.recorded))}</td><td>${esc(value(x, x.live))} <b>${x.ok ? 'same' : 'different'}</b></td></tr>`).join('')}</tbody></table>`;
  return `<div class="verdict ${r.verdict}"><h3>${head[0]}</h3><p>${head[1]}</p></div>${lines.map((l) => `<p class="problem">${esc(l)}</p>`).join('')}${table}`;
}
