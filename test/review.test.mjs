import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, StrKey, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { createLive, guestHtml, guestOf, liveScene, liveView } from '../web/live.mjs';
import { createReview, mountReview, reviewView } from '../web/review.mjs';
import { createReader } from '../src/rpc.mjs';
import { FakeChain, acct, ctr, fixtureTxs } from './helpers.mjs';

const TX = fixtureTxs.find((t) => t.fee_charged !== '1');
const GUEST = acct(30);
const ms = (n) => new Promise((r) => setTimeout(r, n));
const idle = (n) => new Promise((r) => setTimeout(r, n).unref()); // a page still polling does not keep the test run open
const never = () => new Promise(() => {});
async function when(what, tries = 400) {
  for (let i = 0; i < tries; i++) { if (what()) return; await ms(2); }
  throw new Error(`never happened: ${what}`);
}

/** Two pages on one chain. They share nothing else: the job page gets only the address from the link. */
function setUp({ over = {}, review = {} } = {}) {
  const chain = new FakeChain();
  let n = 0;
  const tx = (p) => Promise.resolve(p).then(() => ({ txHash: String(++n).padStart(64, '0') }));
  const signed = [];
  const walletFor = (guest) => ({
    buyer: acct(20), seller: acct(21), committee: guest ? [guest, acct(23), acct(24)] : [acct(22), acct(23), acct(24)], guest,
    fund: async () => ({ txHash: TX.hash }), open: (o) => chain.open(o), approveCommittee: (id) => tx(chain.approveCommittee(id)),
    accept: (id, m) => { signed.push(m); return tx(chain.accept(id, m)); }, vote: (id, m, ...a) => { signed.push(m); return tx(chain.vote(id, m, ...a)); },
    submit: (id, h) => chain.submit(id, h), finalize: (id) => tx(chain.finalize(id)), ...over,
  });
  const fetchTx = async (_s, h) => (h === TX.hash ? TX : { fee_charged: '100' });
  const [host, theirs] = [[], []];
  const states = [];
  const live = createLive({ pollMs: 2, pause: idle, connect: async (guest) => ({ wallet: walletFor(guest), reader: chain, fetchTx, sleep: async () => {} }), paint: (s) => { states.push(s); host.push({ phase: s.phase, ...liveView(s) }); } });
  const reviewer = { address: GUEST, accept: (id) => tx(chain.accept(id, GUEST)), vote: (id, ...a) => tx(chain.vote(id, GUEST, ...a)), ...review };
  const other = createReview({ pollMs: 2, sleep: idle, connect: async () => ({ reviewer, reader: chain, fetchTx }), paint: (s) => theirs.push({ phase: s.phase, ...reviewView(s, 'https://x.example/') }) });
  return { chain, live, other, reviewer, signed, states, host: () => host.at(-1), theirs: () => theirs.at(-1), seen: theirs };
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
  await when(() => t.host().phase === 'voting');
  await t.live.vote(false);
  assert.match(t.host().now, /the buyer got 100 XLM back/);
  await when(() => t.theirs().phase === 'done');
});

test('when the two disagree, the third vote decides', async () => {
  const t = setUp();
  await t.live.start(true, GUEST);
  t.chain.cfg.accepted.push(GUEST);
  await t.chain.vote('1', GUEST, false);
  await when(() => t.host().phase === 'voting');
  await t.live.vote(true);
  assert.equal(t.host().phase, 'voting');
  assert.match(t.host().ask, /Reviewer 3 of 3/);
  await t.live.vote(true);
  assert.match(t.host().now, /the seller got/);
  assert.equal(t.chain.log.filter((l) => l === 'finalize').length, 1);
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
  await t.chain.vote('1', GUEST, true);
  await when(() => t.host().phase === 'done');
  assert.match(t.host().now, /the seller got/);
  assert.equal(t.chain.log.filter((l) => l === 'finalize').length, 1);
});

test('a late vote that lands while a vote here is on its way is counted once, by one payout', async () => {
  const t = setUp();
  await t.live.start(true, GUEST);
  t.live.skip();
  const real = t.chain.vote.bind(t.chain);
  t.chain.vote = async (...a) => { await real('1', GUEST, true); await ms(30); return real(...a); };
  await t.live.vote(true);
  await when(() => t.host().phase === 'done');
  assert.equal(t.chain.log.filter((l) => l === 'finalize').length, 1);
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
  assert.match(t.theirs().now, /decided without your vote/);
  assert.ok(t.theirs().link && !t.theirs().canStart);

  const u = setUp();
  const real = u.chain.getConfig.bind(u.chain);
  u.chain.getConfig = async () => ({ ...(await real()), spec: new TextEncoder().encode('{"policy":"<b>other</b>"}') });
  u.other.start();
  await when(() => u.theirs()?.phase === 'ready');
  Object.assign(u.chain.cfg, { committee: [GUEST, acct(23), acct(24)], accepted: [] });
  Object.assign(u.chain.job, { state: 'Submitted', workHash: '0x' + '11'.repeat(32) });
  u.chain.log.push('approveCommittee');
  await when(() => u.theirs().phase === 'failed');
  assert.match(u.theirs().now, /cannot check .*did not vote/);
  assert.equal(u.chain.votes.length, 0);
});

test('the same link works for a second job, and nothing of the first one is left in view', async () => {
  const t = setUp();
  const approved = [];
  t.chain.getApproved = async () => ({ cursor: 'c', jobIds: approved.splice(0) });
  const real = t.chain.open.bind(t.chain);
  let id = 6;
  t.chain.open = async (o) => ({ ...(await real(o)), jobId: String(++id) });
  const approve = t.chain.approveCommittee.bind(t.chain);
  t.chain.approveCommittee = async (n) => { await approve(n); approved.push(n); };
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
  assert.match(t.theirs().now, /^Job 8 /);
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
  const server = { getEvents: async (q) => {
    asked.push(q);
    const name = scValToNative(xdr.ScVal.fromXDR(q.filters[0].topics[0][0], 'base64'));
    const topic = [xdr.ScVal.scvSymbol(name), nativeToScVal(9n, { type: 'u64' })];
    return { cursor: 'next', events: name === 'voted' ? [{ txHash: 'v', topic, value: nativeToScVal({ approve: false }) }] : name === 'accepted' ? [] : [{ txHash: 'c', topic, value: nativeToScVal({}) }] };
  } };
  const reader = createReader({ server, kernel: ctr(2), evaluator: ctr(3) });
  assert.deepEqual(await reader.getApproved(70), { cursor: 'next', jobIds: ['9'] });
  await reader.getApproved('next');
  assert.deepEqual(asked.map((q) => [q.startLedger, q.cursor]), [[70, undefined], [undefined, 'next']]);
  assert.equal(asked[0].filters[0].topics[0][1], '*');
  assert.deepEqual(asked[0].filters[0].contractIds, [ctr(3)]);
  assert.deepEqual(await reader.getSeat('9', member, 70), { joined: null, voted: { txHash: 'v', approve: false } });
  const [, id, who] = asked.at(-1).filters[0].topics[0].map((t) => scValToNative(xdr.ScVal.fromXDR(t, 'base64')));
  assert.deepEqual([id, who], [9n, member]);
  assert.ok(StrKey.isValidEd25519PublicKey(who));
});
