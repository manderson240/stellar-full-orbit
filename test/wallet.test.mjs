import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Keypair, Networks, StrKey, TransactionBuilder, nativeToScVal, scValToNative } from '@stellar/stellar-sdk';
import { createReviewer, createWallet } from '../src/wallet.mjs';
import { fromHex, toHex } from '../src/keccak.mjs';
import { openJob } from '../src/live-job.mjs';
import { ctr, fixtureTxs } from './helpers.mjs';

const TX = fixtureTxs[0];

const [KERNEL, EVALUATOR, ROUTER] = [ctr(2), ctr(3), ctr(8)];
const H = (n) => '0x' + n.repeat(32);
const LEDGER = 1_800_000_000;

/** A stand in for the RPC server. `answers` is used up one per sent transaction, then everything lands. */
function fakeServer({ answers = [], returns = 9n, prepareFails = [], sendFails = 0 } = {}) {
  const s = {
    sent: [], funded: [], clock: LEDGER,
    fundAddress: async (a) => { s.funded.push(a); },
    getAccount: async (a) => new Account(a, '5'),
    getLatestLedger: async () => ({ closeTime: String(s.clock) }),
    prepareTransaction: async (tx) => { const e = prepareFails.shift(); if (e) throw new Error(e); return tx; },
    sendTransaction: async (tx) => {
      s.sent.push(tx);
      if (sendFails-- > 0) throw new Error('connection lost');
      const a = answers[0];
      if (a === 'ERROR' || a === 'TRY_AGAIN_LATER') { answers.shift(); return { status: a }; }
      return { status: 'PENDING', hash: toHex(tx.hash()).slice(2) };
    },
    getTransaction: async () => {
      const a = answers.shift() ?? 'SUCCESS';
      if (a === 'silent') throw new Error('no route');
      return { status: a === 'late' ? 'NOT_FOUND' : a, latestLedgerCloseTime: a === 'late' ? s.clock + 61 : s.clock, returnValue: returns === null ? undefined : nativeToScVal(returns, { type: 'u64' }) };
    },
  };
  return s;
}
const walletOn = (server, over) => {
  let ms = 0; // the waits move this clock, so no test takes real time
  return createWallet({ server, kernel: KERNEL, evaluator: EVALUATOR, router: ROUTER, sleep: async (t) => { ms += t; }, clock: () => ms, ...over });
};
const decoded = (tx) => {
  const { contractAddress, functionName, args } = tx.operations[0].func.invokeContract;
  return { by: tx.source, contract: StrKey.encodeContract(contractAddress.contractId?.value ?? contractAddress.value.value ?? contractAddress.value), fn: functionName.toString(), args: args.map(scValToNative) };
};
const sigOf = (tx) => { const s = tx.signatures[0].signature; return s?.value ?? (typeof s === 'function' ? tx.signatures[0].signature() : s); };
const openArgs = (w) => ({ client: w.buyer, provider: w.seller, budget: '1000000000', expiresAt: 99, taskHash: H('11'), specUri: 'https://x.example/s', spec: new Uint8Array([123, 125]), specHash: H('22'), committee: w.committee, threshold: 2, voteWindow: 3600 });

test('hex goes both ways', () => {
  assert.deepEqual([...fromHex('0x00ff10')], [0, 255, 16]);
  assert.equal(toHex(fromHex(H('ab'))), H('ab'));
  assert.equal(fromHex('').length, 0);
});

test('every wallet has five fresh accounts, and friendbot is asked once', async () => {
  const s = fakeServer({ returns: null });
  const [w, other] = [walletOn(s), walletOn(s)];
  const all = [w, other].flatMap((x) => [x.buyer, x.seller, ...x.committee]);
  assert.equal(new Set(all).size, 10);
  await w.fund();
  assert.deepEqual(s.funded, [w.buyer]);
  assert.deepEqual(s.sent[0].operations.map((o) => [o.type, o.destination]), [w.seller, ...w.committee].map((d) => ['createAccount', d]));
  assert.equal(s.sent[0].source, w.buyer);
});

