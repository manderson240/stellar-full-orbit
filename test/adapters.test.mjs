import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { createCli, txHashFrom, CliError, ACCOUNTS, ALIASES } from '../src/cli.mjs';
import { createReader, mapJob, mapConfig } from '../src/rpc.mjs';
import { createChain } from '../src/chain.mjs';
import { deploy, DeployError, NATIVE_XLM_SAC } from '../src/deploy.mjs';
import { buildTerms } from '../src/terms.mjs';
import { recordJobs } from '../src/record-jobs.mjs';
import { FakeChain, fixtureTxs, IDS, acct, ctr, PENDING } from './helpers.mjs';

const HASH = 'ab'.repeat(32);

function fakeRun(answers = {}) {
  const calls = [];
  const run = (argv) => {
    calls.push(argv);
    if (argv[0] === 'keys') {
      const alias = argv[2];
      if (!ALIASES.includes(alias)) throw new CliError('no such alias');
      return { stdout: acct(10 + ALIASES.indexOf(alias)) + '\n', stderr: '' };
    }
    return answers.invoke?.(argv) ?? { stdout: '"7"\n', stderr: `Transaction hash is ${HASH}\n` };
  };
  return { run, calls };
}
const cliFor = (run) => createCli({ run, kernel: IDS.kernel, evaluator: IDS.evaluator, router: ctr(8), accounts: ACCOUNTS });

test('cli open: one invoke on the router as the buyer alias, args by name, tx hash and job id read back', async () => {
  const { run, calls } = fakeRun();
  const r = await cliFor(run).open({ client: acct(1), provider: acct(2), budget: '10000000', expiresAt: 99, taskHash: '0x' + '11'.repeat(32),
    specUri: 'https://x.example/s.json', spec: new Uint8Array([123, 125]), specHash: '0x' + '22'.repeat(32), committee: IDS.committee, threshold: 2, voteWindow: 3600 });
  assert.equal(r.jobId, '7');
  assert.equal(r.txHash, HASH);
  const a = calls[0];
  assert.deepEqual(a.slice(0, 10), ['contract', 'invoke', '--id', ctr(8), '--source-account', 'sfo-buyer', '--network', 'testnet', '--send', 'yes']);
  assert.equal(a[a.indexOf('--spec') + 1], '7b7d');
  assert.equal(a[a.indexOf('--task_hash') + 1], '11'.repeat(32));
  assert.equal(a[a.indexOf('--committee') + 1], JSON.stringify(IDS.committee));
});

test('cli: each write uses the right contract and alias, a member signs as its own alias', async () => {
  const { run, calls } = fakeRun();
  const cli = cliFor(run);
  cli.load();
  const m1 = acct(13);
  calls.length = 0;
  await cli.accept('5', m1);
  await cli.vote('5', m1, true, '0x' + '33'.repeat(32), '0x' + '44'.repeat(32));
  await cli.submit('5', '0x' + '55'.repeat(32));
  await cli.approveCommittee('5');
  await cli.decline('5');
  await cli.finalize('5');
  await cli.claimRefund('5');
  const row = (i) => [calls[i][3], calls[i][5], calls[i][11]];
  assert.deepEqual(row(0), [IDS.evaluator, 'sfo-m1', 'accept']);
  assert.deepEqual(row(1), [IDS.evaluator, 'sfo-m1', 'vote']);
  assert.deepEqual(row(2), [IDS.kernel, 'sfo-seller', 'submit']);
  assert.deepEqual(row(3), [IDS.evaluator, 'sfo-seller', 'approve_committee']);
  assert.deepEqual(row(4), [IDS.evaluator, 'sfo-seller', 'decline']);
  assert.deepEqual(row(5), [IDS.evaluator, 'sfo-admin', 'finalize']);
  assert.deepEqual(row(6), [IDS.kernel, 'sfo-admin', 'claim_refund']);
  assert.equal(calls[1][calls[1].indexOf('--approve') + 1], 'true');
  assert.equal(calls[2][calls[2].indexOf('--opt') + 1], '""');
  // every member signs as its own alias, so a "vote as sfo-m1 for everyone" mistake is caught
  for (const [n, alias] of [[13, 'sfo-m1'], [14, 'sfo-m2'], [15, 'sfo-m3']]) {
    calls.length = 0;
    await cli.accept('5', acct(n));
    await cli.vote('5', acct(n), false, '0x' + '33'.repeat(32), '0x' + '44'.repeat(32));
    assert.deepEqual([calls[0][5], calls[0][11], calls[0][calls[0].indexOf('--member') + 1]], [alias, 'accept', acct(n)]);
    assert.deepEqual([calls[1][5], calls[1][11], calls[1][calls[1].indexOf('--member') + 1]], [alias, 'vote', acct(n)]);
  }
});

