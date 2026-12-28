import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLive, liveScene, liveView, mountLive } from '../web/live.mjs';
import { FakeChain, fixtureTxs, acct } from './helpers.mjs';

const TX = fixtureTxs.find((t) => t.fee_charged !== '1');

function setUp({ over = {}, connect, ...times } = {}) {
  const chain = new FakeChain();
  let n = 0;
  const tx = (p) => Promise.resolve(p).then(() => ({ txHash: String(++n).padStart(64, '0') }));
  const wallet = {
    buyer: acct(20), seller: acct(21), committee: [acct(22), acct(23), acct(24)],
    fund: async () => ({ txHash: TX.hash }), open: (o) => chain.open(o), approveCommittee: (id) => tx(chain.approveCommittee(id)),
    accept: (id, m) => tx(chain.accept(id, m)), vote: (...a) => tx(chain.vote(...a)), submit: (id, h) => chain.submit(id, h), finalize: (id) => tx(chain.finalize(id)), ...over,
  };
  const seen = [];
  const states = [];
  const tools = { wallet, reader: chain, fetchTx: async (_s, h) => (h === TX.hash ? TX : { fee_charged: '100' }), sleep: async () => {} };
  const live = createLive({ ...times, connect: connect ?? (async () => tools), paint: (s) => { states.push({ ...s, job: s.job && { ...s.job, votes: [...s.job.votes] } }); seen.push({ phase: s.phase, ...liveView(s) }); } });
  return { chain, live, seen, states, tools, last: () => seen.at(-1) };
}

test('an honest job on the page: matching table, two yes votes, the seller is paid', async () => {
  const { live, seen, last } = setUp();
  await live.start(true);
  assert.match(last().now, /Job 1 is live and 100 XLM is in escrow/);
  assert.match(last().ask, /^The fingerprints match\. Reviewer 1 of 3/);
  assert.match(last().work, /The fingerprints match\./);
  assert.doesNotMatch(last().work, /different/);
  assert.ok(last().canVote && !last().canStart);
  await live.vote(true);
  assert.match(last().ask, /Reviewer 2 of 3/);
  await live.vote(true);
  assert.match(last().now, /the seller got 100 XLM/);
  assert.match(last().end, /network fees, paid in test money/);
  assert.match(last().end, /<a href="[^"]+\/tx\/\d{64}"[^>]*>See the payout on the explorer<\/a>/);
  assert.ok(last().canStart && !last().canVote);
  assert.equal(last().txs.match(/<li>/g).length, 10);
  assert.deepEqual([...new Set(seen.map((v) => v.phase))], ['opening', 'voting', 'sending', 'settling', 'done']);
});

test('a changed answer on the page: the fee and the fingerprint differ, two no votes refund the buyer', async () => {
  const { live, last } = setUp();
  await live.start(false);
  assert.equal(last().work.match(/class="bad"/g).length, 2);
  assert.match(last().work, /The fingerprints differ/);
  assert.match(last().ask, /^The fingerprints differ\. Reviewer 1 of 3/); // the buttons can cover the rows that differ
  await live.vote(false);
  await live.vote(false);
  assert.match(last().now, /the buyer got 100 XLM back/);
});

test('a second press does nothing while a job opens or a vote is on its way', async () => {
  const { live, chain } = setUp();
  await Promise.all([live.start(true), live.start(true)]);
  assert.equal(chain.log.filter((l) => l === 'open').length, 1);
  await Promise.all([live.vote(true), live.vote(true)]);
  assert.equal(chain.votes.length, 1);
  await live.start(true);
  assert.equal(chain.log.filter((l) => l === 'open').length, 1);
});

test('when testnet refuses, the page says so and offers a new start', async () => {
  const faucet = setUp({ over: { fund: async () => { throw new Error('faucet <b>busy</b>'); } } });
  await faucet.live.start(true);
  assert.match(faucet.last().now, /This job is not ready for votes yet: faucet <b>busy<\/b>/); // page.mjs sets this one with textContent
  assert.ok(faucet.last().canStart && !faucet.last().canVote);
  const sdk = setUp({ connect: async () => { throw new Error('no sdk'); } });
  await sdk.live.start(true);
  assert.equal(sdk.last().phase, 'failed');
  assert.match(sdk.last().now, /could not load its Stellar code .* Reload/);
  assert.equal(sdk.last().canStart, false);
  assert.deepEqual([faucet.last().canRetry, sdk.last().canRetry], [true, false]);
});