test('each call goes to the right contract, signed by the party it belongs to, for testnet only', async () => {
  const s = fakeServer();
  const w = walletOn(s);
  const m = w.committee[1];
  assert.equal((await w.open(openArgs(w))).jobId, '9');
  await w.approveCommittee('9');
  await w.accept('9', m);
  await w.submit('9', H('55'));
  await w.vote('9', m, false, H('00'), H('44'));
  await w.finalize('9');
  const got = s.sent.map(decoded);
  assert.deepEqual(got.map((c) => [c.fn, c.by, c.contract]), [
    ['open', w.buyer, ROUTER], ['approve_committee', w.seller, EVALUATOR], ['accept', m, EVALUATOR],
    ['submit', w.seller, KERNEL], ['vote', m, EVALUATOR], ['finalize', w.buyer, EVALUATOR],
  ]);
  const open = got[0].args;
  assert.deepEqual([open[0], open[1], open[2], open[3]], [w.buyer, w.seller, 1000000000n, 99n]);
  assert.deepEqual([toHex(open[4]), open[5], toHex(open[6]), toHex(open[7])], [H('11'), 'https://x.example/s', '0x7b7d', H('22')]);
  assert.deepEqual([open[8], open[9], open[10]], [w.committee, 2, 3600n]);
  assert.deepEqual([got[4].args[1], got[4].args[2], toHex(got[4].args[3]), toHex(got[4].args[4])], [m, false, H('00'), H('44')]);
  for (const tx of s.sent) {
    assert.equal(tx.networkPassphrase, Networks.TESTNET);
    assert.equal(tx.signatures.length, 1);
    assert.ok(Keypair.fromPublicKey(tx.source).verify(tx.hash(), sigOf(tx)), 'signed by the account that sends it');
    assert.equal(Number(tx.timeBounds.maxTime), LEDGER + 60); // from the ledger clock, not this computer's
  }
  await assert.rejects(w.accept('9', ctr(4)), /no key/);
});

test('a job id taken by another visitor: the failed open is simulated and sent again, and the id comes from the chain', async () => {
  const s = fakeServer({ answers: ['FAILED', 'SUCCESS'], returns: 12n });
  const w = walletOn(s);
  assert.equal((await w.open(openArgs(w))).jobId, '12');
  assert.equal(s.sent.length, 2);
});

test('it tries again after a busy network, a lagging node and a transaction that ran out of time', async () => {
  for (const [name, o, sends] of [
    ['busy', { answers: ['TRY_AGAIN_LATER', 'SUCCESS'] }, 2], ['old sequence', { answers: ['ERROR', 'SUCCESS'] }, 2],
    ['late', { answers: ['late', 'SUCCESS'] }, 2], ['lagging node', { prepareFails: ['Error(Contract, #13)'] }, 1],
  ]) {
    const s = fakeServer(o);
    await walletOn(s).approveCommittee('9');
    assert.equal(s.sent.length, sends, name);
  }
});

test('a lost answer never sends a second transaction while the first may still land', async () => {
  const lost = fakeServer({ sendFails: 1 });
  await walletOn(lost).finalize('9');
  assert.equal(lost.sent.length, 1);
  const quiet = fakeServer({ answers: Array(60).fill('silent') });
  await assert.rejects(walletOn(quiet).finalize('9'), /stopped answering/);
  assert.equal(quiet.sent.length, 1);
});

