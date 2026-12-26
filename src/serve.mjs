import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildTerms } from './terms.mjs';
import { createSeller } from './seller.mjs';
import { fetchTx } from './horizon.mjs';
import { createReader } from './rpc.mjs';
import { createCli, ACCOUNTS } from './cli.mjs';
import { createChain } from './chain.mjs';

export const DEPLOYMENTS = fileURLToPath(new URL('../docs/deployments.json', import.meta.url));

/** The live chain object for a filled docs/deployments.json: RPC reads, CLI writes. */
export function liveChain(d, { run } = {}) {
  const cli = createCli({ run, kernel: d.jobs, evaluator: d.evaluator, router: d.router, accounts: ACCOUNTS });
  cli.load();
  const reader = createReader({ kernel: d.jobs, evaluator: d.evaluator });
  return { chain: createChain({ reader, cli }), cli, reader };
}

/** Starts the seller on `port`. Returns the http server. */
export function serve(d, { port = 8402, run } = {}) {
  const { chain } = liveChain(d, { run });
  const seller = createSeller({ terms: buildTerms(d), chain, fetchTx });
  return Object.assign(seller.app.listen(port), { seller });
}

export function main(path = DEPLOYMENTS, log = console.log, err = console.error) {
  const d = JSON.parse(readFileSync(path, 'utf8'));
  const missing = Object.entries(d).filter(([, v]) => v === null).map(([k]) => k);
  if (missing.length) {
    err(`pending deploy: no value recorded for ${missing.join(', ')}. Run npm run deploy first.`);
    return 1;
  }
  const port = Number(process.env.PORT ?? 8402);
  try {
    serve(d, { port });
  } catch (e) {
    err(`The seller needs its keys to start: ${e.message.split('\n')[0]}. See RUNBOOK.md for the key aliases. \`npm run demo\` needs no keys.`);
    return 1;
  }
  log(`seller listening on http://127.0.0.1:${port}/explain (no X-ARL-Job header answers 402 with the terms)`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
