import { deliverableOf } from '../src/deliverable.mjs';
import { until } from '../src/live-job.mjs';
import { SpecError, explainTx, parseSpec } from '../src/policy.mjs';
import { within } from './live.mjs';
import { EXPLORER, esc, print, xlm } from './story.mjs';

// The "Be a reviewer" section: one reviewer with a key made in this browser, on a job that somebody
// else opens. Everything it knows about the job comes from the chain and from Horizon. No DOM above mountReview.

const ZERO = '0x' + '00'.repeat(32);
const MOOD = { loading: 'busy', ready: 'busy', joining: 'busy', joined: 'busy', sending: 'busy', voted: 'busy', done: 'result', failed: 'trouble', stuck: 'trouble' };
const STARTS = ['idle', 'failed'];
const OPEN = ['Funded', 'Submitted'];
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (e) => String(e?.message ?? e).split('\n')[0].slice(0, 240);

/** @param {{connect:() => Promise<{reviewer:object, reader:object, fetchTx:Function}>, paint:(state:object) => void}} o */
export function createReview({ connect, paint, sleep = pause, pollMs = 3000, loadMs = 45_000 }) {
  let s = { phase: 'idle', txs: [] };
  let tools;
  let again;
  let from; // where to read on for approved jobs
  let todo = [];
  const set = (over) => { s = { ...s, ...over }; paint(s); };
  const stuck = (error, repeat) => { again = repeat; set({ phase: 'stuck', error }); };
  const sent = (label, { txHash }) => ({ txs: [...s.txs, { label, txHash }] });

  /** The next job that names this reviewer. */
  async function find() {
    const { reviewer, reader } = tools;
    for (;;) {
      try {
        const got = await reader.getApproved(from);
        from = got.cursor;
        todo.push(...got.jobIds);
        while (todo.length) {
          const cfg = await reader.getConfig(todo[0]);
          const jobId = todo.shift();
          if (cfg.committee.includes(reviewer.address)) return jobId;
        }
      } catch {
        // Testnet did not answer. The cursor and the list say where to go on.
      }
      await sleep(pollMs);
    }
  }

  /** Takes jobs one after the other, so the same link works again for the next one. */
  async function serve() {
    const jobId = await find();
    set({ jobId, txs: [], check: null, mine: undefined, end: null });
    await join(jobId);
  }

  async function join(jobId) {
    set({ phase: 'joining', jobId });
    try {
      set({ ...sent('You join the job', await tools.reviewer.accept(jobId)), phase: 'joined' });
    } catch (e) {
      return stuck(`Joining job ${jobId} is not confirmed: ${short(e)}.`, () => join(jobId));
    }
    await follow(jobId);
  }

  /** Does the work when the seller has answered, then waits for the end. */
  async function follow(jobId) {
    for (;;) {
      const job = await tools.reader.getJob(jobId).catch(() => null);
      if (job && !OPEN.includes(job.state) && s.phase !== 'sending') {
        set({ phase: 'done', end: { paid: job.state === 'Completed', budget: job.budget } });
        return serve();
      }
      if (job?.state === 'Submitted' && !s.check) {
        try {
          const cfg = await tools.reader.getConfig(jobId);
          const asked = parseSpec(cfg.spec);
          const mine = explainTx(asked, cfg.specHash, await until(() => tools.fetchTx(asked.source, asked.tx_hash), Boolean, 'the transaction to summarise', sleep));
          set({ phase: 'voting', budget: job.budget, check: { mine, redone: deliverableOf(mine), workHash: job.workHash } });
        } catch (e) {
          if (e instanceof SpecError) return set({ phase: 'failed', error: `Job ${jobId} asks for work this page cannot check (${e.message}), so it did not vote.` });
          // Anything else is read again on the next round.
        }
      }
      await sleep(pollMs);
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
      const { workHash, redone } = s.check;
      const cast = async () => {
        set({ phase: 'sending' });
        try {
          const step = await tools.reviewer.vote(s.jobId, approve, approve ? workHash : ZERO, redone);
          set({ ...sent(`You vote ${approve ? 'yes' : 'no'}`, step), phase: 'voted', mine: approve });
        } catch (e) {
          // Try again sends the same vote, because the first one may have landed after all.
          stuck(`Your vote is not confirmed: ${short(e)}.`, cast);
        }
      };
      await cast();
    },
    async retry() {
      if (s.phase === 'stuck') await again();
    },
  };
}

export function reviewView({ phase, address, jobId, budget, check, txs, mine, end, error }, page = '') {
  const same = check && check.workHash === check.redone;
  return {
    now: {
      idle: '',
      loading: 'Making your key…',
      ready: 'You are ready. Open the link above in the browser that runs the job. This tab joins by itself, so keep it open.',
      joining: `Job ${jobId} names you as a reviewer. Joining…`,
      joined: `You joined job ${jobId}. Waiting for the seller’s answer…`,
      voting: `Job ${jobId} has ${xlm(budget ?? 0)} in escrow. Your vote is next.`,
      sending: 'Sending your vote…',
      voted: `Your ${mine ? 'yes' : 'no'} is on the chain. Waiting for the other reviewers. You can close this tab if you like.`,
      done: `Job ${jobId}: ${end?.paid ? 'the seller got' : 'the buyer got'} ${xlm(end?.budget ?? 0)}${end?.paid ? '' : ' back'}.${mine === undefined ? ' It was decided without your vote.' : ''} The same link works for another job while this tab is open.`,
      failed: error,
      stuck: error,
    }[phase],
    mood: MOOD[phase] ?? '',
    link: address && (phase === 'ready' || phase === 'done') ? `${page}#with=${address}` : '',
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
