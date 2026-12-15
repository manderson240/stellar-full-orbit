import { fileURLToPath } from 'node:url';
import { loadSnapshots, report } from './verify.mjs';

// Replays the recorded jobs from docs/snapshot/ with no key and no network, then checks them.
export function main(argv = process.argv.slice(2)) {
  if (argv.includes('--live')) {
    console.error('--live needs funded keys and deployed contracts. Status: pending deploy.');
    return 2;
  }
  if (!argv.includes('--offline')) {
    console.error('Reading chain state live is not wired yet. Status: pending deploy. Run with --offline.');
    return 2;
  }
  return report(loadSnapshots()) === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main());
