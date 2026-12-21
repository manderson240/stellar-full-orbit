import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { countLines, table } from '../src/loc.mjs';
import { PIN } from '../src/check-vectors.mjs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const section = (md, heading) => {
  const m = md.match(new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm'));
  assert.ok(m, `${heading} section missing`);
  return m[1].trim();
};

// The gate refuses a tracked AGENTS.md, so it may exist only as an untracked local file.
// The test always runs: with AGENTS.md absent it still checks the README section exists.
test('How to run is in README.md and identical in AGENTS.md when that file is present', () => {
  const a = section(read('README.md'), 'How to run');
  assert.ok(a.length > 100);
  if (existsSync(new URL('../AGENTS.md', import.meta.url))) assert.equal(a, section(read('AGENTS.md'), 'How to run'));
});

test('the README line count table equals the real count, vendor excluded', () => {
  const rows = countLines();
  assert.ok(rows.every(([f]) => !f.startsWith('vendor')));
  assert.ok(read('README.md').includes(table(rows)), 'run `npm run loc` and paste the table');
});

test('README has the headings the gate and the acceptance checklist read', () => {
  const md = read('README.md');
  for (const h of ['Evidence by criterion', 'Quickstart', 'How to run', 'How it works', 'Conformance', 'Spec limits on Stellar', 'Real vs mock',
    'Limits', 'Prior art', 'Market fit', 'Tests', 'Integrity checklist', 'Prior work', 'License']) {
    assert.match(md, new RegExp(`^## ${h}$`, 'm'), h);
  }
});

test('every on chain id or hash in the docs is one recorded in docs/, and each contract id is written down', () => {
  const docs = ['README.md', 'BUIDL_SUBMISSION.md', 'RUNBOOK.md', 'AGENTS.md'].filter((x) => existsSync(new URL(`../${x}`, import.meta.url)));
  const found = (t) => new Set([...t.matchAll(/\b[CG][A-Z2-7]{55}\b|\b[0-9a-f]{64}\b/g)].map((m) => m[0]));
  const known = found(['deployments.json', 'jobs.json', 'spec.json', 'snapshot/testnet.json', 'serve-check.json'].map((f) => read(`docs/${f}`)).join('\n').replace(/0x/g, ''));
  known.add(PIN);
  for (const f of docs) for (const id of found(read(f))) assert.ok(known.has(id), `${f} holds ${id}, which is in no recorded file`);
  const d = JSON.parse(read('docs/deployments.json'));
  if (d.jobs !== null) for (const id of [d.jobs, d.evaluator, d.router]) assert.ok(read('README.md').includes(id), `README lacks ${id}`);
});
