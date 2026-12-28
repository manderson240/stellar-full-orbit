import { deliverableOf } from '../src/deliverable.mjs';
import { until } from '../src/live-job.mjs';
import { SpecError, explainTx, parseSpec } from '../src/policy.mjs';
import { within } from './live.mjs';
import { EXPLORER, esc, print, xlm } from './story.mjs';

// The "Be a reviewer" section: one reviewer with a key made in this browser, on a job that somebody
// else opens. Everything it knows about the job comes from the chain and from Horizon. No DOM above mountReview.

const ZERO = '0x' + '00'.repeat(32);
const MOOD = { loading: 'busy', ready: 'busy', joining: 'busy', joined: 'busy', sending: 'busy', voted: 'busy', done: 'result', failed: 'trouble', stuck: 'trouble', refused: 'trouble' };
const STARTS = ['idle', 'failed'];
const OPEN = ['Open', 'Funded', 'Submitted'];
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (e) => String(e?.message ?? e).split('\n')[0].slice(0, 240);

/** @param {{connect:() => Promise<{reviewer:object, reader:object, fetchTx:Function}>, paint:(state:object) => void}} o */
export function createReview({ connect, paint, sleep = pause, pollMs = 3000, loadMs = 45_000 }) {
  let s = { phase: 'idle', txs: [] };
  let tools;
  let again; // what Try again does
  let from; // where to read on for approved jobs
  const approved = []; // jobs not looked at yet
  const queue = []; // jobs that name this reviewer
  let left = []; // open jobs they went away from, to go back to once the seller has answered
  const failed = new Set(); // jobs they went away from because a step failed
  const set = (over) => { s = { ...s, ...over }; paint(s); };
  const sent = (label, { txHash }) => ({ txs: [...s.txs, { label, txHash }] });

  /** Looks once for jobs to go to: new ones that name this reviewer, and left ones that are ready for a vote by now. */
  async function look() {
    const { reviewer, reader } = tools;
    for (const jobId of left) {
      const job = await read(jobId);
      if (job?.state === 'Submitted') queue.push(jobId);
      if (job && (job.state === 'Submitted' || !OPEN.includes(job.state))) left = left.filter((id) => id !== jobId);
    }
    try {
      const got = await reader.getApproved(from);
      from = got.cursor;
      approved.push(...got.jobIds);
    } catch {
      // Testnet did not answer. The cursor says where to go on.
    }
    for (const jobId of approved.splice(0)) {
      const cfg = await reader.getConfig(jobId).catch(() => null);
      if (!cfg) approved.push(jobId); // looked at again next time, and it does not hold up the jobs after it
      else if (cfg.committee.includes(reviewer.address)) queue.push(jobId);
    }
  }

  /** Remembers an open job this reviewer goes away from. After a failed step only once, so two bad jobs cannot take turns for ever. */
  function leave(jobId, stuck) {
    if (!stuck || !failed.has(jobId)) left.push(jobId);
    if (stuck) failed.add(jobId);
  }

  /** Takes jobs one after the other, so the same link works again for the next one. */
  async function serve() {
    for (;;) {
      while (!queue.length) {
        await look();
        if (!queue.length) await sleep(pollMs);
      }
      const jobId = queue.shift();
      set({ jobId, txs: [], check: null, mine: undefined, end: null, more: false, fails: 0 });
      if (await join(jobId)) await follow(jobId);
    }
  }

  /** Shows how the job ended, if it did. */
  function ended(job) {
    if (!job || OPEN.includes(job.state)) return false;
    set({ phase: 'done', end: { paid: job.state === 'Completed', budget: job.budget } });
    return true;
  }
  const read = (jobId) => tools.reader.getJob(jobId).catch(() => null);

  /** True once this reviewer is in. False when the job is over, or another one came while this one was stuck. */
  async function join(jobId) {
    for (;;) {
      set({ phase: 'joining' });
      if (ended(await read(jobId))) return false;
      try {
        const cfg = await tools.reader.getConfig(jobId); // they may be in already, and joining twice is refused
        const step = cfg.accepted.includes(tools.reviewer.address) ? {} : sent('You join the job', await tools.reviewer.accept(jobId));
        set({ ...step, phase: 'joined' });
        return true;
      } catch (e) {
        if (ended(await read(jobId))) return false;
        let pressed = false;
        const press = new Promise((r) => { again = () => { pressed = true; r(); }; });
        set({ phase: 'stuck', error: `Joining job ${jobId} is not confirmed: ${short(e)}.` });
        while (!pressed && !queue.length) {
          await Promise.race([press, sleep(pollMs)]);
          if (pressed) break;
          if (ended(await read(jobId))) return false;
          await look();
        }
        if (!pressed) {
          leave(jobId, true);
          return false;
        }
      }
    }
  }

  /** Does the work when the seller has answered, then waits for the end or for a newer job. */
  async function follow(jobId) {
    for (;;) {
      const job = await read(jobId);
      if (s.phase !== 'sending' && ended(job)) return;
      if (job?.state === 'Submitted' && !s.check) {
        try {
          const cfg = await tools.reader.getConfig(jobId);
          const asked = parseSpec(cfg.spec);
          const mine = explainTx(asked, cfg.specHash, await until(() => tools.fetchTx(asked.source, asked.tx_hash), Boolean, 'the transaction to summarise', sleep));
          set({ phase: 'voting', budget: job.budget, check: { mine, redone: deliverableOf(mine), workHash: job.workHash } });
        } catch (e) {
          if (e instanceof SpecError) return set({ phase: 'refused', error: `Job ${jobId} asks for work this page cannot check (${e.message}), so it did not vote. The same link works for another job.` });
          // Anything else is read again on the next round.
        }
      }
      await look();
      await sleep(pollMs); // before the choice below, so nobody can press a button between leaving this job and showing the next
      // Whoever runs the job may have left it for a new one. A vote that is asked for, or on its way, comes first, and so does a second try.
      if (queue.length && (['joined', 'voted'].includes(s.phase) || (s.phase === 'stuck' && s.fails > 1))) {
        if (s.phase !== 'voted') leave(jobId, s.phase === 'stuck');
        return;
      }
      if (queue.length && !s.more) set({ more: true });
    }
  }

  return {
    async start() {
      if (!STARTS.includes(s.phase)) return;
      s = { phase: 'idle', txs: [] }; // every start is a new reviewer with a new key
      set({ phase: 'loading' });
      try {
        tools = await within(connect(), loadMs);
        from = await until(() => tools.reader.ledger(), Boolean, 'testnet', sleep);
      } catch (e) {
        return set({ phase: 'failed', error: `This page could not get ready (${short(e)}). Try again in a minute.` });
      }
      set({ phase: 'ready', address: tools.reviewer.address });
      await serve();
    },
    async vote(approve) {
      if (s.phase !== 'voting') return;
      const { jobId, check: { workHash, redone } } = s; // a second try is for this job too
      const cast = async () => {
        set({ phase: 'sending' });
        try {
          const step = await tools.reviewer.vote(jobId, approve, approve ? workHash : ZERO, redone);
          set({ ...sent(`You vote ${approve ? 'yes' : 'no'}`, step), phase: 'voted', mine: approve });
        } catch (e) {
          // Try again sends the same vote, because the first one may have landed after all.
          again = cast;
          set({ phase: 'stuck', fails: s.fails + 1, error: `Your vote is not confirmed: ${short(e)}.` });
        }
      };
      await cast();
    },
    async retry() {
      if (s.phase === 'stuck') await again();
    },
  };
}

