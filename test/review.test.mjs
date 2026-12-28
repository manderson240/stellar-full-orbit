import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, StrKey, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { createLive, guestHtml, guestOf, liveScene, liveView, mountLive } from '../web/live.mjs';
import { createReview, mountReview, reviewView } from '../web/review.mjs';
import { deliverableOf } from '../src/deliverable.mjs';
import { explainTx, parseSpec } from '../src/policy.mjs';
import { readGuest } from '../src/live-job.mjs';
import { createReader } from '../src/rpc.mjs';
import { JobChain, acct, ctr, fixtureTxs } from './helpers.mjs';

const TX = fixtureTxs.find((t) => t.fee_charged !== '1');
const GUEST = acct(30);
const ms = (n) => new Promise((r) => setTimeout(r, n));
const idle = (n) => new Promise((r) => setTimeout(r, n).unref()); // a page still polling does not keep the test run open
const never = () => new Promise(() => {});
async function when(what, tries = 400) {
  for (let i = 0; i < tries; i++) { if (what()) return; await ms(2); }
  throw new Error(`never happened: ${what}`);
}

/** The reviewer in the other browser, straight on the chain. */
async function guest(chain, id, approve) {
  if (!chain.jobs.get(id).cfg.accepted.includes(GUEST)) await chain.accept(id, GUEST);
  const { workHash } = await chain.getJob(id);
  return chain.vote(id, GUEST, approve, workHash, workHash);
}

/** Two pages on one chain. They share nothing else: the job page gets only the address from the link. */
function setUp({ over = {}, review = {} } = {}) {
  const chain = new JobChain();
  const signed = [];
  const walletFor = (guest) => ({
    buyer: acct(20), seller: acct(21), committee: guest ? [guest, acct(23), acct(24)] : [acct(22), acct(23), acct(24)], guest,
    fund: async () => ({ txHash: TX.hash }), open: (o) => chain.open(o), approveCommittee: (id) => chain.approveCommittee(id),
    accept: (id, m) => { signed.push(m); return chain.accept(id, m); }, vote: (id, m, ...a) => { signed.push(m); return chain.vote(id, m, ...a); },
    submit: (id, h) => chain.submit(id, h), finalize: (id) => chain.finalize(id), ...over,
  });
  const fetchTx = async (_s, h) => (h === TX.hash ? TX : { fee_charged: '100' });
  const [host, theirs] = [[], []];
  const states = [];
  const connect = async (guest) => ({ wallet: walletFor(guest), reader: chain, fetchTx, sleep: async () => {} });
  const live = createLive({ pollMs: 2, pause: idle, connect, paint: (s) => { states.push(s); host.push({ phase: s.phase, ...liveView(s) }); } });
  const reviewer = { address: GUEST, accept: (id) => chain.accept(id, GUEST), vote: (id, ...a) => chain.vote(id, GUEST, ...a), ...review };
  const other = createReview({ pollMs: 2, sleep: idle, connect: async () => ({ reviewer, reader: chain, fetchTx }), paint: (s) => theirs.push({ phase: s.phase, ...reviewView(s, 'https://x.example/') }) });
  const again = () => createLive({ pollMs: 2, pause: idle, connect, paint: () => {} });
  return { chain, connect, again, live, other, reviewer, signed, states, host: () => host.at(-1), theirs: () => theirs.at(-1), seen: theirs };
}

test('the link carries the address and nothing else, and a cut link is refused', () => {
  assert.equal(guestOf(`#with=${GUEST}`), GUEST);
  assert.equal(guestOf(''), null);
  assert.equal(guestOf('#live'), null);
  for (const bad of ['#with=', `#with=${GUEST.slice(0, -1)}`, `#with=${GUEST}x`, '#with=<img src=x>', `#with=${GUEST.toLowerCase()}`]) assert.equal(guestOf(bad), '', bad);
  assert.match(guestHtml(''), /not complete/);
  assert.equal(guestHtml(null), '');
  assert.match(guestHtml(GUEST), new RegExp(GUEST));
});