test('a vote that fails can be tried again on the same job, and is counted once', async () => {
  const { live, chain, tools, last } = setUp();
  await live.start(true);
  const real = tools.wallet.vote;
  tools.wallet.vote = async () => { throw new Error('no route'); };
  await live.vote(true);
  assert.equal(last().phase, 'stuck');
  assert.match(last().now, /The vote is not confirmed: no route\. The money is still in the contract/);
  assert.ok(last().canRetry && last().canStart && !last().canVote);
  await live.vote(true); // the vote buttons are gone, so this does nothing
  assert.equal(last().phase, 'stuck');
  tools.wallet.vote = real;
  await Promise.all([live.retry(), live.retry()]);
  assert.equal(chain.votes.length, 1);
  assert.match(last().ask, /Reviewer 2 of 3/);
  await live.vote(true);
  assert.match(last().now, /the seller got 100 XLM/);
  assert.equal(chain.log.filter((l) => l === 'open').length, 1);
  await live.retry(); // nothing left to repeat
  assert.equal(last().phase, 'done');
});

test('a payout that fails is tried again without a new vote, and a payout that landed is not sent twice', async () => {
  const { live, chain, tools, last } = setUp();
  await live.start(true);
  const { finalize } = tools.wallet;
  const { getJob } = chain;
  let sent = 0;
  tools.wallet.finalize = async () => { throw new Error('busy'); };
  await live.vote(true);
  await live.vote(true);
  assert.match(last().now, /Moving the money is not confirmed: busy/);
  tools.wallet.finalize = (id) => { sent += 1; chain.getJob = async () => { throw new Error('down'); }; return finalize(id); };
  await live.retry();
  assert.match(last().now, /end state could not be read/);
  chain.getJob = getJob;
  await live.retry();
  assert.match(last().now, /the seller got 100 XLM/);
  assert.deepEqual([sent, chain.votes.length, last().txs.match(/<li>/g).length], [1, 2, 10]);
});

test('a job that gets stuck while opening carries on from the step that failed', async () => {
  for (const step of ['fund', 'open', 'approveCommittee', 'accept', 'submit']) {
    const { live, chain, tools, last } = setUp();
    const real = tools.wallet[step];
    let failed = false;
    tools.wallet[step] = async (...a) => { if (!failed) { failed = true; throw new Error('no route'); } return real(...a); };
    await live.start(true);
    assert.equal(last().phase, 'stuck', step);
    assert.match(last().now, /not ready for votes yet: no route\. Try again carries on/);
    await live.retry();
    assert.equal(last().phase, 'voting', step);
    assert.equal(new Set(chain.log).size, chain.log.length, `${step}: ${chain.log}`); // no step was sent twice
    assert.equal(last().txs.match(/<li>/g).length, 7, step);
  }
});

test('a reviewer who is still joining when another one fails is waited for, not sent again', async () => {
  const { live, chain, tools, last } = setUp();
  const real = tools.wallet.accept;
  let go;
  let sent = 0;
  tools.wallet.accept = async (id, m) => {
    sent += 1;
    if (m === acct(22) && sent <= 3) throw new Error('refused');
    if (m === acct(23)) await new Promise((r) => { go = r; });
    return real(id, m);
  };
  await live.start(true);
  assert.equal(last().phase, 'stuck');
  const again = live.retry();
  await new Promise((r) => setImmediate(r));
  go();
  await again;
  assert.equal(last().phase, 'voting');
  assert.equal(sent, 4); // three reviewers and one second try
  assert.equal(chain.log.filter((l) => l.startsWith('accept')).length, 3);
});

test('the picture follows the job: money, reviewers and votes', async () => {
  const { live, states } = setUp();
  await live.start(true);
  await live.vote(false);
  await live.vote(true);
  await live.vote(true);
  const seen = states.map(liveScene).map((s) => (s ? `${s.coin} ${s.seats.join(' ')}` : 'hidden'));
  assert.equal(seen[0], 'buyer empty empty empty');
  assert.ok(seen.includes('escrow empty empty empty'));
  assert.ok(seen.includes('escrow joined joined joined'));
  assert.ok(seen.includes('escrow no yes yes'));
  assert.equal(seen.at(-1), 'seller no yes yes');
  const paid = states.findIndex((s) => s.txs.some((t) => t.label === 'The seller is paid'));
  assert.ok(!states[paid].end && seen[paid].startsWith('seller')); // before the end is read back
  assert.equal(liveScene({ phase: 'idle', txs: [] }), null);
  assert.equal(liveScene({ phase: 'failed', reload: true, txs: [] }), null);
  const refund = setUp();
  await refund.live.start(false);
  await refund.live.vote(false);
  await refund.live.vote(false);
  assert.deepEqual(liveScene(refund.states.at(-1)), { coin: 'buyer', seats: ['no', 'no', 'joined'] });
});

