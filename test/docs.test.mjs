import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { countLines, table } from '../src/loc.mjs';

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
  for (const h of ['For judges', 'Quickstart', 'How to run', 'How it works', 'Conformance', 'Spec limits on Stellar', 'Real vs mock',
    'Limits', 'Prior art', 'Market fit', 'Tests', 'Integrity checklist', 'License']) {
    assert.match(md, new RegExp(`^## ${h}$`, 'm'), h);
  }
});

test('no on chain id or hash is written in the docs while deployment is pending', () => {
  for (const f of ['README.md', 'AGENTS.md'].filter((x) => existsSync(new URL(`../${x}`, import.meta.url)))) {
    const md = read(f);
    assert.doesNotMatch(md, /\bC[A-Z2-7]{55}\b/, `${f} holds a contract id`);
    assert.doesNotMatch(md, /\bG[A-Z2-7]{55}\b/, `${f} holds an account id`);
  }
});
