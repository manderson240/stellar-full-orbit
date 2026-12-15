import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runMember } from '../src/member.mjs';
import { deliverableOf } from '../src/deliverable.mjs';
import { explainTx, parseSpec, specBytes, SOURCE_ALLOWLIST } from '../src/policy.mjs';
import { FakeChain, IDS, fixtureTxs, specFor, NOW, WINDOW } from './helpers.mjs';

const tx = fixtureTxs[0];
const me = IDS.committee[0];
const honest = () => deliverableOf(explainTx(parseSpec(specFor(tx)), IDS.specHash, tx));
const sleeper = (chain, step = 60) => async () => { chain.t += step; };
const run = (chain, fetchTx = async () => tx) =>
  runMember({ chain, jobId: '1', member: me, fetchTx, sleep: sleeper(chain), pollMs: 1 });

test('policy determinism: 3 runs on 20 transactions give identical manifests', () => {
  assert.equal(fixtureTxs.length, 20);
  const runs = [0, 1, 2].map(() =>
    fixtureTxs.map((t) => {
      const spec = parseSpec(specFor(t));
      const manifest = explainTx(spec, IDS.specHash, structuredClone(t));
      return { manifest, deliverable: deliverableOf(manifest) };
    }));
  assert.deepEqual(runs[1], runs[0]);
  assert.deepEqual(runs[2], runs[0]);
  assert.equal(new Set(runs[0].map((r) => r.deliverable)).size, 20, 'different transactions give different deliverables');
});

test('an honest submission: accepts, reads the work hash and approves with it', async () => {
  const chain = new FakeChain({ jobOver: { state: 'Submitted', workHash: honest() } });
  assert.equal(await run(chain), 'approved');
  assert.deepEqual(chain.log, [`accept ${me}`, 'vote true']);
  assert.equal(chain.votes[0].deliverable, honest());
});

test('a wrong manifest is rejected with the zero hash', async () => {
  const chain = new FakeChain({ jobOver: { state: 'Submitted', workHash: '0x' + '22'.repeat(32) } });
  assert.equal(await run(chain), 'rejected');
  assert.equal(chain.votes[0].approve, false);
  assert.equal(chain.votes[0].deliverable, '0x' + '00'.repeat(32));
});

test('waits for the seller to submit', async () => {
  const chain = new FakeChain();
  let polls = 0;
  const base = chain.getJob.bind(chain);
  chain.getJob = async () => {
    const j = await base();
    if (++polls > 4) { chain.job.state = 'Submitted'; chain.job.workHash = honest(); }
    return j;
  };
  assert.equal(await run(chain), 'approved');
});

test('a transaction that is unreadable at first is retried and then judged', async () => {
  const chain = new FakeChain({ jobOver: { state: 'Submitted', workHash: honest() } });
  let n = 0;
  const flaky = async () => (++n < 4 ? null : tx);
  assert.equal(await run(chain, flaky), 'approved');
  assert.equal(n, 4);
});

test('a transaction that stays unreadable is retried until the window ends, then the member abstains', async () => {
  const chain = new FakeChain({ jobOver: { state: 'Submitted', workHash: honest() }, cfgOver: { voteStart: NOW } });
  let n = 0;
  const result = await run(chain, async () => { n++; throw new Error('horizon down'); });
  assert.equal(result, 'abstained');
  assert.ok(n > 10, `retried ${n} times`);
  assert.ok(chain.t > NOW + WINDOW);
  assert.equal(chain.votes.length, 0);
});

test('a spec the member will not run is refused with no accept and no vote', async () => {
  for (const bad of [specFor(tx, { source: 'https://evil.example' }), specFor(tx, { policy: 'other/1' }), new TextEncoder().encode('{}')]) {
    const chain = new FakeChain({ jobOver: { state: 'Submitted', workHash: honest() }, cfgOver: { spec: bad } });
    assert.equal(await run(chain), 'refused');
    assert.deepEqual(chain.log, []);
  }
});

test('a non member does nothing', async () => {
  const chain = new FakeChain({ jobOver: { state: 'Submitted', workHash: honest() } });
  const r = await runMember({ chain, jobId: '1', member: IDS.payTo, fetchTx: async () => tx, sleep: async () => {}, pollMs: 1 });
  assert.equal(r, 'refused');
});

test('the member abstains when the job expires before any submit', async () => {
  const chain = new FakeChain({ jobOver: { expiresAt: NOW + 300 } });
  assert.equal(await run(chain), 'abstained');
});

test('spec bytes over 512 are refused', () => {
  const big = specBytes({ policy: 'explain_tx/1', network: 'stellar:testnet', tx_hash: 'a'.repeat(64), source: SOURCE_ALLOWLIST[0], pad: 'x'.repeat(600) });
  assert.throws(() => parseSpec(big));
});
