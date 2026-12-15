import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildTerms } from './terms.mjs';

const DEFAULT = fileURLToPath(new URL('../docs/deployments.json', import.meta.url));

/** Prints the 402 body the seller serves, from docs/deployments.json. Refuses while any value is unset. */
export function main(path = DEFAULT, out = console.log, err = console.error) {
  const cfg = JSON.parse(readFileSync(path, 'utf8'));
  const missing = Object.entries(cfg).filter(([, v]) => v === null).map(([k]) => k);
  if (missing.length) {
    err(`pending deploy: no value recorded for ${missing.join(', ')}`);
    return 1;
  }
  out(JSON.stringify(buildTerms(cfg), null, 2));
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main());