test('two pages, one job: the other browser votes first, then one vote here pays the seller', async () => {
  const t = setUp();
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  assert.equal(t.theirs().link, `https://x.example/#with=${GUEST}`);
  await t.live.start(true, guestOf(new URL(t.theirs().link).hash));
  assert.equal(t.chain.cfg.committee[0], GUEST);
  assert.match(t.host().now, /reviewer 1/i);
  assert.ok(t.host().canSkip && !t.host().canVote);
  await when(() => t.theirs().phase === 'voting');
  assert.match(t.theirs().ask, /^The fingerprints match\./);
  assert.match(t.theirs().work, /did the work itself/);
  await when(() => /has joined from another browser/.test(t.host().now));
  await t.other.vote(true);
  await when(() => t.host().phase === 'voting');
  assert.match(t.host().now, /Reviewer 1 voted yes from another browser/);
  assert.match(t.host().ask, /Reviewer 2 of 3/);
  assert.match(t.host().txs, /Reviewer 1 votes yes, from another browser/);
  assert.deepEqual(liveScene(t.states.at(-1)).seats, ['yes', 'joined', 'joined']);
  await t.live.vote(true);
  assert.match(t.host().now, /the seller got 100 XLM/);
  assert.match(t.host().end, /Reviewer 1 voted yes from another browser\. This page never had that key/);
  await when(() => t.theirs().phase === 'done');
  assert.match(t.theirs().now, /the seller got 100 XLM\. The same link/);
  assert.deepEqual(t.chain.votes.map((v) => v.m), [GUEST, acct(23)]);
  assert.ok(!t.signed.includes(GUEST), 'the job page signed for the reviewer in the other browser');
});

test('a changed answer: the other browser finds it alone, and two no votes refund the buyer', async () => {
  const t = setUp();
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(false, GUEST);
  await when(() => t.theirs().phase === 'voting');
  assert.match(t.theirs().ask, /^The fingerprints differ/);
  assert.match(t.theirs().work, /class="bad"/);
  await t.other.vote(false);
  assert.equal(t.chain.votes[0].deliverable, '0x' + '00'.repeat(32));
  const [spec, { workHash }] = [await t.chain.getConfig('1'), await t.chain.getJob('1')];
  assert.equal(t.chain.votes[0].evidence, deliverableOf(explainTx(parseSpec(spec.spec), spec.specHash, TX)), 'the evidence is the work done here');
  assert.notEqual(t.chain.votes[0].evidence, workHash);
  await when(() => t.host().phase === 'voting');
  await t.live.vote(false);
  assert.match(t.host().now, /the buyer got 100 XLM back/);
  await when(() => t.theirs().phase === 'done');
});

test('when the two disagree, the third vote decides', async () => {
  const t = setUp();
  await t.live.start(true, GUEST);
  await guest(t.chain, '1', false);
  await when(() => t.host().phase === 'voting');
  await t.live.vote(true);
  assert.equal(t.host().phase, 'voting');
  assert.match(t.host().ask, /Reviewer 3 of 3/);
  await t.live.vote(true);
  assert.match(t.host().now, /the seller got/);
  assert.deepEqual(t.chain.finalized, ['1']);
});

test('a reviewer who never comes does not block the job', async () => {
  const t = setUp();
  await t.live.start(true, GUEST);
  assert.match(t.host().now, /Waiting for reviewer 1 to join/);
  await t.live.vote(true); // not offered yet, so this does nothing
  assert.equal(t.chain.votes.length, 0);
  t.live.skip();
  assert.match(t.host().ask, /Reviewer 2 of 3/);
  await t.live.vote(true);
  assert.match(t.host().ask, /Reviewer 3 of 3/);
  await t.live.vote(true);
  assert.match(t.host().now, /the seller got/);
  assert.doesNotMatch(t.host().end, /another browser/);
  t.live.skip();
  assert.equal(t.host().phase, 'done');
});

test('a late vote still counts, pays out by itself when it decides, and pays once', async () => {
  const t = setUp();
  await t.live.start(true, GUEST);
  t.live.skip();
  await t.live.vote(true);
  assert.equal(t.host().phase, 'voting');
  await guest(t.chain, '1', true);
  await when(() => t.host().phase === 'done');
  assert.match(t.host().now, /the seller got/);
  assert.deepEqual(t.chain.finalized, ['1']);
});

test('a late vote that lands while a vote here is on its way is counted once, by one payout', async () => {
  const t = setUp();
  await t.live.start(true, GUEST);
  t.live.skip();
  await t.chain.accept('1', GUEST);
  const real = t.chain.vote.bind(t.chain);
  t.chain.vote = async (...a) => { await real('1', GUEST, true, a[3], a[4]); await ms(30); return real(...a); };
  await t.live.vote(true);
  await when(() => t.host().phase === 'done');
  assert.deepEqual(t.chain.finalized, ['1']);
  assert.equal(t.host().txs.match(/Reviewer 1 votes/g).length, 1);
});

test('reads that fail while waiting are asked again on both pages', async () => {
  const t = setUp();
  for (const fn of ['getSeat', 'getApproved', 'getConfig', 'getJob']) {
    const real = t.chain[fn].bind(t.chain);
    let left = 2;
    t.chain[fn] = async (...a) => { if (left-- > 0) throw new Error('429'); return real(...a); };
  }
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'voting');
  await t.other.vote(true);
  await when(() => t.host().phase === 'voting');
});

