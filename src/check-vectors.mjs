import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkEvidence } from './evidence.mjs';

const DIR = fileURLToPath(new URL('../vendor/arl-evidence-v0.2.0/', import.meta.url));
export const PIN = 'cb57bd0f70a3fc74dc52159e69ab0d191877dbc411e12ccc90ece952d1525a2f';
// These three need the arbiter ruling of the dispute layer, which this build does not have.
export const OUT_OF_SCOPE = ['reexec-overturned', 'overturned-without-ruling', 'ruling-flag-mismatch'];

export function loadVectors() {
  const raw = readFileSync(DIR + 'vectors.json');
  const sha = createHash('sha256').update(raw).digest('hex');
  return { sha, vectors: JSON.parse(raw) };
}

/** Runs every vector. Returns one row per vector: { name, status: 'pass'|'FAIL'|'out of scope', detail }. */
export function runVectors(vectors) {
  const rows = [];
  for (const v of vectors.valid) {
    if (OUT_OF_SCOPE.includes(v.name)) { rows.push({ name: v.name, status: 'out of scope', detail: 'needs the arbiter ruling' }); continue; }
    try {
      const got = checkEvidence(v.evidence);
      const ok = JSON.stringify(got) === JSON.stringify(v.result);
      rows.push({ name: v.name, status: ok ? 'pass' : 'FAIL', detail: ok ? 'valid bundle accepted' : `got ${JSON.stringify(got)}` });
    } catch (e) {
      rows.push({ name: v.name, status: 'FAIL', detail: `refused a valid bundle: ${e.message}` });
    }
  }
  for (const v of vectors.invalid) {
    if (OUT_OF_SCOPE.includes(v.name)) { rows.push({ name: v.name, status: 'out of scope', detail: 'needs the arbiter ruling' }); continue; }
    try {
      checkEvidence(v.evidence);
      rows.push({ name: v.name, status: 'FAIL', detail: 'accepted an invalid bundle' });
    } catch (e) {
      const ok = e.message.includes(v.error);
      rows.push({ name: v.name, status: ok ? 'pass' : 'FAIL', detail: ok ? `refused: ${v.error}` : `refused for another reason: ${e.message}` });
    }
  }
  return rows;
}

export function main() {
  const { sha, vectors } = loadVectors();
  const pinned = sha === PIN;
  console.log(`vectors.json sha256 ${sha} ${pinned ? 'matches the pin (arlcoin.io 3ce324e948)' : `DOES NOT MATCH the pin ${PIN}`}`);
  console.log(`Apache-2.0 notice: ${existsSync(DIR + 'LICENSE') ? 'present (vendor/arl-evidence-v0.2.0/LICENSE)' : 'MISSING'}`);
  const rows = runVectors(vectors);
  for (const r of rows) console.log(`${r.status.padEnd(12)} ${r.name.padEnd(36)} ${r.detail}`);
  const pass = rows.filter((r) => r.status === 'pass').length;
  const skipped = rows.filter((r) => r.status === 'out of scope').map((r) => r.name);
  const failed = rows.filter((r) => r.status === 'FAIL').length;
  console.log(`${pass} of ${rows.length} upstream vectors pass, out of scope: ${skipped.join(', ')}`);
  console.log('Settlement binding and committee decision checks are ported. Document schema checks (parseTask, parseProof, parsePolicy) are not.');
  process.exit(pinned && failed === 0 && pass + skipped.length === rows.length ? 0 : 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