test('only Try again looks like the next step while a job is stuck', async () => {
  const at = {};
  const $ = (id) => (at[id] ??= { hidden: false, className: '', textContent: '', focus() {}, scrollIntoView() {}, getBoundingClientRect: () => ({ top: 9 }), insertAdjacentHTML() {} });
  const { tools } = setUp();
  const real = tools.wallet.vote;
  tools.wallet.vote = async () => { throw new Error('late'); };
  mountLive({ $, connect: async () => tools });
  await $('live-honest').onclick();
  await $('live-yes').onclick();
  assert.equal($('live-retry').hidden, false);
  assert.equal($('live-honest').className, 'quiet');
  tools.wallet.vote = real;
  await $('live-again').onclick();
  await $('live-yes').onclick();
  assert.equal($('live-honest').className, '');
});

const never = () => new Promise(() => {});
const ms = (n) => new Promise((r) => setTimeout(r, n));

test('Stellar code that never loads ends in a message', async () => {
  const { live, last } = setUp({ connect: never, loadMs: 20 });
  await live.start(true);
  assert.equal(last().phase, 'failed');
  assert.match(last().now, /could not load its Stellar code \(no answer in 0\.02 seconds\)\. Reload/);
});

test('a long wait says so and can be left, and the job left behind changes nothing later', async () => {
  for (const [step, words] of [['approveCommittee', /Still on step 3 of 7/], ['vote', /Still sending the vote/], ['finalize', /Still moving the money/]]) {
    const { live, chain, tools, last, seen } = setUp({ slowMs: 20 });
    const real = tools.wallet[step];
    let go;
    tools.wallet[step] = (...a) => new Promise((r) => { go = () => r(real(...a)); });
    const open = live.start(true);
    const rest = step === 'approveCommittee' ? open : open.then(() => live.vote(true)).then(() => live.vote(true));
    await ms(60);
    assert.match(last().now, words, step);
    assert.ok(last().canLeave && !last().canRetry && !last().canStart, step);
    live.leave();
    assert.equal(last().phase, 'left', step);
    assert.ok(last().canStart && !last().canLeave && !last().canVote, step);
    const painted = seen.length;
    const sent = chain.log.length;
    go();
    await rest;
    assert.equal(seen.length, painted, `${step}: the old job painted again`);
    assert.ok(chain.log.length <= sent + (step === 'approveCommittee' ? 5 : 1), `${step}: ${chain.log}`); // steps already on their way
    tools.wallet[step] = real;
    await live.start(true);
    assert.equal(last().phase, 'voting', step);
    assert.equal(last().canLeave, false, step);
  }
});

test('a step that fails after its job was left does not stop the next job', async () => {
  for (const step of ['approveCommittee', 'vote', 'finalize']) {
    const { live, tools, last } = setUp({ slowMs: 20 });
    const real = tools.wallet[step];
    let fail;
    tools.wallet[step] = () => new Promise((_, no) => { fail = () => no(new Error('late failure')); });
    const open = live.start(true);
    const rest = step === 'approveCommittee' ? open : open.then(() => live.vote(true)).then(() => live.vote(true));
    await ms(60);
    live.leave();
    tools.wallet[step] = real;
    await live.start(true);
    fail();
    await rest;
    assert.equal(last().phase, 'voting', step);
    assert.doesNotMatch(last().now, /late failure/, step);
  }
});

test('when only the reading back is slow, the page does not say the money is still moving', async () => {
  const { live, chain, last } = setUp({ slowMs: 20 });
  const real = chain.getJob.bind(chain);
  const opening = setUp({ slowMs: 20 });
  opening.chain.getJob = never;
  opening.live.start(true);
  await live.start(true);
  await live.vote(true);
  chain.getJob = never;
  live.vote(true);
  await ms(60);
  assert.match(last().now, /The money has moved\. Still reading how the job ended/);
  assert.match(opening.last().now, /Every step is on the chain\. Still reading the job back/);
  live.leave();
  opening.live.leave();
  chain.getJob = real;
});