test('a vote from an earlier job does not show up in the next one', async () => {
  const t = setUp();
  let answer;
  t.chain.getSeat = () => new Promise((r) => { answer = r; });
  await t.live.start(true, GUEST);
  t.live.skip();
  await t.live.vote(true);
  await t.live.vote(true);
  assert.equal(t.host().phase, 'done');
  await t.live.start(true);
  answer({ joined: null, voted: { txHash: 'b'.repeat(64), approve: true } });
  await ms(10);
  assert.equal(t.host().phase, 'voting');
  assert.match(t.host().ask, /Reviewer 1 of 3/);
  assert.doesNotMatch(t.host().txs, /another browser/);
});

test('the reviewer: a failed step can be tried again, a second press sends nothing twice', async () => {
  let fails = 2;
  const t = setUp();
  const { accept, vote } = t.reviewer;
  t.reviewer.accept = async (id) => { if (fails-- > 1) throw new Error('no route'); return accept(id); };
  t.reviewer.vote = async (...a) => { if (fails-- > -1) throw new Error('busy'); return vote(...a); };
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'stuck');
  assert.match(t.theirs().now, /Joining job 1 is not confirmed: no route/);
  t.other.retry();
  await when(() => t.theirs().phase === 'voting');
  await t.other.vote(true);
  assert.match(t.theirs().now, /Your vote is not confirmed: busy/);
  await Promise.all([t.other.retry(), t.other.retry(), t.other.vote(true)]);
  assert.deepEqual(t.chain.votes.map((v) => v.m), [GUEST]);
  assert.equal(t.theirs().phase, 'voted');
});

test('the reviewer: a job decided without them ends, and one they cannot check gets no vote', async () => {
  const t = setUp();
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'voting');
  t.live.skip();
  await t.live.vote(true);
  await t.live.vote(true);
  await when(() => t.theirs().phase === 'done');
  assert.match(t.theirs().now, /no confirmed vote from you/);
  assert.ok(t.theirs().link && !t.theirs().canStart);

  const u = setUp();
  const real = u.chain.getConfig.bind(u.chain);
  u.chain.getConfig = async (id) => ({ ...(await real(id)), ...(id === '1' ? { spec: new TextEncoder().encode('{"policy":"<b>other</b>"}') } : {}) });
  const job = { budget: '1', expiresAt: 9e9, specHash: '0x' + '22'.repeat(32), committee: [GUEST, acct(23), acct(24)], threshold: 2, voteWindow: 60 };
  u.other.start();
  await when(() => u.theirs()?.phase === 'ready');
  await u.chain.open(job);
  await u.chain.approveCommittee('1');
  await u.chain.submit('1', '0x' + '11'.repeat(32));
  await when(() => u.theirs().phase === 'refused');
  assert.match(u.theirs().now, /cannot check .*did not vote/);
  assert.ok(u.theirs().link && !u.theirs().canStart);
  await u.live.start(true, GUEST);
  await when(() => u.theirs().phase === 'voting');
  assert.match(u.theirs().now, /^Job 2 /);
  assert.equal(u.chain.jobs.get('1').votes.length, 0);
});

test('the same link works for a second job, and nothing of the first one is left in view', async () => {
  const t = setUp();
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'voting');
  await t.other.vote(true);
  await when(() => t.host().phase === 'voting');
  await t.live.vote(true);
  await when(() => t.theirs().phase === 'done');
  assert.match(t.theirs().link, new RegExp(GUEST));
  await t.live.start(false, GUEST);
  await when(() => t.theirs().phase === 'voting');
  assert.match(t.theirs().now, /^Job 2 /);
  assert.match(t.theirs().ask, /differ/);
  assert.equal(t.theirs().txs.match(/<li>/g).length, 1);
  await t.other.vote(false);
  await when(() => t.host().phase === 'voting');
  assert.match(t.host().now, /Reviewer 1 voted no/);
});

test('the reviewer joins only a job that names them', async () => {
  const t = setUp();
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(true); // somebody else's job
  await ms(20);
  assert.equal(t.theirs().phase, 'ready');
  assert.ok(!t.chain.cfg.accepted.includes(GUEST));
});

test('the reviewer: Stellar code that does not load can be tried again', async () => {
  const seen = [];
  let works = false;
  const r = createReview({ loadMs: 20, pollMs: 2, sleep: idle, connect: () => (works ? Promise.resolve({ reviewer: { address: GUEST }, reader: { ledger: async () => 1, getApproved: never } }) : never()), paint: (s) => seen.push(reviewView(s)) });
  await r.start();
  assert.match(seen.at(-1).now, /could not get ready/);
  assert.ok(seen.at(-1).canStart);
  works = true;
  r.start();
  await when(() => seen.at(-1).link);
});

