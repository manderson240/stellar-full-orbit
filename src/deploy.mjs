import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runStellar, ALIASES, ACCOUNTS } from './cli.mjs';
import { createReader } from './rpc.mjs';
import { specBytes, SOURCE_ALLOWLIST } from './policy.mjs';
import { toHex, keccak256 } from './keccak.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const NATIVE_XLM_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
// Transaction 013d3b96... is a public testnet transaction, read from Horizon on 2026-12-15.
export const SPEC_TX = '013d3b96728ce4ad59fc266b8561321dd4ac2473fb08150b158727a393e64df5';
export const SPEC_URI = 'https://raw.githubusercontent.com/manderson240/stellar-full-orbit/main/docs/spec.json';
const PACKAGES = { kernel: 'stellar-8183-commerce', evaluator: 'arl-evaluator', router: 'arl-router' };
const wasm = (pkg) => `${ROOT}target/wasm32v1-none/release/${pkg.replace(/-/g, '_')}.wasm`;

export class DeployError extends Error {
  name = 'DeployError';
}

/**
 * Builds and deploys the three contracts, then fills docs/deployments.json and writes docs/spec.json.
 * It refuses to run over a filled deployments.json, and it stops first if an alias is missing.
 */
export async function deploy({ run = runStellar, reader, log = console.log, deploymentsPath = `${ROOT}docs/deployments.json`, specPath = `${ROOT}docs/spec.json`, partialPath = `${ROOT}docs/deploy.partial.json`, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), fingerprint = () => createHash('sha256').update(readFileSync(wasm(PACKAGES.kernel))).digest('hex') } = {}) {
  const d = JSON.parse(readFileSync(deploymentsPath, 'utf8'));
  if (d.jobs !== null || d.evaluator !== null || d.router !== null) {
    throw new DeployError('docs/deployments.json is already filled. Refusing to deploy over it. To start again with your own keys, follow "Start from empty files" in RUNBOOK.md step 3.');
  }
  const addr = {};
  for (const a of ALIASES) {
    try {
      addr[a] = run(['keys', 'address', a]).stdout.trim();
    } catch {
      throw new DeployError(`alias ${a} is missing. Create it with: stellar keys generate ${a} --network testnet --fund`);
    }
  }
  log('aliases found: ' + ALIASES.join(', '));
  for (const pkg of Object.values(PACKAGES)) {
    log(`building ${pkg}`);
    run(['contract', 'build', '--package', pkg]);
  }
  // Each id is written once the CLI returns it. If the CLI fails after it sent, that contract may be on chain but is not in this file.
  // The file names the network and the sha256 of the built kernel wasm, so ids from another kernel build are never
  // reused. A changed evaluator or router is not noticed: delete the file to deploy those again.
  const here = { network: d.network, kernelWasmSha256: fingerprint() };
  let partial = { ...here, ids: {} };
  if (existsSync(partialPath)) {
    const saved = JSON.parse(readFileSync(partialPath, 'utf8'));
    if (saved.network !== here.network || saved.kernelWasmSha256 !== here.kernelWasmSha256) {
      throw new DeployError(`${partialPath} was written for another network or another build of the kernel. Contracts it names may be orphans. Delete the file to start a fresh deploy.`);
    }
    partial = saved;
    log(`resuming from ${partialPath}: ${Object.keys(partial.ids).join(', ') || 'nothing'} already deployed`);
  }
  const put = (name, pkg, ctor) => {
    if (partial.ids[name]) return partial.ids[name];
    const out = run(['contract', 'deploy', '--wasm', wasm(pkg), '--source-account', ACCOUNTS.admin, '--network', 'testnet', '--', ...ctor]).stdout;
    const id = out.trim().split('\n').reverse().find((l) => /^C[A-Z2-7]{55}$/.test(l.trim()));
    if (!id) throw new DeployError(`could not read the ${name} contract id from the deploy output`);
    log(`${name}: ${id.trim()}`);
    partial.ids[name] = id.trim();
    writeFileSync(partialPath, JSON.stringify(partial, null, 2) + '\n');
    return partial.ids[name];
  };
  const kernel = put('kernel', PACKAGES.kernel, ['--admin', addr['sfo-admin'], '--token', NATIVE_XLM_SAC]);
  const evaluator = put('evaluator', PACKAGES.evaluator, ['--kernel', kernel]);
  const router = put('router', PACKAGES.router, ['--kernel', kernel, '--evaluator', evaluator]);

  const rd = reader ?? createReader({ kernel, evaluator });
  const hashOf = async (id) => {
    for (let i = 0; ; i++) {
      try { return await rd.getWasmHash(id); } catch (e) { if (i >= 5) throw e; await sleep(4000); }
    }
  };
  const spec = specBytes({ policy: 'explain_tx/1', network: 'stellar:testnet', tx_hash: SPEC_TX, source: SOURCE_ALLOWLIST[0] });
  writeFileSync(specPath, new TextDecoder().decode(spec) + '\n');
  const filled = {
    ...d,
    status: 'deployed',
    jobs: kernel, evaluator, router, asset: NATIVE_XLM_SAC,
    payTo: addr['sfo-seller'], buyer: addr['sfo-buyer'], admin: addr['sfo-admin'],
    committee: [addr['sfo-m1'], addr['sfo-m2'], addr['sfo-m3']],
    amount: '10000000', specUri: SPEC_URI, specHash: toHex(keccak256(spec)), expiresIn: '86400',
    kernelWasmHash: await hashOf(kernel), evaluatorWasmHash: await hashOf(evaluator), routerWasmHash: await hashOf(router),
  };
  writeFileSync(deploymentsPath, JSON.stringify(filled, null, 2) + '\n');
  unlinkSync(partialPath);
  log('wrote docs/deployments.json and docs/spec.json. Commit both, then run npm run record-jobs.');
  return filled;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  deploy().catch((e) => { console.error(e.message); process.exit(1); });
}
