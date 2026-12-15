import { fileURLToPath } from 'node:url';
import { main as verify } from './verify.mjs';

// Replays the recorded jobs from docs/snapshot/ and checks them. With no --offline it also reads the
// kernel on testnet. It takes the same flags and gives the same exit codes as verify.
export const main = (argv = process.argv.slice(2), deps) => verify(argv, deps);

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main());