test('the reviewer buttons: the link is shown and copied, then hidden, and each vote button casts its vote', async () => {
  for (const [press, approve] of [['review-yes', true], ['review-no', false]]) {
    const t = setUp();
    const made = {};
    const $ = (id) => (made[id] ??= { hidden: ['review-share', 'review-votes', 'review-retry'].includes(id), textContent: '', innerHTML: '', disabled: true, focus() {}, scrollIntoView() {}, select() {} });
    let copied;
    mountReview({ $, pollMs: 2, sleep: idle, page: 'https://x.example/', copy: async (v) => { copied = v; }, connect: async () => ({ reviewer: t.reviewer, reader: t.chain, fetchTx: async () => TX }) });
    assert.equal($('review-start').disabled, false);
    $('review-start').onclick();
    await when(() => !$('review-share').hidden);
    await $('review-copy').onclick();
    assert.equal(copied, `https://x.example/#with=${GUEST}`);
    assert.equal($('review-copy').textContent, 'Copied');
    await t.live.start(true, GUEST);
    await when(() => !$('review-votes').hidden);
    assert.ok($('review-share').hidden);
    await $(press).onclick();
    assert.equal(t.chain.votes[0].approve, approve);
    assert.match($('review-txs').innerHTML, /You vote/);
  }
});

test('the event reads ask for the right contract and topics, and decode the answer', async () => {
  const asked = [];
  const member = Keypair.random().publicKey();
  const nameOf = (topics) => scValToNative(xdr.ScVal.fromXDR(topics[0], 'base64'));
  const server = { getEvents: async (q) => {
    asked.push(q);
    const name = nameOf(q.filters[0].topics.at(-1));
    const topic = [xdr.ScVal.scvSymbol(name), nativeToScVal(9n, { type: 'u64' })];
    return { cursor: 'next', events: name === 'voted' ? [{ txHash: 'v', topic, value: nativeToScVal({ approve: false }) }] : [{ txHash: 'c', topic, value: nativeToScVal({}) }] };
  } };
  const reader = createReader({ server, kernel: ctr(2), evaluator: ctr(3) });
  assert.deepEqual(await reader.getApproved(70), { cursor: 'next', jobIds: ['9'] });
  await reader.getApproved('next');
  assert.deepEqual(asked.map((q) => [q.startLedger, q.cursor]), [[70, undefined], [undefined, 'next']]);
  assert.equal(asked[0].filters[0].topics[0][1], '*');
  assert.deepEqual(asked[0].filters[0].contractIds, [ctr(3)]);
  assert.deepEqual(await reader.getSeat('9', member, 70), { cursor: 'next', joined: null, voted: { txHash: 'v', approve: false } });
  assert.equal(asked.at(-1).startLedger, 70);
  assert.deepEqual(asked.at(-1).filters[0].topics.map(nameOf), ['accepted', 'voted']);
  await reader.getSeat('9', member, 'next');
  assert.equal(asked.at(-1).cursor, 'next');
  const [, id, who] = asked.at(-1).filters[0].topics[0].map((t) => scValToNative(xdr.ScVal.fromXDR(t, 'base64')));
  assert.deepEqual([id, who], [9n, member]);
  assert.ok(StrKey.isValidEd25519PublicKey(who));
});

test('a split vote without the reviewer waits for them, and their vote ends the job', async () => {
  const t = setUp();
  await t.live.start(true, GUEST);
  t.live.skip();
  await t.live.vote(true);
  await t.live.vote(false);
  assert.match(t.host().now, /two votes on job 1 differ, so reviewer 1 decides/);
  assert.ok(!t.host().canVote && !t.host().canSkip && !t.host().canRetry && t.host().canStart);
  t.live.skip(); // no longer offered, so this does nothing
  await t.live.vote(true);
  assert.equal(t.host().phase, 'waiting');
  await guest(t.chain, '1', false);
  await when(() => t.host().phase === 'done');
  assert.match(t.host().now, /the buyer got 100 XLM back/);
  assert.deepEqual(t.chain.finalized, ['1']);
});

test('a split vote can be left for a new job, and a vote on the old one changes nothing there', async () => {
  const t = setUp();
  await t.live.start(true, GUEST);
  t.live.skip();
  await t.live.vote(true);
  await t.live.vote(false);
  await t.live.start(true);
  assert.equal(t.host().phase, 'voting');
  await guest(t.chain, '1', true);
  await ms(20);
  assert.match(t.host().now, /^Job 2 .*It is your turn/);
  assert.deepEqual(t.chain.finalized, []);
});