test('a refusal by the contract stops with the contract\'s own error', async () => {
  const s = fakeServer({ prepareFails: Array(9).fill('Error(Contract, #15)') });
  const w = walletOn(s);
  await assert.rejects(w.vote('9', w.committee[0], true, H('55'), H('55')), /#15.*5 tries/);
  assert.equal(s.sent.length, 0);
});

test('a node that never moves on is given up, instead of being asked for ever', async () => {
  const s = fakeServer();
  let asked = 0;
  s.getTransaction = async () => { asked += 1; return { status: 'NOT_FOUND', latestLedgerCloseTime: LEDGER }; };
  await assert.rejects(walletOn(s).finalize('9'), /is unknown/);
  assert.equal(asked, 180);
  assert.equal(s.sent.length, 1);
});

test('calling again after an unknown answer finds the first transaction instead of sending a second', async () => {
  const s = fakeServer({ answers: Array(45).fill('silent') });
  const w = walletOn(s);
  const m = w.committee[0];
  await assert.rejects(w.vote('9', m, true, H('55'), H('55')), /is unknown/);
  const first = toHex(s.sent[0].hash()).slice(2);
  assert.equal((await w.vote('9', m, true, H('55'), H('55'))).txHash, first);
  assert.equal(s.sent.length, 1);
  await w.finalize('9'); // another account is not held up by it
  assert.equal(s.sent.length, 2);
  const gone = fakeServer({ answers: [...Array(45).fill('silent'), 'late', 'SUCCESS'] });
  const v = walletOn(gone);
  await assert.rejects(v.finalize('9'), /is unknown/);
  await v.finalize('9');
  assert.equal(gone.sent.length, 2); // the first ran out of time, so it can never land
});

test('a server that hangs is given up after about 45 seconds without an answer, not after minutes', async () => {
  let ms = 0;
  let asked = 0;
  const s = Object.assign(fakeServer(), { getTransaction: async () => { asked += 1; ms += 15000; throw new Error('timeout of 15000ms exceeded'); } });
  const w = walletOn(s, { sleep: async (t) => { ms += t; }, clock: () => ms });
  await assert.rejects(w.finalize('9'), /is unknown/);
  assert.equal(asked, 3);
  assert.ok(ms < 50000, `${ms} ms`);
  // An answer that is only slow to come is still waited for, as long as the server talks.
  const slow = fakeServer();
  let polls = 0;
  slow.getTransaction = async () => (++polls < 50 ? { status: 'NOT_FOUND', latestLedgerCloseTime: LEDGER } : { status: 'SUCCESS' });
  let t = 0;
  assert.match((await walletOn(slow, { sleep: async (x) => { t += x; }, clock: () => t }).finalize('9')).txHash, /^[0-9a-f]{64}$/);
  assert.ok(t > 45000);
});

test('time in a paused tab does not count as silence', async () => {
  let ms = 0;
  let asked = 0;
  const s = Object.assign(fakeServer(), { getTransaction: async () => { if (++asked > 1) return { status: 'SUCCESS' }; ms += 600_000; throw new Error('Failed to fetch'); } });
  assert.match((await walletOn(s, { sleep: async (t) => { ms += t; }, clock: () => ms }).finalize('9')).txHash, /^[0-9a-f]{64}$/);
  assert.deepEqual([asked, s.sent.length], [2, 1]);
});

test('a testnet server that does not answer is named, and the faucet is not asked', async () => {
  const s = Object.assign(fakeServer(), { getLatestLedger: async () => { throw new Error('Failed to fetch'); } });
  await assert.rejects(walletOn(s).fund(), /testnet server did not answer/);
  assert.deepEqual(s.funded, []);
  let asked = 0;
  const blink = Object.assign(fakeServer({ returns: null }), { getLatestLedger: async () => { if (asked++ === 0) throw new Error('blink'); return { closeTime: String(LEDGER) }; } });
  assert.match((await walletOn(blink).fund()).txHash, /^[0-9a-f]{64}$/);
});

test('the faucet: a miss for money that arrived is fine, no money is said plainly, another fault keeps its own name', async () => {
  const miss = async () => { throw new Error('transaction status NOT_FOUND'); };
  const arrived = Object.assign(fakeServer({ returns: null }), { fundAddress: miss });
  assert.match((await walletOn(arrived).fund()).txHash, /^[0-9a-f]{64}$/);
  const empty = Object.assign(fakeServer(), { fundAddress: miss, getAccount: async () => { throw new Error('Account not found: G'); } });
  await assert.rejects(walletOn(empty).fund(), /faucet gave no money: transaction status NOT_FOUND/);
  const down = Object.assign(fakeServer(), { fundAddress: miss, getAccount: async () => { throw new Error('socket closed'); } });
  await assert.rejects(walletOn(down).fund(), /^WalletError: socket closed/);
});

test('a guest gets the first seat, an account but no key here, and is not opened twice', async () => {
  const guest = Keypair.random().publicKey();
  const s = fakeServer({ returns: null });
  const real = s.getAccount;
  s.getAccount = async (a) => { if (a === guest) throw new Error('Account not found'); return real(a); };
  const w = walletOn(s, { guest });
  assert.deepEqual([w.committee[0], w.committee.length, new Set(w.committee).size], [guest, 3, 3]);
  await w.fund();
  assert.deepEqual(s.sent[0].operations.map((o) => o.destination), [w.seller, ...w.committee]);
  await assert.rejects(w.vote('9', guest, true, H('55'), H('55')), /no key for/);
  await assert.rejects(w.accept('9', guest), /no key for/);
  s.getAccount = real;
  const again = walletOn(s, { guest });
  await again.fund();
  assert.deepEqual(s.sent[1].operations.map((o) => o.destination), [again.seller, ...again.committee.slice(1)]);
  assert.throws(() => walletOn(s, { guest: guest.slice(0, -1) + (guest.endsWith('A') ? 'B' : 'A') }), /typing error/);
});

test('a reviewer in another browser signs accept and vote with a key of their own', async () => {
  const s = fakeServer({ returns: null });
  let ms = 0;
  const [r, other] = [0, 0].map(() => createReviewer({ server: s, evaluator: EVALUATOR, sleep: async (t) => { ms += t; }, clock: () => ms }));
  assert.notEqual(r.address, other.address);
  await r.accept('9');
  await r.vote('9', false, H('00'), H('44'));
  assert.deepEqual(s.sent.map(decoded).map((c) => [c.fn, c.by, c.contract, c.args[1]]), [['accept', r.address, EVALUATOR, r.address], ['vote', r.address, EVALUATOR, r.address]]);
  for (const tx of s.sent) assert.ok(Keypair.fromPublicKey(r.address).verify(tx.hash(), sigOf(tx)));
  assert.deepEqual(Object.keys(r).sort(), ['accept', 'address', 'vote']);
});

test('a lost answer is not taken for a different call: the vote on job 1 is not the join of job 2', async () => {
  const s = fakeServer({ answers: Array(400).fill('silent') });
  let ms = 0;
  const me = createReviewer({ server: s, evaluator: EVALUATOR, sleep: async (t) => { ms += t; }, clock: () => ms });
  await assert.rejects(me.vote('1', true, H('55'), H('55')), /is unknown/);
  const real = s.getTransaction;
  s.getTransaction = async () => ({ status: 'SUCCESS', latestLedgerCloseTime: s.clock });
  await me.accept('2');
  assert.deepEqual(s.sent.map((t) => decoded(t).fn), ['vote', 'accept']);
  s.getTransaction = real;
});

test('a funding whose answer was lost is found again, even when the guest has an account by then', async () => {
  const s = fakeServer({ answers: Array(400).fill('silent') });
  const guest = Keypair.random().publicKey();
  let known = false;
  const get = s.getAccount;
  s.getAccount = async (a) => { if (a === guest && !known) throw new Error('not found'); return get(a); };
  const w = walletOn(s, { guest });
  await assert.rejects(w.fund(), /is unknown/);
  known = true;
  s.getTransaction = async () => ({ status: 'SUCCESS', latestLedgerCloseTime: s.clock });
  await w.fund();
  assert.equal(s.sent.length, 1);
});

test('Try again after a lost answer finds each step again, and never opens or funds a second job', async () => {
  // The real wallet under the real job code, on a ledger clock that moves on. The answer to each step in turn is lost.
  const FN = ['fund', 'open', 'approve_committee', 'submit'];
  for (const lost of FN) {
    const s = fakeServer();
    let silent = false;
    const fnOf = (tx) => (tx.operations[0].type === 'createAccount' ? 'fund' : decoded(tx).fn);
    const send = s.sendTransaction;
    s.sendTransaction = async (tx) => { silent = silent || (fnOf(tx) === lost && s.sent.filter((x) => fnOf(x) === lost).length === 0); return send(tx); };
    s.getTransaction = async () => { if (silent) throw new Error('no route'); return { status: 'SUCCESS', latestLedgerCloseTime: s.clock, returnValue: nativeToScVal(9n, { type: 'u64' }) }; };
    const wallet = walletOn(s);
    const stop = () => { throw new Error('far enough'); };
    const steps = new Map();
    const go = () => openJob({ wallet, honest: true, steps, sleep: async () => {}, fetchTx: async (_s, hash) => ({ ...TX, hash }), reader: { now: async () => (s.clock += 60), getJob: stop, getConfig: stop } });
    await assert.rejects(go(), /is unknown/, lost);
    silent = false;
    await assert.rejects(go(), /could not be read/, lost);
    for (const fn of FN) assert.equal(s.sent.filter((x) => fnOf(x) === fn).length, 1, `${fn} after a lost ${lost}`);
  }
});

test('a call to open that surely failed gets a new expiry on the next try, and a lost answer keeps the old one', async () => {
  for (const unknown of [true, false]) {
    const asked = [];
    let now = 1000;
    const wallet = { buyer: 'b', seller: 's', committee: [], fund: async () => ({ txHash: TX.hash }),
      open: async (o) => { asked.push(o.expiresAt); throw Object.assign(new Error('refused'), { unknown }); } };
    const steps = new Map();
    const go = () => openJob({ wallet, honest: true, steps, sleep: async () => {}, reader: { now: async () => (now += 60) } });
    await assert.rejects(go(), /refused/);
    await assert.rejects(go(), /refused/);
    assert.equal(asked[1] - asked[0], unknown ? 0 : 60);
  }
});
