import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIRS = [['contracts/evaluator/src', '.rs'], ['contracts/router/src', '.rs'], ['src', '.mjs'], ['test', '.mjs'], ['web', '.css'], ['web', '.mjs']];

/** Lines per file for the code written here. vendor/ is not counted. */
export function countLines() {
  const rows = [];
  for (const [dir, ext] of DIRS) {
    const abs = join(ROOT, dir);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs).filter((x) => x.endsWith(ext)).sort()) {
      rows.push([`${dir}/${f}`, readFileSync(join(abs, f), 'utf8').split('\n').length - 1]);
    }
  }
  rows.push(['index.html', readFileSync(join(ROOT, 'index.html'), 'utf8').split('\n').length - 1]);
  return rows;
}

export const table = (rows) =>
  ['| File | Lines |', '| --- | --- |', ...rows.map(([f, n]) => `| ${f} | ${n} |`), `| total | ${rows.reduce((a, [, n]) => a + n, 0)} |`].join('\n');

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(table(countLines()));
