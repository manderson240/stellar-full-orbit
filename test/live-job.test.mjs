import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, castVote, settle, PRICE } from '../src/live-job.mjs';
import { askYesNo, runTry, parseArgs } from '../src/try.mjs';
import { deliverableOf } from '../src/deliverable.mjs';
import { keccak256, toHex } from '../src/keccak.mjs';
import { FakeChain, fixtureTxs, acct } from './helpers.mjs';

const TX = fixtureTxs.find((t) => t.fee_charged !== '1');

/** FakeChain plays the contracts, `fund` hands out a real recorded transaction as the one to summarise. */
function setUp() {
  const chain = new FakeChain();
  const wallet = {
    buyer: acct(20), seller: acct(21), committee: [acct(22), acct(23), acct(24)],
    fund: async () => ({ txHash: TX.hash }),
    open: (o) => { wallet.opened = o; return chain.open(o); },
    approveCommittee: async (id) => { await chain.approveCommittee(id); return { txHash: 'approve-tx' }; },
    accept: async (id, m) => { await chain.accept(id, m); return { txHash: `accept-${m}` }; },
    vote: async (id, m, approve, d, e) => { await chain.vote(id, m, approve, d); wallet.evidence = e; return { txHash: `vote-${m}` }; },
    submit: (id, h) => chain.submit(id, h),
    finalize: (id) => chain.finalize(id),
  };
  const fetchTx = async (_s, hash) => (hash === TX.hash ? TX : { fee_charged: '100' });
  return { chain, o: { wallet, reader: chain, fetchTx, sleep: async () => {} } };
}
async function play(honest, votes) {
  const { chain, o } = setUp();
  const said = [];
  const say = (s) => said.push(s.label);
  const job = await openJob({ ...o, honest, say });
  let state = 'pending';
  for (const approve of votes) { assert.equal(state, 'pending'); state = await castVote({ ...o, job, approve, say }); }
  return { chain, o, job, state, said, end: state === 'pending' ? null : await settle({ ...o, job, say }) };
}

test('an honest answer: the redone work matches, two yes votes pay the seller', async () => {
  const { chain, o, job, said, end } = await play(true, [true, true]);
  assert.equal(job.workHash, job.redone);
  assert.deepEqual(job.answer, job.again);
  assert.equal(o.wallet.opened.budget, PRICE);
  assert.equal(o.wallet.opened.specHash, toHex(keccak256(o.wallet.opened.spec)));
  assert.equal(JSON.parse(new TextDecoder().decode(o.wallet.opened.spec)).tx_hash, TX.hash);
  assert.deepEqual([end.state, end.paid], ['Completed', true]);
  assert.equal(end.fees, String((job.txs.length - 1) * 100));
  assert.deepEqual(said, job.txs.map((t) => t.label));
  assert.deepEqual(chain.votes.map((v) => v.deliverable), [job.workHash, job.workHash]);
  assert.deepEqual(chain.votes.map((v) => v.m), o.wallet.committee.slice(0, 2));
  assert.deepEqual(chain.log.slice(0, 6), ['open', 'approveCommittee', ...o.wallet.committee.map((m) => `accept ${m}`), 'submit']);
});

test('a changed answer: the fingerprints differ, two no votes refund the buyer', async () => {
  const { chain, o, job, end } = await play(false, [false, false]);
  assert.notEqual(job.workHash, job.redone);
  assert.equal(job.answer.fee_charged, '1');
  assert.notEqual(job.again.fee_charged, '1');
  assert.equal(job.workHash, deliverableOf(job.answer));
  assert.deepEqual([end.state, end.paid], ['Rejected', false]);
  assert.ok(chain.votes.every((v) => v.deliverable === '0x' + '00'.repeat(32)));
  assert.equal(o.wallet.evidence, job.redone);
});

test('a split needs the third vote, and the person can pay for a wrong answer', async () => {
  assert.equal((await play(true, [true, false])).state, 'pending');
  assert.equal((await play(true, [true, false, false])).end.paid, false);
  assert.equal((await play(false, [true, false, true])).end.paid, true);
});

test('the reviewers read the request from the chain, not from this program', async () => {
  const { chain, o } = setUp();
  const other = fixtureTxs.find((t) => t.hash !== TX.hash);
  const real = chain.getConfig.bind(chain);
  chain.getConfig = async () => { const c = await real(); return { ...c, spec: new TextEncoder().encode(new TextDecoder().decode(c.spec).replace(TX.hash, other.hash)) }; };
  const job = await openJob({ ...o, fetchTx: async (_s, h) => fixtureTxs.find((t) => t.hash === h), honest: true });
  assert.equal(job.again.tx_hash, other.hash);
  assert.notEqual(job.workHash, job.redone);
});

test('a slow Horizon is asked again, a dead one stops the job, and missing fees do not', async () => {
  const { o } = setUp();
  let asked = 0;
  await openJob({ ...o, fetchTx: async () => (++asked < 4 ? null : TX), honest: true });
  assert.ok(asked >= 4);
  await assert.rejects(openJob({ ...setUp().o, fetchTx: async () => null, honest: true }), /transaction to summarise could not be read/);
  const { o: p } = setUp();
  const job = await openJob({ ...p, honest: true });
  for (const approve of [true, true]) await castVote({ ...p, job, approve });
  const end = await settle({ ...p, fetchTx: async () => { throw new Error('down'); }, job });
  assert.deepEqual([end.state, end.fees], ['Completed', null]);
});

test('npm run try: prints each transaction, the difference and the result', async () => {
  const lines = [];
  const { o } = setUp();
  await runTry({ wallet: o.wallet, reader: o.reader, readTx: o.fetchTx, sleep: o.sleep, honest: false, vote: async () => false, log: (l) => lines.push(l) });
  const text = lines.join('\n');
  assert.match(text, /fee_charged\s+seller 1 .*DIFFERENT/);
  assert.match(text, /DO NOT MATCH/);
  assert.match(text, /RESULT: job 1 is Rejected on testnet, 100 XLM went back to the buyer, contract fees/);
});

test('npm run try: options', () => {
  assert.deepEqual(parseArgs([]), { honest: null, votes: null });
  assert.deepEqual(parseArgs(['--seller', 'wrong', '--votes', 'no,no']), { honest: false, votes: [false, false] });
  for (const bad of [['--seller', 'x'], ['--votes', 'yes'], ['--votes', 'yes,no'], ['--votes'], ['--x', 'y']]) assert.match(parseArgs(bad).error, /usage/);
});

test('npm run try: only a clear yes or no counts as an answer', async () => {
  const typed = ['', 'x', 'yse', ' Y '];
  assert.equal(await askYesNo(async () => typed.shift(), 'pay?'), true);
  assert.equal(typed.length, 0);
  assert.equal(await askYesNo(async () => 'no', 'pay?'), false);
});

test('one failed read does not end the job, and a payout is shown even when its end state cannot be read', async () => {
  const { chain, o } = setUp();
  for (const fn of ['now', 'getConfig']) {
    const real = chain[fn].bind(chain);
    let first = true;
    chain[fn] = async (...a) => { if (first) { first = false; throw new Error('429'); } return real(...a); };
  }
  const job = await openJob({ ...o, honest: true });
  for (const approve of [true, true]) await castVote({ ...o, job, approve });
  chain.getJob = async () => { throw new Error('down'); };
  const said = [];
  await assert.rejects(settle({ ...o, job, say: (s) => said.push(s) }), /the money moved in transaction finalize-tx/);
  assert.deepEqual(said, [{ label: 'The seller is paid', txHash: 'finalize-tx' }]);
});