test('a wait that moves on starts counting again, and nobody can leave before it is long', async () => {
  const { live, seen, tools, last } = setUp({ slowMs: 60 });
  const real = tools.wallet.accept;
  tools.wallet.approveCommittee = ((f) => async (id) => { await ms(40); return f(id); })(tools.wallet.approveCommittee);
  tools.wallet.accept = async (id, m) => { await ms(40); return real(id, m); };
  const going = live.start(true);
  live.leave();
  assert.equal(last().phase, 'opening');
  await going;
  assert.equal(last().phase, 'voting');
  assert.equal(seen.filter((v) => v.canLeave).length, 0);
  await ms(80);
  assert.equal(last().canLeave, false); // waiting for the visitor is not a slow network
});

test('leaving a stuck job for a new one works', async () => {
  const { live, tools, last } = setUp();
  await live.start(true);
  const real = tools.wallet.vote;
  tools.wallet.vote = async () => { throw new Error('late'); };
  await live.vote(true);
  tools.wallet.vote = real;
  await live.start(true);
  assert.equal(last().phase, 'voting');
  assert.equal(last().canRetry, false);
});

test('while it opens, the status line counts the steps, and only waiting shows as busy', async () => {
  const { live, seen } = setUp();
  await live.start(true);
  const opening = seen.filter((v) => v.phase === 'opening').map((v) => v.now.match(/step (\d) of 7/)?.[1]);
  assert.deepEqual([...new Set(opening)], ['1', '2', '3', '4', '5', '6', '7']);
  await live.vote(true);
  await live.vote(true);
  assert.deepEqual([...new Set(seen.map((v) => `${v.phase} ${v.mood}`))], ['opening busy', 'voting ', 'sending busy', 'settling busy', 'done result']);
});

test('the result and the errors are placed where the vote buttons were: after the table, before the start buttons', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const at = ['live-work', 'live-now', 'live-end', 'live-votes', 'live-retry', 'live-leave', 'live-stage', 'live-start', 'live-txs'].map((id) => page.indexOf(`id="${id}"`));
  assert.ok(at.every((x) => x > 0));
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
});

test('a step of a stopped job that lands late is not listed under the next job', async () => {
  const late = [];
  let first = true;
  const { live, last, tools } = setUp();
  const real = tools.wallet.accept;
  tools.wallet.accept = (id, m) => {
    if (!first) return real(id, m);
    if (m === acct(22)) return Promise.reject(new Error('refused'));
    return new Promise((r) => late.push(() => r({ txHash: 'f'.repeat(64) })));
  };
  await live.start(true);
  first = false;
  await live.start(true);
  late.forEach((go) => go());
  await new Promise((r) => setImmediate(r));
  assert.equal(last().phase, 'voting');
  assert.doesNotMatch(last().txs, /f{64}/);
});

test('the buttons: start is enabled, vote buttons appear in turn, Yes pays and No refunds, the list only grows', async () => {
  for (const [press, words] of [['live-yes', /seller got/], ['live-no', /buyer got/]]) {
    const { chain, tools } = setUp();
    const made = {};
    let focused = 0;
    let rebuilt = 0;
    const el = (id) => {
      let html = '';
      return { hidden: ['live-votes', 'live-retry', 'live-leave'].includes(id), textContent: '', scrollIntoView() {}, getBoundingClientRect: () => ({ top: 9 }), disabled: true, focus() { focused += 1; }, insertAdjacentHTML(_w, h) { html += h; }, get innerHTML() { return html; }, set innerHTML(v) { if (id === 'live-txs' && html) rebuilt += 1; html = v; } };
    };
    const $ = (id) => (made[id] ??= el(id));
    mountLive({ $, connect: async () => tools });
    assert.deepEqual([$('live-honest').disabled, $('live-wrong').disabled], [false, false]);
    await $(press === 'live-yes' ? 'live-honest' : 'live-wrong').onclick();
    assert.deepEqual([$('live-start').hidden, $('live-votes').hidden], [true, false]);
    assert.match($('live-work').innerHTML, press === 'live-yes' ? /fingerprints match/ : /fingerprints differ/);
    await $(press).onclick();
    await $(press).onclick();
    assert.deepEqual(chain.votes.map((v) => v.approve), Array(2).fill(press === 'live-yes'));
    assert.match($('live-now').textContent, words);
    assert.deepEqual([$('live-start').hidden, $('live-votes').hidden], [false, true]);
    assert.equal($('live-txs').innerHTML.match(/<li>/g).length, 10);
    assert.deepEqual([focused, rebuilt], [3, 0]); // one start and two votes
  }
});