export function reviewView({ phase, address, jobId, budget, check, txs, mine, end, error, more }, page = '') {
  const waits = more ? ' Another job is waiting for you after this one.' : '';
  const same = check && check.workHash === check.redone;
  return {
    now: {
      idle: '',
      loading: 'Making your key…',
      ready: 'You are ready. Open the link above in the browser that runs the job. This tab joins by itself, so keep it open.',
      joining: `Job ${jobId} names you as a reviewer. Joining…`,
      joined: `You joined job ${jobId}. Waiting for the seller’s answer…`,
      voting: `Job ${jobId} has ${xlm(budget ?? 0)} in escrow. Your vote is next.${waits}`,
      sending: 'Sending your vote…',
      voted: `Your ${mine ? 'yes' : 'no'} is on the chain. Waiting for the other reviewers. You can close this tab if you like.`,
      done: `Job ${jobId}: ${end?.paid ? 'the seller got' : 'the buyer got'} ${xlm(end?.budget ?? 0)}${end?.paid ? '' : ' back'}.${mine === undefined ? ' This tab has no confirmed vote from you on it.' : ''} The same link works for another job while this tab is open.`,
      failed: error,
      stuck: `${error}${waits}`,
      refused: error,
    }[phase],
    mood: MOOD[phase] ?? '',
    link: address && ['ready', 'done', 'refused'].includes(phase) ? `${page}#with=${address}` : '',
    canStart: STARTS.includes(phase),
    canVote: phase === 'voting',
    canRetry: phase === 'stuck',
    ask: phase === 'voting' ? `The fingerprints ${same ? 'match' : 'differ'}. Should the seller be paid?` : '',
    work: check ? `<h3>The same work, done again in this browser</h3>
<p>The job was to summarise <a href="${EXPLORER}${esc(check.mine.tx_hash)}" target="_blank" rel="noopener noreferrer">this transaction</a>. This tab read the request from the contract, did the work itself and compared the result with the fingerprint the seller put on the chain.</p>
<table><tbody><tr><th scope="row">Seller’s fingerprint</th><td>${esc(print(check.workHash))}</td></tr><tr class="${same ? 'ok' : 'bad'}"><th scope="row">Your fingerprint</th><td>${esc(print(check.redone))} <b>${same ? 'same' : 'different'}</b></td></tr></tbody></table>` : '',
    txs: txs.map((t) => `<li><a href="${EXPLORER}${esc(t.txHash)}" target="_blank" rel="noopener noreferrer">${esc(t.label)}<span>${esc(print(t.txHash))}</span></a></li>`).join(''),
  };
}