test('a stuck vote on a job the reviewer has decided since then goes straight to the payout', async () => {
  const t = setUp();
  await t.live.start(true, GUEST);
  t.live.skip();
  await t.live.vote(true);
  const real = t.chain.vote.bind(t.chain);
  t.chain.vote = async (id, m, ...a) => { if (m !== GUEST) throw new Error('no route'); return real(id, m, ...a); };
  await t.live.vote(false);
  assert.equal(t.host().phase, 'stuck');
  await guest(t.chain, '1', true);
  await when(() => /Reviewer 1 votes yes/.test(t.host().txs));
  await t.live.retry();
  assert.match(t.host().now, /the seller got/);
  assert.equal(t.chain.votes.length, 2);
});

test('a vote that comes many ledgers later is still found', async () => {
  const t = setUp();
  await t.live.start(true, GUEST);
  t.chain.seq += 95; // more than one event answer looks through
  await guest(t.chain, '1', true);
  await when(() => t.host().phase === 'voting');
  assert.match(t.host().now, /Reviewer 1 voted yes/);
});

test('the reviewer: a job that ended before they could join is let go, and the next one is taken', async () => {
  const t = setUp();
  const real = t.chain.getApproved.bind(t.chain);
  let asleep = false;
  const sent = [];
  const { accept } = t.reviewer;
  t.reviewer.accept = async (id) => { sent.push(id); return accept(id); };
  t.chain.getApproved = async (from) => { if (asleep) throw new Error('paused'); return real(from); };
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  asleep = true;
  await t.live.start(true, GUEST);
  t.live.skip();
  await t.live.vote(true);
  await t.live.vote(true);
  asleep = false;
  await when(() => t.theirs().phase === 'done');
  assert.match(t.theirs().now, /Job 1: the seller got 100 XLM\. This tab has no confirmed vote from you on it/);
  assert.deepEqual(sent, [], 'nothing is sent to a job that is over');
  await t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'voting');
  assert.match(t.theirs().now, /^Job 2 /);
});

test('the reviewer: a job that ends while they join is let go', async () => {
  const t = setUp();
  t.reviewer.accept = async (id) => { t.chain.jobs.get(id).job.state = 'Completed'; throw new Error('Settled'); };
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'done');
});

test('the reviewer: a job that was left does not keep them from the next one', async () => {
  // They wait for its end after voting, for the seller's answer, or on a step that keeps failing.
  for (const at of ['voted', 'joined', 'join', 'vote']) {
    const t = setUp();
    const { accept, vote } = t.reviewer;
    if (at === 'join') t.reviewer.accept = async (id) => { if (id === '1') throw new Error('VoteClosed'); return accept(id); };
    if (at === 'vote') t.reviewer.vote = async (id, ...a) => { if (id === '1') throw new Error('VoteClosed'); return vote(id, ...a); };
    if (at === 'joined') {
      const real = t.chain.submit.bind(t.chain);
      t.chain.submit = async (id, h) => { if (id === '1') throw new Error('no route'); return real(id, h); };
    }
    t.other.start();
    await when(() => t.theirs()?.phase === 'ready');
    await t.live.start(true, GUEST);
    if (at === 'joined') await when(() => t.host().phase === 'stuck' && t.theirs().phase === 'joined');
    if (at === 'voted' || at === 'vote') { await when(() => t.theirs().phase === 'voting'); await t.other.vote(true); }
    if (at === 'vote') await t.other.retry(); // one more try is theirs, also when another job is waiting
    if (at === 'join') await when(() => t.theirs().phase === 'stuck');
    await t.again().start(true, GUEST);
    await when(() => /^Job 2 /.test(t.theirs().now) && t.theirs().phase === 'voting');
    await t.other.vote(true);
    assert.equal(t.chain.jobs.get('2').votes[0].m, GUEST, at);
  }
});

test('the reviewer: a vote that is asked for comes before the next job, and the page says one is waiting', async () => {
  const t = setUp();
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'voting');
  await t.again().start(true, GUEST);
  await when(() => /Another job is waiting/.test(t.theirs().now));
  assert.match(t.theirs().now, /^Job 1 /);
  await t.other.vote(true);
  await when(() => /^Job 2 .*Your vote is next\.$/.test(t.theirs().now));
});

test('the reviewer: a job that ends while their vote is on its way waits for the answer', async () => {
  const t = setUp();
  let land;
  const { vote } = t.reviewer;
  t.reviewer.vote = async (...a) => { const r = await vote(...a); await new Promise((go) => { land = go; }); return r; };
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'voting');
  t.other.vote(true);
  await when(() => t.host().phase === 'voting');
  await t.live.vote(true);
  await ms(20);
  assert.equal(t.theirs().phase, 'sending');
  land();
  await when(() => t.theirs().phase === 'done');
  assert.doesNotMatch(t.theirs().now, /no confirmed vote/);
});

