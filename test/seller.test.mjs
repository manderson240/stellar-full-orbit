import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSeller, safeToSubmit, MARGIN_SECONDS } from '../src/seller.mjs';
import { formatJobHeader } from '../src/arl-job.mjs';
import { deliverableOf } from '../src/deliverable.mjs';
import { explainTx, parseSpec } from '../src/policy.mjs';
import { FakeChain, IDS, termsFor, fixtureTxs, specFor, acct, NOW, WINDOW } from './helpers.mjs';

const tx = fixtureTxs[0];
const header = formatJobHeader({ network: 'stellar:testnet', contract: IDS.kernel, jobId: '1' });

async function call({ chain = new FakeChain(), terms = termsFor(), fetchTx = async () => tx, used, hdr = header } = {}) {
  const seller = createSeller({ terms, chain, fetchTx, used });
  const server = seller.app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/explain`, { headers: hdr ? { 'X-ARL-Job': hdr } : {} });
    const body = await res.json();
    await seller.settled();
    return { res, body, chain, seller };
  } finally {
    server.close();
  }
}

const refused = async (over, message) => {
  const { res, body } = await call(over);
  assert.equal(res.status, 402, JSON.stringify(body));
  assert.match(body.error, message);
  assert.equal(body.accepts[0].scheme, 'arl-escrow', 'a refusal carries the terms again');
};

test('no job header: 402 with the terms', async () => {
  const { res, body } = await call({ hdr: null });
  assert.equal(res.status, 402);
  assert.deepEqual(body, termsFor());
});

test('a good job gets the manifest, X-ARL-Job and X-ARL-Deliverable, then the seller approves the committee and submits', async () => {
  const { res, body, chain } = await call();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-arl-job'), header);
  assert.equal(res.headers.get('x-arl-deliverable'), deliverableOf(body));
  assert.deepEqual(chain.log, ['approveCommittee', 'waitAccepted', 'submit']);
  assert.equal(chain.job.workHash, deliverableOf(body));
  assert.deepEqual(body, explainTx(parseSpec(chain.cfg.spec), IDS.specHash, tx));
});

// Spec section 3, one failing test per check.
test('check: header names another network or escrow', async () => {
  await refused({ hdr: formatJobHeader({ network: 'stellar:pubnet', contract: IDS.kernel, jobId: '1' }) }, /not on the chain and escrow/);
  await refused({ hdr: formatJobHeader({ network: 'stellar:testnet', contract: IDS.evaluator, jobId: '1' }) }, /not on the chain and escrow/);
});
test('check: header is malformed', () => refused({ hdr: 'nonsense' }, /bad X-ARL-Job/));
test('check: job status is not Funded', () => refused({ chain: new FakeChain({ jobOver: { state: 'Open' } }) }, /not Funded/));
test('check: provider is not payTo', () => refused({ chain: new FakeChain({ jobOver: { provider: acct(77) } }) }, /provider/));
test('check: evaluator is not the terms evaluator', () => refused({ chain: new FakeChain({ jobOver: { evaluator: IDS.kernel } }) }, /evaluator/));
test('check: budget is not the amount', () => refused({ chain: new FakeChain({ jobOver: { budget: '1' } }) }, /budget/));
test('check: specHash differs', () => refused({ chain: new FakeChain({ cfgOver: { specHash: '0x' + '00'.repeat(32) } }) }, /specHash/));
test('check: threshold differs', () => refused({ chain: new FakeChain({ cfgOver: { threshold: 1 } }) }, /threshold/));
test('check: committee has the same members in another order', () =>
  refused({ chain: new FakeChain({ cfgOver: { committee: [...IDS.committee].reverse() } }) }, /committee/));
test('check: kernel token is not extra.asset', async () => {
  const chain = new FakeChain();
  chain.token = IDS.kernel;
  await refused({ chain }, /kernel token/);
});
test('check: time left does not cover the vote window', () =>
  refused({ chain: new FakeChain({ jobOver: { expiresAt: NOW + WINDOW - 1 } }) }, /time left/));
test('check: spec policy is not one the terms accept', () =>
  refused({ chain: new FakeChain({ cfgOver: { spec: specFor(tx, { policy: 'other/1' }) } }) }, /spec refused/));
test('check: spec source is not on the allowlist', () =>
  refused({ chain: new FakeChain({ cfgOver: { spec: specFor(tx, { source: 'https://evil.example' }) } }) }, /spec refused/));
test('check: transaction is not readable at the source', () => refused({ fetchTx: async () => null }, /not readable/));
test('check: source read fails', () => refused({ fetchTx: async () => { throw new Error('down'); } }, /could not be read/));

test('a refused job is not recorded as used', async () => {
  const used = new Set();
  await call({ chain: new FakeChain({ jobOver: { state: 'Open' } }), used });
  assert.equal(used.size, 0);
});

test('409: a second request naming the same job', async () => {
  const used = new Set();
  const first = await call({ used });
  assert.equal(first.res.status, 200);
  const second = await call({ used });
  assert.equal(second.res.status, 409);
  assert.match(second.body.error, /already used/);
  assert.deepEqual(second.chain.log, [], 'no work and no chain write on reuse');
});

// Amendment 8c.
test('8c rule: now + voteWindow + margin must be below expires_at', () => {
  assert.ok(safeToSubmit(0, 3600, 3600 + MARGIN_SECONDS + 1));
  assert.ok(!safeToSubmit(0, 3600, 3600 + MARGIN_SECONDS));
  assert.ok(!safeToSubmit(0, 3600, 3600 + MARGIN_SECONDS - 1));
});
test('8c: a job that cannot settle before expiry is declined before any work', async () => {
  // covers the windows (check passes) but not the margin
  const chain = new FakeChain({ jobOver: { expiresAt: NOW + WINDOW + MARGIN_SECONDS } });
  const { res, body } = await call({ chain });
  assert.equal(res.status, 402);
  assert.match(body.error, /declined/);
  assert.deepEqual(chain.log, ['decline']);
});
test('8c: the seller does not submit after the clock passed the safe point while it waited', async () => {
  const chain = new FakeChain({ jobOver: { expiresAt: NOW + 86400 } });
  chain.waitAccepted = async () => { chain.t = NOW + 86400 - WINDOW; };
  const { res } = await call({ chain });
  assert.equal(res.status, 200);
  assert.deepEqual(chain.log.filter((l) => l !== 'approveCommittee'), ['decline']);
  assert.equal(chain.job.workHash, null);
});

test('check: on chain voteWindow differs from the terms', () =>
  refused({ chain: new FakeChain({ cfgOver: { voteWindow: WINDOW * 2 } }) }, /voteWindow/));

test('check: a job that does not exist or was never configured is refused, any other read failure is a 500', async () => {
  const failing = (method, message) => Object.assign(new FakeChain(), { [method]: async () => { throw new Error(message); } });
  await refused({ chain: failing('getJob', 'get_job failed: HostError: Error(Contract, #1)') }, /no such job/);
  await refused({ chain: failing('getConfig', 'get failed: HostError: Error(Contract, #4)') }, /not configured/);
  assert.equal((await call({ chain: failing('getJob', 'fetch failed') })).res.status, 500);
});

test('explainTx throwing leaves the job free and the committee unapproved', async () => {
  const used = new Set();
  const chain = new FakeChain();
  const { res } = await call({ chain, used, fetchTx: async () => ({ not: 'a transaction' }) });
  assert.equal(res.status, 500);
  assert.equal(used.size, 0, 'the mark is released');
  assert.deepEqual(chain.log, []);
  const retry = await call({ chain, used });
  assert.equal(retry.res.status, 200);
});

test('a failing submit path is recorded and does not end the process', async () => {
  const chain = new FakeChain();
  chain.waitAccepted = async () => { throw new Error('rpc down'); };
  const seller = createSeller({ terms: termsFor(), chain, fetchTx: async () => tx });
  const server = seller.app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/explain`, { headers: { 'X-ARL-Job': header } });
    assert.equal(res.status, 200);
    assert.deepEqual(await seller.settled(), ['failed']);
    assert.equal(seller.failures.length, 1);
    assert.match(seller.failures[0].message, /rpc down/);
  } finally {
    server.close();
  }
});
