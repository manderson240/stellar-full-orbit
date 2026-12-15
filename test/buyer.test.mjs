import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBuyer, BuyerRefusal } from '../src/buyer.mjs';
import { deliverableOf } from '../src/deliverable.mjs';
import { explainTx, parseSpec } from '../src/policy.mjs';
import { FakeChain, IDS, termsFor, fixtureTxs } from './helpers.mjs';

const pins = (over = {}) => ({
  network: 'stellar:testnet', kernel: IDS.kernel, evaluator: IDS.evaluator,
  kernelWasmHash: 'k'.repeat(64), evaluatorWasmHash: 'e'.repeat(64), maxAmount: 100_000_000n, ...over,
});
const buyer = (chain = new FakeChain(), p = pins()) => createBuyer({ pins: p, chain });
const refusesWith = (promise, re) => assert.rejects(promise, (e) => e instanceof BuyerRefusal && re.test(e.message));

test('good terms pass every pin', async () => {
  const t = await buyer().checkTerms(termsFor());
  assert.equal(t.extra.jobs, IDS.kernel);
});

test('asset pin: extra.asset must equal kernel.get_token()', async () => {
  const chain = new FakeChain();
  chain.token = IDS.kernel; // the kernel really holds another token
  await refusesWith(buyer(chain).checkTerms(termsFor()), /not the kernel token/);
});
test('asset pin: terms with no asset are refused', async () => {
  const body = termsFor();
  delete body.accepts[0].extra.asset;
  await refusesWith(buyer().checkTerms(body), /no asset/);
});
test('contract pin: another kernel or evaluator id is refused', async () => {
  await refusesWith(buyer().checkTerms(termsFor({ jobs: IDS.evaluator })), /pinned kernel/);
  await refusesWith(buyer().checkTerms(termsFor({ evaluator: IDS.kernel })), /pinned evaluator/);
});
test('wasm hash pin: a redeployed kernel or evaluator with other code is refused', async () => {
  const chain = new FakeChain();
  chain.wasm[IDS.kernel] = 'x'.repeat(64);
  await refusesWith(buyer(chain).checkTerms(termsFor()), /kernel wasm hash/);
  const chain2 = new FakeChain();
  chain2.wasm[IDS.evaluator] = 'x'.repeat(64);
  await refusesWith(buyer(chain2).checkTerms(termsFor()), /evaluator wasm hash/);
});
test('network and price limits', async () => {
  await refusesWith(buyer(new FakeChain(), pins({ network: 'stellar:pubnet' })).checkTerms(termsFor()), /pinned network/);
  await refusesWith(buyer(new FakeChain(), pins({ maxAmount: 1n })).checkTerms(termsFor()), /most I will pay/);
});

const submitted = (manifest) => {
  const chain = new FakeChain({ jobOver: { state: 'Submitted', workHash: deliverableOf(manifest) } });
  return chain;
};
const manifest = () => explainTx(parseSpec(new FakeChain().cfg.spec), IDS.specHash, fixtureTxs[0]);

test('body check: a body whose keccak256 is the kernel work hash is accepted', async () => {
  const m = manifest();
  const got = await buyer(submitted(m)).acceptBody({ jobId: '1', manifest: m, headerDeliverable: deliverableOf(m) });
  assert.deepEqual(got, m);
});
test('body check: a different body is refused even if it looks plausible', async () => {
  const m = manifest();
  await refusesWith(buyer(submitted(m)).acceptBody({ jobId: '1', manifest: { ...m, successful: !m.successful } }), /body hash differs/);
});
test('body check: a header that disagrees with the kernel is refused', async () => {
  const m = manifest();
  await refusesWith(buyer(submitted(m)).acceptBody({ jobId: '1', manifest: m, headerDeliverable: '0x' + '11'.repeat(32) }), /X-ARL-Deliverable/);
});
test('body check: nothing is accepted before the kernel holds a work hash', async () => {
  await refusesWith(buyer().acceptBody({ jobId: '1', manifest: manifest() }), /no submitted work hash/);
});