test('a reviewer link opened in a tab that already shows the page is taken, and a job alone gives it up', async () => {
  const made = {};
  const $ = (id) => (made[id] ??= { hidden: id !== 'live-start', textContent: '', innerHTML: '', className: '', focus() {}, scrollIntoView() {}, insertAdjacentHTML() {}, getBoundingClientRect: () => ({ top: 1 }) });
  const where = { hash: '' };
  const asked = [];
  let changed;
  mountLive({ $, where, on: (name, f) => { assert.equal(name, 'hashchange'); changed = f; }, connect: async (guest) => { asked.push(guest); throw new Error('stop here'); } });
  await $('live-honest').onclick();
  where.hash = `#with=${GUEST}`;
  changed();
  assert.match($('live-guest').innerHTML, new RegExp(GUEST));
  await $('live-honest').onclick();
  where.hash = '#live';
  changed();
  await $('live-wrong').onclick();
  assert.deepEqual(asked, [null, GUEST, null]);
});

test('the reviewer: a job that comes while they wait for a seller does not cost them the first one', async () => {
  const t = setUp();
  const joins = [];
  const { accept } = t.reviewer;
  t.reviewer.accept = async (id) => { joins.push(id); return accept(id); };
  const real = t.chain.submit.bind(t.chain);
  let answer;
  t.chain.submit = async (...a) => { await new Promise((r) => { answer = r; }); return real(...a); };
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'joined' && answer);
  await t.chain.open({ budget: '1', expiresAt: 9e9, specHash: '0x' + '22'.repeat(32), committee: [GUEST, acct(23), acct(24)], threshold: 2, voteWindow: 60 });
  await t.chain.approveCommittee('2'); // somebody else's job, and its seller never answers
  await when(() => /^You joined job 2/.test(t.theirs().now));
  answer();
  await when(() => t.theirs().phase === 'voting');
  assert.match(t.theirs().now, /^Job 1 /);
  await new Promise((r) => { setTimeout(r, 50); }); // time for a few more looks
  assert.doesNotMatch(t.theirs().now, /Another job is waiting/, 'a job is put back once');
  await t.other.vote(true);
  await when(() => t.host().phase === 'voting');
  assert.deepEqual(joins, ['1', '2']);
});

test('the reviewer: a vote that failed once can be tried again while another job waits', async () => {
  const t = setUp();
  const { vote } = t.reviewer;
  let fails = 1;
  t.reviewer.vote = async (...a) => { if (fails-- > 0) throw new Error('no route'); return vote(...a); };
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'voting');
  await t.other.vote(true);
  await t.again().start(true, GUEST);
  await when(() => /no route.* Another job is waiting/.test(t.theirs().now));
  await t.other.retry();
  assert.equal(t.chain.jobs.get('1').votes[0].m, GUEST);
  await when(() => /^Job 2 .*Your vote is next/.test(t.theirs().now));
});

test('the reviewer: a job that ends while they could not join is let go without a press', async () => {
  const t = setUp();
  t.reviewer.accept = async () => { throw new Error('no route'); };
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'stuck');
  t.live.skip();
  await t.live.vote(true);
  await t.live.vote(true);
  await when(() => t.theirs().phase === 'done');
});

test('the reviewer: a failed join does not cost them the job when another one waits', async () => {
  for (const landed of [false, true]) {
    const t = setUp();
    const { accept } = t.reviewer;
    let fails = 1;
    t.reviewer.accept = async (id) => {
      if (fails-- <= 0) return accept(id);
      if (landed) await accept(id); // it worked, and only the answer was lost
      throw new Error('no route');
    };
    const real = t.chain.submit.bind(t.chain);
    let answer;
    t.chain.submit = async (...a) => { await new Promise((r) => { answer = r; }); return real(...a); };
    t.other.start();
    await when(() => t.theirs()?.phase === 'ready');
    t.live.start(true, GUEST);
    await when(() => t.theirs().phase === 'stuck' && answer);
    await t.chain.open({ budget: '1', expiresAt: 9e9, specHash: '0x' + '22'.repeat(32), committee: [GUEST, acct(23), acct(24)], threshold: 2, voteWindow: 60 });
    await t.chain.approveCommittee('2');
    await when(() => /^You joined job 2/.test(t.theirs().now));
    answer();
    await when(() => t.theirs().phase === 'voting');
    assert.match(t.theirs().now, /^Job 1 /);
    await t.other.vote(true);
    assert.equal(t.chain.jobs.get('1').votes[0].m, GUEST, `landed ${landed}`);
  }
});

