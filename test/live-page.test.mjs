import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLive, liveView } from '../web/live.mjs';
import { FakeChain, fixtureTxs, acct } from './helpers.mjs';

const TX = fixtureTxs.find((t) => t.fee_charged !== '1');

function setUp({ over = {}, connect } = {}) {
  const chain = new FakeChain();
  let n = 0;
  const tx = (p) => Promise.resolve(p).then(() => ({ txHash: String(++n).padStart(64, '0') }));
  const wallet = {
    buyer: acct(20), seller: acct(21), committee: [acct(22), acct(23), acct(24)],
    fund: async () => ({ txHash: TX.hash }), open: (o) => chain.open(o), approveCommittee: (id) => tx(chain.approveCommittee(id)),
    accept: (id, m) => tx(chain.accept(id, m)), vote: (...a) => tx(chain.vote(...a)), submit: (id, h) => chain.submit(id, h), finalize: (id) => tx(chain.finalize(id)), ...over,
  };
  const seen = [];
  const tools = { wallet, reader: chain, fetchTx: async (_s, h) => (h === TX.hash ? TX : { fee_charged: '100' }), sleep: async () => {} };
  const live = createLive({ connect: connect ?? (async () => tools), paint: (s) => seen.push({ phase: s.phase, ...liveView(s) }) });
  return { chain, live, seen, last: () => seen.at(-1) };
}

test('an honest job on the page: matching table, two yes votes, the seller is paid', async () => {
  const { live, seen, last } = setUp();
  await live.start(true);
  assert.match(last().now, /Job 1 is live and 100 XLM is in escrow/);
  assert.match(last().ask, /Reviewer 1 of 3/);
  assert.match(last().work, /The fingerprints match\./);
  assert.doesNotMatch(last().work, /different/);
  assert.ok(last().canVote && !last().canStart);
  await live.vote(true);
  assert.match(last().ask, /Reviewer 2 of 3/);
  await live.vote(true);
  assert.match(last().now, /the seller got 100 XLM/);
  assert.match(last().end, /network fees, paid in test money/);
  assert.ok(last().canStart && !last().canVote);
  assert.equal(last().txs.match(/<li>/g).length, 10);
  assert.deepEqual([...new Set(seen.map((v) => v.phase))], ['opening', 'voting', 'sending', 'settling', 'done']);
});

test('a changed answer on the page: the fee and the fingerprint differ, two no votes refund the buyer', async () => {
  const { live, last } = setUp();
  await live.start(false);
  assert.equal(last().work.match(/class="bad"/g).length, 2);
  assert.match(last().work, /The fingerprints differ/);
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
  assert.match(faucet.last().now, /This job stopped: faucet <b>busy<\/b>/); // page.mjs sets this one with textContent
  assert.ok(faucet.last().canStart && !faucet.last().canVote);
  const sdk = setUp({ connect: async () => { throw new Error('no sdk'); } });
  await sdk.live.start(true);
  assert.equal(sdk.last().phase, 'failed');
  const vote = setUp({ over: { vote: async () => { throw new Error('late'); } } });
  await vote.live.start(true);
  await vote.live.vote(true);
  assert.equal(vote.last().phase, 'failed');
  await vote.live.start(true);
  assert.equal(vote.last().phase, 'voting');
});