test('cli never asks for or passes key material, and an unknown member has no signer', async () => {
  const { run, calls } = fakeRun();
  const cli = cliFor(run);
  cli.load();
  await cli.finalize('1');
  assert.ok(!calls.flat().some((x) => /secret|seed|sign-with|private/i.test(x)));
  await assert.rejects(cli.accept('1', acct(99)), /no alias is known/);
});

test('cli: a missing alias names it and says how to create it', () => {
  const { run } = fakeRun();
  assert.throws(() => cliFor(run).address('sfo-nobody'), /alias sfo-nobody is missing.*stellar keys generate sfo-nobody/);
});

test('txHashFrom reads the hash line, and returns null when there is none', () => {
  assert.equal(txHashFrom(`ℹ️ Signing transaction\nTransaction hash is ${HASH}\n`), HASH);
  assert.equal(txHashFrom('nothing here'), null);
});

test('rpc mappers give the shapes the seller and member read', () => {
  const job = mapJob({ id: 3n, client: acct(1), provider: acct(2), evaluator: IDS.evaluator, desc: 'x', budget: 10000000n, expires_at: 99n, state: ['Submitted'], work_hash: Buffer.from(HASH, 'hex'), decision: null });
  assert.deepEqual(job, { id: '3', state: 'Submitted', client: acct(1), provider: acct(2), evaluator: IDS.evaluator, budget: '10000000', expiresAt: 99, workHash: '0x' + HASH });
  assert.equal(mapJob({ ...{ id: 1n, client: 'c', provider: undefined, evaluator: 'e', budget: 1n, expires_at: 1n, state: 'Open' } }).provider, null);
  const cfg = mapConfig({ spec_hash: Buffer.from(HASH, 'hex'), committee: IDS.committee, threshold: 2, vote_window: 3600n, committee_approved: true,
    accepted_mask: 0b101, approve_mask: 0b001, reject_mask: 0b100, vote_start: 5n, settled: false }, Buffer.from('{}'));
  assert.deepEqual(cfg.accepted, [IDS.committee[0], IDS.committee[2]]);
  assert.equal(cfg.approvals, 1);
  assert.equal(cfg.rejections, 1);
  assert.equal(cfg.voteWindow, 3600);
  assert.equal(cfg.specHash, '0x' + HASH);
  assert.deepEqual([...cfg.spec], [123, 125]);
});

const serverWith = (over) => ({ simulateTransaction: async () => ({ result: { retval: nativeToScVal('native') } }), getLatestLedger: async () => ({ closeTime: '1797311163' }), ...over });

test('rpc reader: a simulated read returns the decoded value, now() is the newest ledger close time', async () => {
  const r = createReader({ server: serverWith(), kernel: IDS.kernel, evaluator: IDS.evaluator });
  assert.equal(await r.call(NATIVE_XLM_SAC, 'symbol'), 'native');
  assert.equal(await r.now(), 1797311163);
  const bad = createReader({ server: serverWith({ simulateTransaction: async () => ({ error: 'HostError' }) }) });
  await assert.rejects(bad.call(NATIVE_XLM_SAC, 'symbol'), /failed: HostError/);
});

test('rpc reader: wasm hash comes from the contract instance, an asset contract has none', async () => {
  const entry = (executable) => ({ entries: [{ val: { value: { val: { value: { executable } } } } }] });
  const wasm = createReader({ server: serverWith({ getLedgerEntries: async () => entry({ type: 'contractExecutableWasm', wasmHash: { value: Buffer.from(HASH, 'hex') } }) }) });
  assert.equal(await wasm.getWasmHash(IDS.kernel), '0x' + HASH);
  const asset = createReader({ server: serverWith({ getLedgerEntries: async () => entry({ type: 'contractExecutableStellarAsset' }) }) });
  await assert.rejects(asset.getWasmHash(NATIVE_XLM_SAC), /not a wasm contract/);
  const none = createReader({ server: serverWith({ getLedgerEntries: async () => ({ entries: [] }) }) });
  await assert.rejects(none.getWasmHash(IDS.kernel), /no contract instance/);
});

