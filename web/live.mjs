import { castVote, nextSeat, openJob, readGuest, settle, standing } from '../src/live-job.mjs';
import { EXPLORER, esc, print, xlm } from './story.mjs';

// The "Run your own job" section: what it does and what it shows. No DOM in here, so Node tests cover
// it. page.mjs puts the view on the screen and passes `connect`, which loads the wallet and the readers.

const FIELDS = [['successful', 'Did it succeed?'], ['ledger', 'Ledger'], ['operation_count', 'Operations'], ['fee_charged', 'Fee in stroops']];
const STARTS = ['idle', 'done', 'failed', 'stuck', 'left'];
const MOOD = { opening: 'busy', sending: 'busy', settling: 'busy', done: 'result', failed: 'trouble', stuck: 'trouble' };
const STEPS = 7; // transactions before the first vote, one fewer with a reviewer from another browser
const SLOW = 60_000; // milliseconds without progress before the page says so and lets the visitor leave
const LOAD = 45_000; // for the Stellar code
const said = (v) => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v));

/** `promise`, or an error after `ms`. */
export function within(promise, ms) {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`no answer in ${ms / 1000} seconds`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** The reviewer's address in a page link: null without one, '' for a broken one. */
export const guestOf = (hash) => (/^#with=/.test(hash) ? hash.match(/^#with=(G[A-Z2-7]{55})$/)?.[1] ?? '' : null);

/** Both votes of this page are cast and they differ, so only the guest can decide. */
const split = ({ phase, seat }) => phase === 'waiting' && seat < 0;

/** @param {{connect:(guest:string|null) => Promise<{wallet:object, reader:object, fetchTx:Function}>, paint:(state:object) => void}} o */
export function createLive({ connect, paint, slowMs = SLOW, loadMs = LOAD, pollMs = 3000, pause = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let s = { phase: 'idle', txs: [] };
  let tools;
  let run = 0;
  let again; // what Try again repeats
  let slowly;
  /** Every change restarts the clock, so `slow` means this long without any progress. */
  const set = (over) => {
    s = { ...s, slow: false, ...over };
    clearTimeout(slowly);
    if (MOOD[s.phase] === 'busy' && !s.slow) slowly = setTimeout(() => set({ slow: true }), slowMs);
    paint(s);
  };
  // What arrives after its job stopped or was left belongs to that job, not to the one started since.
  const sayFor = (mine) => (step) => { if (mine === run) set({ txs: [...s.txs, step] }); };
  const short = (e) => String(e?.message ?? e).split('\n')[0].slice(0, 240);
  const stuck = (error, repeat) => { again = repeat; set({ phase: 'stuck', error }); };

  async function open(honest, steps) {
    const mine = run;
    set({ phase: 'opening' });
    try {
      const job = await openJob({ ...tools, honest, steps, say: sayFor(mine) });
      if (mine !== run) return;
      set({ job, seat: nextSeat(tools.wallet, job), phase: tools.wallet.guest ? 'waiting' : 'voting' });
      if (tools.wallet.guest) watch(mine, job);
    } catch (e) {
      if (mine === run) stuck(`This job is not ready for votes yet: ${short(e)}. Try again carries on from the last step that worked.`, () => open(honest, steps));
    }
  }
  /** Looks for the guest's vote until it is there. It counts whenever it lands, also after the visitor went on without it. */
  async function watch(mine, job) {
    for (let known = false; !known && mine === run && s.phase !== 'settling' && s.phase !== 'done';) {
      known = await readGuest({ ...tools, job, say: sayFor(mine) }).catch(() => false); // a failed read is asked again
      if (!known) await pause(pollMs);
    }
    // While a vote is on its way, or stuck, that vote's own path goes on from here.
    if (mine === run && (s.phase === 'waiting' || s.phase === 'voting')) await next();
  }
  /** After any vote: pay out if it is decided, otherwise ask for the next one. */
  async function next() {
    if (standing(s.job) !== 'pending') return pay();
    const seat = nextSeat(tools.wallet, s.job);
    set({ seat, phase: seat < 0 ? 'waiting' : 'voting' });
  }
  async function pay() {
    const mine = run;
    set({ phase: 'settling' });
    try {
      const end = await settle({ ...tools, job: s.job, say: sayFor(mine) });
      if (mine === run) set({ end, phase: 'done' });
    } catch (e) {
      if (mine === run) stuck(s.job.settledBy ? `${short(e)}. Try again to read how it ended.` : `Moving the money is not confirmed: ${short(e)}. Trying again never pays twice.`, pay);
    }
  }
  async function cast(approve) {
    if (standing(s.job) !== 'pending') return pay(); // the guest decided it while this vote was stuck
    const mine = run;
    set({ phase: 'sending' });
    try {
      await castVote({ ...tools, job: s.job, approve, say: sayFor(mine) });
    } catch (e) {
      // Try again sends the same vote, because the first one may have landed after all.
      if (mine === run) stuck(`The vote is not confirmed: ${short(e)}. The money is still in the contract.`, () => cast(approve));
      return;
    }
    if (mine === run) await next();
  }

  return {
    /** Every start makes new accounts, so a job that stopped half way never blocks the next one. */
    async start(honest, guest = null) {
      if (!STARTS.includes(s.phase) && !split(s)) return;
      const mine = ++run;
      set({ phase: 'opening', txs: [], job: null, seat: null, end: null, error: null, guest });
      try {
        tools = await within(connect(guest), loadMs);
      } catch (e) {
        if (e?.name === 'WalletError') return mine === run && set({ phase: 'failed', error: e.message });
        return mine === run && set({ phase: 'failed', reload: true, error: `This page could not load its Stellar code (${e?.message ?? e}). Reload the page to try again.` });
      }
      if (mine === run) await open(honest, new Map());
    },
    async vote(approve) {
      if (s.phase === 'voting') await cast(approve); // not on a second press while the first vote is on its way
    },
    /** Stops waiting for the reviewer in the other browser. Their vote still counts if it lands in time. */
    skip() {
      if (s.phase === 'waiting' && !split(s)) set({ phase: 'voting' });
    },
    async retry() {
      if (s.phase === 'stuck') await again();
    },
    /** Gives up on a long wait. The old job is left alone, and a new start makes new accounts. */
    leave() {
      if (!s.slow) return;
      run += 1;
      set({ phase: 'left' });
    },
  };
}

/** Where the money is and what each reviewer did, for the picture. Null while there is no job to show. */
export function liveScene({ phase, txs, job, end, reload }) {
  if (phase === 'idle' || reload) return null;
  const has = (label) => txs.some((t) => t.label.startsWith(label));
  const coin = end ? (end.paid ? 'seller' : 'buyer') : has('The seller is paid') ? 'seller' : has('The buyer is refunded') ? 'buyer' : has('Buyer opens the job and locks the money') ? 'escrow' : 'buyer';
  const seats = [0, 1, 2].map((i) => {
    const vote = job?.votes[i];
    return vote === undefined ? (has(`Reviewer ${i + 1} joins`) ? 'joined' : 'empty') : vote ? 'yes' : 'no';
  });
  return { coin, seats };
}

/** What the section shows for a state: text for the status line and html for the rest. */
export function liveView({ phase, txs, job, seat, guest, end, error, reload, slow }) {
  const steps = guest ? STEPS - 1 : STEPS;
  const step = `step ${Math.min(txs.length + 1, steps)} of ${steps}`;
  const theirs = guest && job?.votes[0] !== undefined ? `Reviewer 1 voted ${job.votes[0] ? 'yes' : 'no'} from another browser. ` : '';
  const waits = 'more than a minute without progress. Testnet may be slow. You can keep waiting, or stop here and start a new job.';
  const now = slow ? {
    opening: `${txs.length < steps ? `Still on ${step}` : 'Every step is on the chain. Still reading the job back'}, ${waits}`,
    sending: `Still sending the vote, ${waits}`,
    settling: `${job?.settledBy ? 'The money has moved. Still reading how the job ended' : 'Still moving the money'}, ${waits}`,
  }[phase] : {
    idle: '',
    opening: `Opening your job on Stellar testnet, ${step}. This usually takes about half a minute.`,
    waiting: seat < 0 ? `Your two votes on job ${job.jobId} differ, so reviewer 1 decides. Their vote shows up here by itself. You can also leave this job and start a new one.` : `Job ${job?.jobId} is live and ${xlm(job?.budget ?? 0)} is in escrow. ${txs.some((t) => t.label.startsWith('Reviewer 1 joins')) ? 'Reviewer 1 has joined from another browser and votes first.' : 'Waiting for reviewer 1 to join from the other browser.'} Their vote shows up here by itself.`,
    voting: `Job ${job?.jobId} is live and ${xlm(job?.budget ?? 0)} is in escrow. ${theirs}It is your turn.`,
    sending: 'Sending the vote…',
    settling: 'The vote is decided. Moving the money…',
    done: end?.paid ? `Job ${job?.jobId}: the seller got ${xlm(end.budget)}.` : `Job ${job?.jobId}: the buyer got ${xlm(end?.budget ?? 0)} back.`,
    failed: error,
    stuck: error,
    left: 'You left that job. It only held test money, and you can start a new one.',
  }[phase];
  return {
    now,
    mood: MOOD[phase] ?? '',
    canStart: (STARTS.includes(phase) || split({ phase, seat })) && !reload,
    canRetry: phase === 'stuck',
    canLeave: Boolean(slow),
    canSkip: phase === 'waiting' && seat >= 0,
    canVote: phase === 'voting',
    ask: phase === 'voting' ? `The fingerprints ${job.workHash === job.redone ? 'match' : 'differ'}. Reviewer ${seat + 1} of 3: should the seller be paid?` : '',
    txs: txs.map((t) => `<li><a href="${EXPLORER}${esc(t.txHash)}" target="_blank" rel="noopener noreferrer">${esc(t.label)}<span>${esc(print(t.txHash))}</span></a></li>`).join(''),
    work: job ? workHtml(job) : '',
    end: phase === 'done' ? endHtml(end, guest, theirs) : '',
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

const endHtml = (end, guest, theirs) => `${theirs ? `<p>${theirs}This page never had that key.</p>\n` : ''}<p><a href="${EXPLORER}${esc(end.txHash)}" target="_blank" rel="noopener noreferrer">See the ${end.paid ? 'payout' : 'refund'} on the explorer</a></p>
<p>${end.fees ? `The contract calls cost ${xlm(end.fees)} in network fees, paid in test money. ` : ''}The ${guest ? 'other ' : ''}keys were only in this tab and nobody can use these accounts once you close it.</p>`;

/** Whether the next job has a reviewer from another browser, above the start buttons. */
export function guestHtml(guest) {
  if (guest === null) return '';
  if (!guest) return '<p>That reviewer link is not complete. Ask for it again, or run the job alone.</p>';
  return `<p><b>Reviewer 1 is in another browser.</b> Their address is <code>${esc(guest)}</code>, and this page never sees their key. Start a job, and they vote first. The page plays the other two reviewers and you cast their votes.</p>
<p><a href="#live">Run it alone instead</a></p>`;
}

/** Connects the section's elements to the job. `$` finds an element by id, `draw` draws the picture. */
export function mountLive({ $, connect, draw = () => {}, where = globalThis.location, on = globalThis.addEventListener }) {
  const drawn = {};
  const top = (id) => $(id).getBoundingClientRect().top;
  const paint = (state) => {
    const v = liveView(state);
    // A pressed button is about to disappear, so keyboard focus moves to the line that says what happens next.
    const pressed = !['live-start', 'live-votes', 'live-retry', 'live-wait'].every((id) => $(id).hidden) && v.mood === 'busy';
    if (pressed) $('live-now').focus({ preventScroll: true });
    if ($('live-now').textContent !== v.now) $('live-now').textContent = v.now;
    $('live-now').className = `now ${v.mood}`;
    const scene = liveScene(state);
    $('live-stage').hidden = !scene;
    if (scene) draw(scene);
    $('live-start').hidden = !v.canStart;
    $('live-honest').className = v.canRetry ? 'quiet' : ''; // one dark button at a time
    $('live-guest').hidden = !v.canStart; // it is about the next job
    if (!v.canSkip && globalThis.document?.activeElement === $('live-skip')) $('live-now').focus({ preventScroll: true });
    $('live-wait').hidden = !v.canSkip;
    $('live-votes').hidden = !v.canVote;
    $('live-retry').hidden = !v.canRetry;
    if (!v.canLeave && globalThis.document?.activeElement === $('live-stop')) $('live-now').focus({ preventScroll: true });
    $('live-leave').hidden = !v.canLeave;
    $('live-ask').textContent = v.ask;
    for (const part of ['txs', 'work', 'end']) {
      const had = drawn[part] ?? '';
      if (v[part] === had) continue;
      // Adding to the list instead of rebuilding it keeps the focus on a link someone is using.
      if (had && v[part].startsWith(had)) $(`live-${part}`).insertAdjacentHTML('beforeend', v[part].slice(had.length));
      else $(`live-${part}`).innerHTML = v[part];
      drawn[part] = v[part];
    }
    if (pressed) $('live-now').scrollIntoView({ block: 'nearest' });
    if (v.canRetry) $('live-retry').scrollIntoView({ block: 'nearest' });
    // Only for someone who is looking at the status line, because this one comes without a press.
    if (v.canLeave && top('live-now') > 0 && top('live-now') < globalThis.innerHeight) $('live-leave').scrollIntoView({ block: 'nearest' });
    if (v.mood === 'result') $('live-stage').scrollIntoView({ block: 'nearest' }); // the line above it stays on screen
    // The table appears above the line someone is reading. If it landed above the screen, go to its top.
    if ((v.canVote || v.canSkip) && state.job.votes.length === 0 && top('live-work') < 0 && top('live-now') > 0) $('live-work').scrollIntoView();
  };
  const live = createLive({ connect, paint });
  let guest = null;
  const invited = () => {
    guest = guestOf(where?.hash ?? '');
    $('live-guest').innerHTML = guestHtml(guest);
    if (guest !== null) $('live').scrollIntoView();
  };
  invited();
  on?.('hashchange', invited); // a link opened in a tab that already shows this page
  $('live-honest').onclick = () => live.start(true, guest || null);
  $('live-wrong').onclick = () => live.start(false, guest || null);
  $('live-skip').onclick = () => live.skip();
  $('live-yes').onclick = () => live.vote(true);
  $('live-no').onclick = () => live.vote(false);
  $('live-again').onclick = () => live.retry();
  $('live-stop').onclick = () => live.leave();
  for (const id of ['live-honest', 'live-wrong']) $(id).disabled = false;
}
