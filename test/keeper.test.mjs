import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runKeeper, runMember } from '../src/member.mjs';
import { deliverableOf } from '../src/deliverable.mjs';
import { explainTx, parseSpec } from '../src/policy.mjs';
import { FakeChain, IDS, fixtureTxs, NOW, WINDOW } from './helpers.mjs';

const tx = fixtureTxs[0];
const honest = (chain) => deliverableOf(explainTx(parseSpec(chain.cfg.spec), IDS.specHash, tx));
const submitted = async (chain, hash) => {
  await chain.submit('1', hash);
};
const member = (chain, i) => runMember({ chain, jobId: '1', member: IDS.committee[i], fetchTx: async () => tx, sleep: async () => {} });

test('keeper waits for a decision, then finalizes an approval', async () => {
  const chain = new FakeChain({ jobOver: { expiresAt: NOW + 86400 } });
  await submitted(chain, honest(chain));
  const sleeps = [];
  const sleep = async () => { sleeps.push(1); if (sleeps.length === 2) { await member(chain, 0); await member(chain, 1); } };
  const r = await runKeeper({ chain, jobId: '1', sleep });
  assert.equal(r.state, 'Completed');
  assert.equal(r.txHash, 'finalize-tx');
  assert.ok(sleeps.length >= 2, 'it polled before the decision existed');
  assert.equal(chain.log.filter((l) => l === 'finalize').length, 1);
});

test('keeper finalizes a decided rejection and keeps the hash when the next read fails once', async () => {
  const chain = new FakeChain({ jobOver: { expiresAt: NOW + 86400 } });
  await submitted(chain, '0x' + '11'.repeat(32));
  await member(chain, 0);
  await member(chain, 1);
  const read = chain.getJob.bind(chain);
  let failed = false;
  chain.getJob = async (id) => {
    if (chain.log.includes('finalize') && !failed) { failed = true; throw new Error('rpc down'); }
    return read(id);
  };
  assert.deepEqual(await runKeeper({ chain, jobId: '1', sleep: async () => {} }), { state: 'Rejected', txHash: 'finalize-tx' });
  assert.ok(failed, 'the read after finalize failed once');
});

test('keeper does not finalize an undecided job inside the window', async () => {
  const chain = new FakeChain({ jobOver: { expiresAt: NOW + 86400 } });
  await submitted(chain, honest(chain));
  await member(chain, 0);
  let polls = 0;
  const sleep = async () => { if (++polls === 3) chain.job.state = 'Expired'; };
  const r = await runKeeper({ chain, jobId: '1', sleep });
  assert.equal(r.state, 'Expired');
  assert.ok(!chain.log.includes('finalize'));
});

test('keeper refunds an undecided job once the vote window has ended', async () => {
  const chain = new FakeChain({ jobOver: { expiresAt: NOW + 86400 } });
  await submitted(chain, honest(chain));
  await member(chain, 0);
  let polls = 0;
  const r = await runKeeper({ chain, jobId: '1', sleep: async () => { polls++; chain.t += WINDOW + 1; } });
  assert.equal(r.state, 'Rejected', 'a timed out vote refunds the client');
  assert.equal(polls, 1, 'one poll inside the window, then it finalized');
});

test('keeper stops at once when the job is not Submitted', async () => {
  const chain = new FakeChain();
  assert.deepEqual(await runKeeper({ chain, jobId: '1', sleep: async () => {} }), { state: 'Funded', txHash: null });
});

test('keeper stops at expiry without finalizing: a refund may already be owed', async () => {
  const chain = new FakeChain({ jobOver: { expiresAt: NOW + 100 } });
  await submitted(chain, honest(chain));
  await member(chain, 0);
  await member(chain, 1);
  chain.t = NOW + 100;
  const r = await runKeeper({ chain, jobId: '1', sleep: async () => {} });
  assert.deepEqual(r, { state: 'Expired', txHash: null });
  assert.ok(!chain.log.includes('finalize'));
});

test('a keeper that can never finalize fails after maxPolls instead of hanging', async () => {
  const chain = new FakeChain({ jobOver: { expiresAt: NOW + 86400 } });
  await submitted(chain, honest(chain));
  await member(chain, 0);
  await member(chain, 1);
  chain.finalize = async () => { throw new Error('rpc down'); };
  await assert.rejects(runKeeper({ chain, jobId: '1', sleep: async () => {}, maxPolls: 50 }), /gave up on job 1 after 50 polls, last error: rpc down/);
});