test('the reviewer: a job whose steps keep failing is tried again once, and then let go', async () => {
  const t = setUp();
  const { accept } = t.reviewer;
  const tries = [];
  t.reviewer.accept = async (id) => { tries.push(id); if (id === '1') throw new Error('no route'); return accept(id); };
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'stuck');
  await t.chain.open({ budget: '1', expiresAt: 9e9, specHash: '0x' + '22'.repeat(32), committee: [GUEST, acct(23), acct(24)], threshold: 2, voteWindow: 60 });
  await t.chain.approveCommittee('2');
  await when(() => tries.filter((id) => id === '1').length === 2);
  await t.chain.open({ budget: '1', expiresAt: 9e9, specHash: '0x' + '33'.repeat(32), committee: [GUEST, acct(23), acct(24)], threshold: 2, voteWindow: 60 });
  await t.chain.approveCommittee('3');
  await when(() => /^You joined job 3/.test(t.theirs().now));
  await new Promise((r) => { setTimeout(r, 50); }); // time for a few more looks
  assert.match(t.theirs().now, /^You joined job 3/);
  assert.deepEqual(tries, ['1', '2', '1', '3']);
});

test('the reviewer: a vote that failed twice is asked for again after the job that waited', async () => {
  const t = setUp();
  const { vote } = t.reviewer;
  let fails = 2;
  t.reviewer.vote = async (...a) => { if (fails-- > 0) throw new Error('no route'); return vote(...a); };
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.live.start(true, GUEST);
  await when(() => t.theirs().phase === 'voting');
  await t.other.vote(true);
  await t.chain.open({ budget: '1', expiresAt: 9e9, specHash: '0x' + '22'.repeat(32), committee: [GUEST, acct(23), acct(24)], threshold: 2, voteWindow: 60 });
  await t.chain.approveCommittee('2');
  await when(() => /Another job is waiting/.test(t.theirs().now));
  await t.other.retry();
  await when(() => t.chain.jobs.get('2').cfg.accepted.includes(GUEST) && /^Job 1 .*Your vote is next/.test(t.theirs().now));
  await t.other.vote(true);
  assert.equal(t.chain.jobs.get('1').votes[0].m, GUEST);
});

test('the reviewer: a second try pressed while the page is about to move on never reaches the next job', async () => {
  const t = setUp();
  const { vote } = t.reviewer;
  const { getApproved } = t.chain;
  const calls = [];
  const shown = new Set(); // the jobs on the screen while the second try is on its way
  let [view, stage, late] = [null, 'one', null];
  t.chain.getApproved = async (from) => { const got = await getApproved.call(t.chain, from); if (got.jobIds.includes('2')) stage = 'two'; return got; };
  t.reviewer.vote = async (id, ...a) => {
    calls.push([id, a[0]]);
    if (calls.length === 3) return new Promise((_, no) => { late = () => no(new Error('no route')); });
    if (calls.length < 3) throw new Error('no route');
    return vote(id, ...a);
  };
  const other = createReview({
    pollMs: 2, connect: async () => ({ reviewer: t.reviewer, reader: t.chain, fetchTx: async () => TX }),
    sleep: async (n) => { if (stage === 'two') { stage = 'pressed'; other.retry(); } await idle(n); },
    paint: (s) => { view = s; if (stage === 'pressed') shown.add(s.jobId); if (stage === 'late' && s.phase === 'stuck') { stage = 'end'; other.retry(); } },
  });
  other.start();
  await when(() => view?.phase === 'ready');
  await t.live.start(true, GUEST);
  await when(() => view.phase === 'voting');
  await other.vote(false);
  await other.retry();
  await t.chain.open({ budget: '1', expiresAt: 9e9, specHash: '0x' + '22'.repeat(32), committee: [GUEST, acct(23), acct(24)], threshold: 2, voteWindow: 60 });
  await t.chain.approveCommittee('2');
  await when(() => late);
  await ms(20); // room for a page that moves on too early
  assert.deepEqual([...shown], ['1']);
  stage = 'late';
  late();
  await when(() => calls.length === 4);
  assert.deepEqual(calls, [['1', false], ['1', false], ['1', false], ['1', false]]);
});

test('the reviewer: a job without money in it is not called refunded', async () => {
  const t = setUp();
  const { getJob } = t.chain;
  t.chain.getJob = async (id) => ({ ...(await getJob.call(t.chain, id)), state: 'Open' });
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  await t.chain.open({ budget: '1', expiresAt: 9e9, specHash: '0x' + '22'.repeat(32), committee: [GUEST, acct(23), acct(24)], threshold: 2, voteWindow: 60 });
  await t.chain.approveCommittee('1');
  await when(() => t.theirs().phase === 'joined');
  await ms(20);
  assert.ok(!t.seen.some((v) => /got/.test(v.now)));
});

