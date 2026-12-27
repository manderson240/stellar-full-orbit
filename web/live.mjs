import { castVote, openJob, settle } from '../src/live-job.mjs';
import { EXPLORER, esc, print, xlm } from './story.mjs';

// The "Run your own job" section: what it does and what it shows. No DOM in here, so Node tests cover
// it. page.mjs puts the view on the screen and passes `connect`, which loads the wallet and the readers.

const FIELDS = [['successful', 'Did it succeed?'], ['ledger', 'Ledger'], ['operation_count', 'Operations'], ['fee_charged', 'Fee in stroops']];
const said = (v) => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v));

/** @param {{connect:() => Promise<{wallet:object, reader:object, fetchTx:Function}>, paint:(state:object) => void}} o */
export function createLive({ connect, paint }) {
  let s = { phase: 'idle', txs: [] };
  let tools;
  const set = (over) => { s = { ...s, ...over }; paint(s); };
  const say = (step) => set({ txs: [...s.txs, step] });
  const fail = (e) => set({ phase: 'failed', error: String(e?.message ?? e) });

  return {
    /** Every start makes new accounts, so a job that stopped half way never blocks the next one. */
    async start(honest) {
      if (!['idle', 'done', 'failed'].includes(s.phase)) return;
      set({ phase: 'opening', txs: [], job: null, end: null, error: null });
      try {
        tools = await connect();
        set({ job: await openJob({ ...tools, honest, say }), phase: 'voting' });
      } catch (e) { fail(e); }
    },
    async vote(approve) {
      if (s.phase !== 'voting') return; // a second press while the first vote is on its way
      set({ phase: 'sending' });
      try {
        if (await castVote({ ...tools, job: s.job, approve, say }) === 'pending') return set({ phase: 'voting' });
        set({ phase: 'settling' });
        set({ end: await settle({ ...tools, job: s.job, say }), phase: 'done' });
      } catch (e) { fail(e); }
    },
  };
}

/** What the section shows for a state: text for the status line and html for the rest. */
export function liveView({ phase, txs, job, end, error }) {
  const seat = job ? job.votes.length + 1 : 0;
  const now = {
    idle: '',
    opening: 'Opening your job on Stellar testnet. This takes about 40 seconds.',
    voting: `Job ${job?.jobId} is live and ${xlm(job?.budget ?? 0)} is in escrow. It is your turn.`,
    sending: 'Sending the vote…',
    settling: 'The vote is decided. Moving the money…',
    done: end?.paid ? `Job ${job?.jobId}: the seller got ${xlm(end.budget)}.` : `Job ${job?.jobId}: the buyer got ${xlm(end?.budget ?? 0)} back.`,
    failed: `This job stopped: ${error}. Testnet or its faucet may be busy. You can start a new one, and the recorded job above still works.`,
  }[phase];
  return {
    now,
    canStart: ['idle', 'done', 'failed'].includes(phase),
    canVote: phase === 'voting',
    ask: phase === 'voting' ? `Reviewer ${seat} of 3: should the seller be paid?` : '',
    txs: txs.map((t) => `<li><a href="${EXPLORER}${esc(t.txHash)}" target="_blank" rel="noopener noreferrer">${esc(t.label)}<span>${esc(print(t.txHash))}</span></a></li>`).join(''),
    work: job ? workHtml(job) : '',
    end: phase === 'done' ? endHtml(end) : '',
  };
}

function workHtml(job) {
  const row = (label, a, b) => `<tr class="${a === b ? 'ok' : 'bad'}"><th scope="row">${label}</th><td>${esc(a)}</td><td>${esc(b)} <b>${a === b ? 'same' : 'different'}</b></td></tr>`;
  return `<h3>The seller’s answer, and the same work done again</h3>
<p>The job was to summarise <a href="${EXPLORER}${esc(job.again.tx_hash)}" target="_blank" rel="noopener noreferrer">the transaction that made these accounts</a>. This page read that transaction again and rebuilt the answer.</p>
<table><thead><tr><th scope="col">Value</th><th scope="col">Seller</th><th scope="col">Done again</th></tr></thead>
<tbody>${FIELDS.map(([k, label]) => row(label, said(job.answer[k]), said(job.again[k]))).join('')}${row('Fingerprint', print(job.workHash), print(job.redone))}</tbody></table>
<p>${job.workHash === job.redone ? 'The fingerprints match.' : 'The fingerprints differ, so the seller’s answer is not what the work gives.'} The contract counts votes. It can’t see this table, so you decide.</p>`;
}

const endHtml = (end) => `<p>${end.fees ? `The contract calls cost ${xlm(end.fees)} in network fees, paid in test money. ` : ''}The keys were only in this tab and nobody can use these accounts once you close it.</p>`;