test('chain.waitAccepted polls until the threshold accepted, and throws if the job leaves Funded', async () => {
  let n = 0;
  const reader = { getConfig: async () => ({ accepted: n++ < 2 ? [] : ['a', 'b'] }), getJob: async () => ({ state: 'Funded', expiresAt: 1e12 }), now: async () => 1 };
  const slept = [];
  await createChain({ reader, cli: {}, sleep: async (ms) => slept.push(ms), pollMs: 7 }).waitAccepted('1', 2);
  assert.deepEqual(slept, [7, 7]);
  const gone = { ...reader, getConfig: async () => ({ accepted: [] }), getJob: async () => ({ state: 'Expired', expiresAt: 1 }) };
  await assert.rejects(createChain({ reader: gone, cli: {}, sleep: async () => {} }).waitAccepted('1', 2), /is Expired/);
});

// deploy.mjs with a recording runner and a fake reader.
function deployEnv(aliasesPresent = ALIASES) {
  const dir = mkdtempSync(join(tmpdir(), 'dep-'));
  const deploymentsPath = join(dir, 'deployments.json');
  copyFileSync(PENDING, deploymentsPath);
  const calls = [];
  let n = 20;
  const run = (argv) => {
    calls.push(argv);
    if (argv[0] === 'keys') {
      if (!aliasesPresent.includes(argv[2])) throw new CliError('missing');
      return { stdout: acct(40 + ALIASES.indexOf(argv[2])) + '\n', stderr: '' };
    }
    if (argv[1] === 'deploy') return { stdout: `ℹ️ Deploying\n${ctr(n++)}\n`, stderr: '' };
    return { stdout: '', stderr: '' };
  };
  const reader = { getWasmHash: async (id) => '0x' + Buffer.alloc(32, id.charCodeAt(5)).toString('hex') };
  return { dir, deploymentsPath, specPath: join(dir, 'spec.json'), partialPath: join(dir, 'deploy.partial.json'), fingerprint: () => 'fp-test', calls, run, reader, log: () => {}, sleep: async () => {} };
}

test('deploy: kernel with the native XLM token, then evaluator, then router, and a file that npm run terms accepts', async () => {
  const env = deployEnv();
  const filled = await deploy(env);
  const deploys = env.calls.filter((c) => c[1] === 'deploy');
  assert.equal(deploys.length, 3);
  assert.deepEqual(deploys[0].slice(-4), ['--admin', acct(40), '--token', NATIVE_XLM_SAC]);
  assert.deepEqual(deploys[1].slice(-2), ['--kernel', filled.jobs]);
  assert.deepEqual(deploys[2].slice(-4), ['--kernel', filled.jobs, '--evaluator', filled.evaluator]);
  assert.ok(env.calls.some((c) => c.join(' ') === 'contract build --package stellar-8183-commerce'));
  assert.equal(filled.asset, NATIVE_XLM_SAC);
  assert.equal(filled.payTo, acct(41));
  assert.equal(filled.committee.length, 3);
  const onDisk = JSON.parse(readFileSync(env.deploymentsPath, 'utf8'));
  assert.ok(Object.values(onDisk).every((v) => v !== null), 'nothing is left null');
  buildTerms(onDisk);
  assert.ok(existsSync(env.specPath));
  assert.match(onDisk.kernelWasmHash, /^0x[0-9a-f]{64}$/);
});

test('deploy refuses to run over a filled deployments.json', async () => {
  const env = deployEnv();
  await deploy(env);
  const before = env.calls.length;
  await assert.rejects(deploy(env), /already filled/);
  assert.equal(env.calls.length, before, 'no command ran');
});