test('a step of the other reviewer that is read twice is listed once', async () => {
  const job = { jobId: '1', from: 1, votes: [], txs: [] };
  const reader = { getSeat: async () => ({ cursor: 2, joined: { txHash: 'j' }, voted: null }) };
  for (let i = 0; i < 2; i++) assert.equal(await readGuest({ wallet: { committee: [GUEST], guest: GUEST }, reader, job }), false);
  assert.equal(job.txs.length, 1);
});

test('the reviewer: two open jobs whose terms cannot be read are asked about at the normal pace', async () => {
  const waits = [];
  let reads = 0;
  const job = { state: 'Submitted', budget: '1', workHash: '0x' + '11'.repeat(32) };
  const reader = {
    ledger: async () => 1,
    getApproved: async (from) => ({ cursor: from + 1, jobIds: from === 1 ? ['1', '2'] : [] }),
    getJob: async () => job,
    // Joining works, and every later read of the terms, which the vote needs, fails.
    getConfig: async () => { reads += 1; if (reads > 300) return never(); if (reads <= 2 || joining) return { committee: [GUEST], accepted: [GUEST] }; throw new Error('busy'); },
  };
  let joining = false;
  const other = createReview({
    pollMs: 7, connect: async () => ({ reviewer: { address: GUEST }, reader, fetchTx: async () => null }),
    paint: (s) => { joining = s.phase === 'joining'; },
    sleep: async (n) => { waits.push([n, reads]); await idle(1); },
  });
  other.start();
  await when(() => waits.length > 30 || reads > 200);
  assert.ok(reads < 200, `${reads} reads of the terms and ${waits.length} pauses`);
  const most = Math.max(...waits.slice(1).map(([, n], i) => n - waits[i][1]));
  assert.ok(most <= 3, `${most} reads of the terms without a pause`);
});

test('the reviewer: a job whose terms never load does not hold up the jobs after it', async () => {
  const t = setUp();
  const { getConfig } = t.chain;
  t.chain.getConfig = async (id) => { if (id === '1') throw new Error('busy'); return getConfig.call(t.chain, id); };
  t.other.start();
  await when(() => t.theirs()?.phase === 'ready');
  for (const [id, hash] of [['1', '22'], ['2', '33']]) {
    await t.chain.open({ budget: '1', expiresAt: 9e9, specHash: '0x' + hash.repeat(32), committee: [GUEST, acct(23), acct(24)], threshold: 2, voteWindow: 60 });
    await t.chain.approveCommittee(id);
  }
  await when(() => /^You joined job 2/.test(t.theirs().now));
  t.chain.getConfig = getConfig;
  await when(() => /^You joined job 1/.test(t.theirs().now)); // and it is still taken once it can be read
});

test('keyboard focus stays on the page when the button under it goes away', async () => {
  const before = globalThis.document;
  try {
    const page = (hidden) => {
      const made = {};
      return (id) => (made[id] ??= { id, hidden: hidden.includes(id), textContent: '', innerHTML: '', className: '', focus() { globalThis.document.activeElement = made[id]; }, scrollIntoView() {}, insertAdjacentHTML() {}, getBoundingClientRect: () => ({ top: 1 }) });
    };
    globalThis.document = {};
    const t = setUp();
    t.chain.getSeat = never; // this page asks once and does not keep the test run open
    let $ = page(['live-votes', 'live-retry', 'live-leave', 'live-wait']);
    mountLive({ $, connect: t.connect, where: { hash: `#with=${GUEST}` }, on: () => {} });
    await $('live-honest').onclick();
    assert.equal($('live-wait').hidden, false);
    $('live-skip').focus();
    $('live-skip').onclick();
    assert.equal(globalThis.document.activeElement.id, 'live-now');

    const u = setUp();
    u.reviewer.accept = async () => { throw new Error('no route'); };
    $ = page(['review-share', 'review-votes', 'review-retry']);
    mountReview({ $, pollMs: 2, sleep: idle, page: '', connect: async () => ({ reviewer: u.reviewer, reader: u.chain, fetchTx: async () => TX }) });
    $('review-start').onclick();
    await when(() => !$('review-share').hidden);
    await u.live.start(true, GUEST);
    await when(() => !$('review-retry').hidden);
    $('review-again').focus();
    await u.live.skip();
    await u.live.vote(true);
    await u.live.vote(true);
    await when(() => $('review-retry').hidden);
    assert.equal(globalThis.document.activeElement.id, 'review-now');
  } finally {
    if (before === undefined) delete globalThis.document; else globalThis.document = before;
  }
});