export function mountReview({ $, connect, page, copy = (t) => navigator.clipboard.writeText(t), ...timing }) {
  const drawn = {};
  const paint = (state) => {
    const v = reviewView(state, page);
    const pressed = v.mood === 'busy' && !['review-begin', 'review-votes', 'review-retry'].every((id) => $(id).hidden);
    if (pressed) $('review-now').focus({ preventScroll: true });
    if ($('review-now').textContent !== v.now) $('review-now').textContent = v.now;
    $('review-now').className = `now ${v.mood}`;
    if (!v.canRetry && globalThis.document?.activeElement === $('review-again')) $('review-now').focus({ preventScroll: true });
    $('review-begin').hidden = !v.canStart;
    $('review-share').hidden = !v.link;
    $('review-link').value = v.link;
    $('review-votes').hidden = !v.canVote;
    $('review-retry').hidden = !v.canRetry;
    $('review-ask').textContent = v.ask;
    for (const part of ['work', 'txs']) {
      if (drawn[part] !== v[part]) $(`review-${part}`).innerHTML = drawn[part] = v[part];
    }
    if (pressed) $('review-now').scrollIntoView({ block: 'nearest' });
  };
  const review = createReview({ connect, paint, ...timing });
  $('review-start').onclick = () => review.start();
  $('review-yes').onclick = () => review.vote(true);
  $('review-no').onclick = () => review.vote(false);
  $('review-again').onclick = () => review.retry();
  $('review-copy').onclick = () => copy($('review-link').value).then(() => { $('review-copy').textContent = 'Copied'; }, () => $('review-link').select());
  $('review-start').disabled = false;
}