test('the RUNBOOK commands turn a clone into one that deploys and records again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-')) + '/';
  const repo = fileURLToPath(new URL('..', import.meta.url));
  for (const p of ['docs/deployments.json', 'docs/jobs.json', 'docs/spec.json', 'docs/snapshot', 'test/fixtures']) cpSync(repo + p, root + p, { recursive: true });
  const env = { ...deployEnv(), deploymentsPath: `${root}docs/deployments.json`, specPath: `${root}docs/spec.json` };
  await assert.rejects(deploy(env), /already filled/, 'a plain clone refuses');
  const steps = readFileSync(`${repo}RUNBOOK.md`, 'utf8').match(/```\n(cp test\/fixtures[\s\S]*?)```/)[1];
  execFileSync('sh', ['-ec', steps], { cwd: root });
  const d = await deploy(env);
  const tx = fixtureTxs.find((t) => t.hash === JSON.parse(readFileSync(env.specPath, 'utf8')).tx_hash);
  const { recorded } = await recordJobs({ chain: Object.assign(new FakeChain({ evaluator: d.evaluator }), { token: d.asset }), d, fetchTx: async () => tx, log: () => {}, root });
  assert.equal(recorded.length, 5);
});

test('deploy stops before building anything when an alias is missing, and names it', async () => {
  const env = deployEnv(ALIASES.filter((a) => a !== 'sfo-m2'));
  await assert.rejects(deploy(env), (e) => e instanceof DeployError && /alias sfo-m2 is missing.*stellar keys generate sfo-m2/.test(e.message));
  assert.ok(!env.calls.some((c) => c[0] === 'contract'));
});

test('serve main refuses while deployments are pending and starts nothing', async () => {
  const { main } = await import('../src/serve.mjs');
  const err = [];
  assert.equal(main(fileURLToPath(PENDING), () => {}, (x) => err.push(x)), 1);
  assert.match(err[0], /pending deploy.*npm run deploy/);
});

test('deploy records each contract id as it appears, and a rerun resumes without redeploying', async () => {
  const env = deployEnv();
  const partialPath = join(env.dir, 'deploy.partial.json');
  const base = env.run;
  let deploys = 0;
  const dying = (argv) => {
    if (argv[1] === 'deploy' && ++deploys === 2) throw new CliError('network died');
    return base(argv);
  };
  await assert.rejects(deploy({ ...env, run: dying, partialPath, fingerprint: () => 'fp-1' }), /network died/);
  const saved = JSON.parse(readFileSync(partialPath, 'utf8'));
  assert.deepEqual(Object.keys(saved.ids), ['kernel']);
  assert.equal(saved.network, 'stellar:testnet');
  assert.equal(saved.kernelWasmSha256, 'fp-1');
  assert.equal(JSON.parse(readFileSync(env.deploymentsPath, 'utf8')).jobs, null, 'the pending file is untouched');
  const before = env.calls.filter((c) => c[1] === 'deploy').length;
  const filled = await deploy({ ...env, partialPath, fingerprint: () => 'fp-1' });
  assert.equal(filled.jobs, saved.ids.kernel, 'the kernel from the first run is reused');
  assert.equal(env.calls.filter((c) => c[1] === 'deploy').length - before, 2, 'only evaluator and router deployed on the rerun');
  assert.ok(!existsSync(partialPath), 'the partial file is removed once everything is written');
});

test('deploy refuses to resume a partial file written for another kernel build or network', async () => {
  const env = deployEnv();
  const partialPath = join(env.dir, 'deploy.partial.json');
  const base = env.run;
  let n = 0;
  const dying = (argv) => { if (argv[1] === 'deploy' && ++n === 2) throw new CliError('network died'); return base(argv); };
  await assert.rejects(deploy({ ...env, run: dying, partialPath, fingerprint: () => 'fp-1' }), /network died/);
  const before = env.calls.length;
  await assert.rejects(deploy({ ...env, partialPath, fingerprint: () => 'fp-2' }), /another network or another build.*Delete the file/);
  assert.ok(!env.calls.slice(before).some((c) => c[1] === 'deploy'), 'nothing deployed on the refused resume');
  const edited = JSON.parse(readFileSync(partialPath, 'utf8'));
  writeFileSync(partialPath, JSON.stringify({ ...edited, network: 'stellar:mainnet' }));
  await assert.rejects(deploy({ ...env, partialPath, fingerprint: () => 'fp-1' }), /another network/);
});
