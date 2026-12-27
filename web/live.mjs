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
  let run = 0;
  const set = (over) => { s = { ...s, ...over }; paint(s); };
  // A step that lands after its job stopped belongs to that job, not to the one started since.
  const sayFor = (mine) => (step) => { if (mine === run) set({ txs: [...s.txs, step] }); };
  const fail = (e) => set({ phase: 'failed', error: String(e?.message ?? e).split('\n')[0].slice(0, 240) });

  return {
    /** Every start makes new accounts, so a job that stopped half way never blocks the next one. */
    async start(honest) {
      if (!['idle', 'done', 'failed'].includes(s.phase)) return;
      set({ phase: 'opening', txs: [], job: null, end: null, error: null });
      run += 1;
      try {
        tools = await connect();
      } catch (e) {
        return set({ phase: 'failed', reload: true, error: `This page could not load its Stellar code (${e?.message ?? e}). Reload the page to try again.` });
      }
      try {
        set({ job: await openJob({ ...tools, honest, say: sayFor(run) }), phase: 'voting' });
      } catch (e) { fail(e); }
    },
    async vote(approve) {
      if (s.phase !== 'voting') return; // a second press while the first vote is on its way
      set({ phase: 'sending' });
      try {
        if (await castVote({ ...tools, job: s.job, approve, say: sayFor(run) }) === 'pending') return set({ phase: 'voting' });
        set({ phase: 'settling' });
        set({ end: await settle({ ...tools, job: s.job, say: sayFor(run) }), phase: 'done' });
      } catch (e) { fail(e); }
    },
  };
}

/** What the section shows for a state: text for the status line and html for the rest. */
export function liveView({ phase, txs, job, end, error, reload }) {
  const seat = job ? job.votes.length + 1 : 0;
  const now = {
    idle: '',
    opening: 'Opening your job on Stellar testnet. Each step shows below as it lands.',
    voting: `Job ${job?.jobId} is live and ${xlm(job?.budget ?? 0)} is in escrow. It is your turn.`,
    sending: 'Sending the vote…',
    settling: 'The vote is decided. Moving the money…',
    done: end?.paid ? `Job ${job?.jobId}: the seller got ${xlm(end.budget)}.` : `Job ${job?.jobId}: the buyer got ${xlm(end?.budget ?? 0)} back.`,
    failed: reload ? error : `This job stopped: ${error}. You can start a new one, and the recorded job above still works.`,
  }[phase];
  return {
    now,
    canStart: ['idle', 'done', 'failed'].includes(phase) && !reload,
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

/** Connects the section's elements to the job. `$` finds an element by id. */
export function mountLive({ $, connect }) {
  const drawn = {};
  const paint = (state) => {
    const v = liveView(state);
    // A pressed button is about to disappear, so keyboard focus moves to the line that says what happens next.
    const pressed = !($('live-start').hidden && $('live-votes').hidden) && !v.canStart && !v.canVote;
    if (pressed) $('live-now').focus({ preventScroll: true });
    $('live-now').textContent = v.now;
    $('live-start').hidden = !v.canStart;
    $('live-votes').hidden = !v.canVote;
    $('live-ask').textContent = v.ask;
    for (const part of ['txs', 'work', 'end']) {
      const had = drawn[part] ?? '';
      if (v[part] === had) continue;
      // Adding to the list instead of rebuilding it keeps the focus on a link someone is using.
      if (had && v[part].startsWith(had)) $(`live-${part}`).insertAdjacentHTML('beforeend', v[part].slice(had.length));
      else $(`live-${part}`).innerHTML = v[part];
      drawn[part] = v[part];
    }
  };
  const live = createLive({ connect, paint });
  $('live-honest').onclick = () => live.start(true);
  $('live-wrong').onclick = () => live.start(false);
  $('live-yes').onclick = () => live.vote(true);
  $('live-no').onclick = () => live.vote(false);
  for (const id of ['live-honest', 'live-wrong']) $(id).disabled = false;
}
