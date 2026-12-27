import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { buildStory, runCheck, sceneHtml, checkHtml, EXPLORER } from '../web/story.mjs';
import { deliverableOf } from '../src/deliverable.mjs';

const url = (f) => new URL(`../${f}`, import.meta.url);
const read = (f) => readFileSync(url(f), 'utf8');
const json = (f) => JSON.parse(read(f));
const page = read('index.html');
const deployments = json('docs/deployments.json');
const recorded = json('docs/snapshot/testnet.json');
const pinned = read('docs/snapshot/testnet.json.keccak256').trim();
const steps = json('docs/steps.json');
const stepsPinned = read('docs/steps.json.keccak256').trim();
const jobs = json('docs/jobs.json').jobs;
const jobOf = (id) => recorded.jobs.find((j) => j.jobId === id);
const stepsOf = (id) => steps.jobs.find((s) => s.jobId === id).steps;
const storyOf = (id) => buildStory({ deployments, job: jobOf(id), steps: stepsOf(id), readOn: steps.readOn });

/** What testnet answers for a job when nothing changed. */
const honest = (j) => ({
  getJob: async () => ({ client: deployments.buyer, provider: deployments.payTo, budget: deployments.amount, state: j.outcome === 'completed' ? 'Completed' : 'Rejected', workHash: j.workHash }),
  getConfig: async () => ({ committee: Array(j.committeeSize).fill('G'), threshold: j.threshold, approvals: j.approvals, rejections: j.rejections }),
});
const check = (over = {}) => runCheck({ snap: recorded, pinned, deployments, steps, stepsPinned, jobId: '2', openReader: async () => honest(jobOf('2')), timeoutMs: 1000, ...over });

test('first screen: it says what the product does and offers exactly one button', () => {
  const intro = page.match(/<section id="intro"[\s\S]*?<\/section>/)[0];
  assert.equal(intro.match(/<button/g).length, 1);
  assert.match(intro, /escrow/i);
  assert.match(intro, /vote/i);
  assert.match(intro, /testnet/i);
  for (const id of ['story', 'check']) assert.match(page, new RegExp(`<section id="${id}"[^>]* hidden`), `${id} waits for the button`);
});

test('limits are on the page: testnet only, no users, no audit, and I ran every side', () => {
  for (const words of [/testnet only/i, /no users/i, /no (security )?audit/i, /ran every side/i]) assert.match(page, words);
});

test('every step shows recorded data and links each of its transactions on the explorer', () => {
  assert.equal(EXPLORER, 'https://testnet.steexp.com/tx/');
  for (const id of ['2', '3']) {
    const story = storyOf(id);
    const linked = story.scenes.flatMap((s) => s.txs.map((t) => t.hash));
    assert.deepEqual([...linked].sort(), steps.jobs.find((s) => s.jobId === id).steps.map((s) => s.tx).sort());
    story.scenes.forEach((s, i) => {
      const html = sceneHtml(s, i, story.scenes.length);
      assert.ok(s.facts.length > 0 && s.txs.length > 0, s.title);
      for (const t of s.txs) assert.ok(html.includes(`href="${EXPLORER}${t.hash}"`));
    });
  }
});

test('the money ends with the seller after two yes votes, and back with the buyer after two no votes', () => {
  const paid = storyOf('2').scenes;
  const refunded = storyOf('3').scenes;
  assert.deepEqual(paid.map((s) => s.coin), ['escrow', 'escrow', 'escrow', 'escrow', 'seller']);
  assert.deepEqual(refunded.map((s) => s.coin), ['escrow', 'escrow', 'escrow', 'escrow', 'buyer']);
  assert.deepEqual(paid.at(-1).seats, ['yes', 'yes', 'empty']);
  assert.deepEqual(refunded.at(-1).seats, ['no', 'no', 'empty']);
});

test('steps.json agrees with jobs.json, the snapshot and the deployment', () => {
  assert.equal(steps.jobs.length, 2);
  for (const { jobId, steps: list } of steps.jobs) {
    const row = jobs.find((j) => j.jobId === jobId);
    const snap = jobOf(jobId);
    const votes = list.filter((s) => s.fn === 'vote');
    assert.deepEqual(list.map((s) => s.fn), ['open', 'approve_committee', 'accept', 'accept', 'submit', 'vote', 'vote', 'finalize']);
    assert.equal(list[0].tx, row.openTx);
    assert.equal(list.at(-1).tx, row.settleTx);
    assert.equal(votes.filter((v) => v.approve).length, snap.approvals);
    assert.equal(votes.filter((v) => !v.approve).length, snap.rejections);
    assert.equal(list.find((s) => s.fn === 'submit').workHash, snap.workHash);
    assert.ok(votes.every((v) => deployments.committee.includes(v.by)));
    const payout = list.at(-1).transfers;
    assert.deepEqual(list[0].transfers, [{ from: deployments.buyer, to: deployments.jobs, stroops: deployments.amount }]);
    assert.deepEqual(payout, [{ from: deployments.jobs, to: snap.outcome === 'completed' ? deployments.payTo : deployments.buyer, stroops: deployments.amount }]);
  }
});

test('check: it matches when testnet holds the recorded values, and the values are shown', async () => {
  for (const jobId of ['2', '3']) {
    const r = await check({ jobId, openReader: async () => honest(jobOf(jobId)) });
    assert.equal(r.verdict, 'match');
    assert.deepEqual(r.rows.map((x) => x.field), ['state', 'workHash', 'committeeSize', 'threshold', 'approvals', 'rejections', 'amount', 'buyer', 'seller']);
    assert.match(checkHtml(r), /matches/i);
  }
});

test('check: a tampered snapshot is a mismatch, even when its hash file was rewritten too', async () => {
  const forged = structuredClone(recorded);
  forged.jobs[0].approvals = 3;
  const one = await check({ snap: forged });
  assert.equal(one.verdict, 'mismatch');
  assert.match(one.problems.join(), /a field was changed/);
  const both = await check({ snap: forged, pinned: deliverableOf(forged) });
  assert.equal(both.problems.length, 1);
  assert.match(both.problems[0], /^steps, votes: 2 yes, 0 no is not the recorded 3 yes, 0 no$/);
  assert.equal(both.verdict, 'mismatch');
  assert.deepEqual(both.rows.filter((r) => !r.ok).map((r) => r.field), ['approvals']);
  assert.match(checkHtml(both), /does not match/i);
});

test('check: a refused call, a failed SDK load and a silent testnet each say nothing was compared', async () => {
  const refused = { getJob: async () => { throw new TypeError('Failed to fetch'); }, getConfig: async () => { throw new TypeError('Failed to fetch'); } };
  const silent = { getJob: () => new Promise(() => {}), getConfig: () => new Promise(() => {}) };
  for (const openReader of [async () => refused, async () => { throw new Error('no sdk'); }, async () => silent]) {
    const r = await check({ openReader, timeoutMs: 20 });
    assert.equal(r.verdict, 'unreachable');
    assert.deepEqual(r.rows, []);
    assert.match(checkHtml(r), /could not (read stellar testnet|load its own stellar code)/i);
    assert.match(checkHtml(r), /recorded copy/i);
    assert.doesNotMatch(checkHtml(r), /everything matches/i);
  }
});

test('check: a tampered snapshot is still reported when testnet cannot be read', async () => {
  const forged = structuredClone(recorded);
  forged.jobs[0].manifest.fee_charged = '1';
  const r = await check({ snap: forged, openReader: async () => { throw new Error('down'); } });
  assert.equal(r.verdict, 'mismatch');
  assert.match(checkHtml(r), /nothing was|could not load/i);
});

test('check: a missing SDK file is not blamed on testnet', async () => {
  const r = await check({ openReader: async () => { throw new Error('the Stellar SDK file did not load'); } });
  assert.match(checkHtml(r), /could not load its own Stellar code/);
  assert.doesNotMatch(checkHtml(r), /Testnet may be down/);
});

test('check: steps that disagree with the recorded job are a mismatch, and the honest steps are not', async () => {
  const edits = {
    'the money locked': (l) => { l[0].transfers[0].stroops = '90000000'; },
    'the money': (l) => { l.at(-1).transfers[0].stroops = '90000000'; },
    'who was paid': (l) => { l.at(-1).transfers[0].to = deployments.buyer; },
    'the fingerprint': (l) => { l.find((s) => s.fn === 'submit').workHash = '0x' + 'ab'.repeat(32); },
    'a vote': (l) => { l.find((s) => s.fn === 'vote').approve = false; },
    'the last transaction': (l) => { l.at(-1).tx = 'ab'.repeat(32); },
  };
  for (const [name, edit] of Object.entries(edits)) {
    const forged = structuredClone(steps);
    edit(forged.jobs.find((s) => s.jobId === '2').steps);
    const r = await check({ steps: forged, stepsPinned: deliverableOf(forged) });
    assert.equal(r.verdict, 'mismatch', name);
    assert.equal(r.problems.length, 1, name);
  }
});

test('check: any changed field of steps.json shows, even one the snapshot does not hold', async () => {
  for (const edit of [(s) => { s.readOn = '2026-12-28'; }, (s) => { s.jobs[0].steps[0].tx = 'ab'.repeat(32); }, (s) => { s.jobs[0].steps[5].by = deployments.buyer; }]) {
    const forged = structuredClone(steps);
    edit(forged);
    const r = await check({ steps: forged });
    assert.equal(r.verdict, 'mismatch');
    assert.match(r.problems.join(), /steps hash: .* a field was changed/);
  }
});

test('check: an amount, buyer or seller rewritten in every file still differs from testnet', async () => {
  const text = (v, from, to) => JSON.parse(JSON.stringify(v).replaceAll(from, to));
  for (const [field, from, to] of [['amount', '"10000000"', '"90000000"'], ['buyer', deployments.buyer, deployments.admin], ['seller', deployments.payTo, deployments.admin]]) {
    const forged = text(steps, from, to);
    const r = await check({ steps: forged, stepsPinned: deliverableOf(forged), deployments: text(deployments, from, to) });
    assert.deepEqual(r.problems, [], field);
    assert.deepEqual(r.rows.filter((x) => !x.ok).map((x) => x.field), [field]);
  }
});

test('the money steps link the payment record on Horizon', () => {
  for (const id of ['2', '3']) {
    const list = stepsOf(id);
    const linked = storyOf(id).scenes.map((s, i) => sceneHtml(s, i, 5).match(/href="https:\/\/horizon-testnet\.stellar\.org\/transactions\/(\w+)\/operations"/)?.[1]);
    assert.deepEqual(linked, [list[0].tx, undefined, undefined, undefined, list.at(-1).tx]);
  }
});

test('page.mjs: a heading above the window is scrolled to, and a check can be pressed again after switching jobs', async () => {
  const made = {};
  let scrolled = 0;
  let headingTop = 50;
  const element = () => ({ dataset: {}, focus() {}, scrollIntoView() { scrolled += 1; }, getBoundingClientRect: () => ({ top: 10 }), querySelectorAll: () => [0, 1, 2].map(() => ({ dataset: {} })), replaceChildren() {}, setAttribute() {}, removeAttribute() {}, cloneNode: element, querySelector: () => ({ ...element(), getBoundingClientRect: () => ({ top: headingTop }) }) });
  const real = globalThis.fetch;
  const shown = [];
  made.result = { ...element(), set innerHTML(v) { shown.push(v); }, get innerHTML() { return shown.at(-1); } };
  globalThis.document = { getElementById: (id) => (made[id] ??= element()) };
  // The kernel id is broken on purpose, so the check ends at once and never reaches the network.
  globalThis.fetch = async (u) => new Response(u.pathname.endsWith('deployments.json') ? JSON.stringify({ ...deployments, jobs: 'none' }) : readFileSync(u));
  try {
    await import('../web/page.mjs');
    made.start.onclick();
    assert.match(made.source.textContent, /27 December 2026/);
    assert.equal(scrolled, 0);
    headingTop = -5;
    made.next.onclick();
    assert.equal(scrolled, 1);
    const first = made['run-check'].onclick();
    assert.match(made.result.innerHTML, /Reading/);
    made.other.onclick();
    assert.equal(made.result.innerHTML, '');
    const second = made['run-check'].onclick();
    assert.match(made.result.innerHTML, /Reading/);
    await Promise.all([first, second]);
    assert.match(made.result.innerHTML, /verdict.*recorded copy of job 3/);
    assert.ok(shown.every((v) => !/job 2/i.test(v)), 'the late answer for job 2 is dropped');
    assert.match(made['check-job'].textContent, /job 3/);
  } finally {
    globalThis.fetch = real;
    delete globalThis.document;
  }
});

test('the page tells when the job ran apart from when I read its transactions', () => {
  assert.equal(storyOf('2').source, 'The job ran on 15 December 2026. I read its transactions from Horizon on 27 December 2026.');
  const other = buildStory({ deployments, job: jobOf('2'), steps: stepsOf('2'), readOn: '1999-01-02' });
  assert.match(other.source, /ran on 15 December 2026\. .* on 2 January 1999\./);
});

test('text from the data files is escaped', () => {
  const s = { title: '<b>x</b>', text: 'a & b', facts: [['k', '<img src=x>']], txs: [] };
  assert.doesNotMatch(sceneHtml(s, 0, 1), /<b>x|<img/);
});

test('the page runs in a browser: no node builtin, no Buffer, and every bare import is in the import map', () => {
  const map = JSON.parse(page.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
  const seen = new Set();
  const walk = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    const src = read(f);
    assert.doesNotMatch(src, /\bBuffer\b|\bprocess\./, f);
    for (const [, spec] of src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)'([^']+)'/g)) {
      assert.ok(!spec.startsWith('node:') && !builtinModules.includes(spec), `${f} imports ${spec}`);
      if (spec.startsWith('.')) walk(new URL(spec, `file:///${f}`).pathname.slice(1));
      else walk((map[spec] ?? assert.fail(`${f} imports ${spec}, which is not mapped`)).replace(/^\.\//, ''));
    }
  };
  walk(page.match(/<script type="module" src="\.\/([^"]+)"/)[1]);
  assert.ok(seen.has('src/rpc.mjs') && seen.has('src/compare.mjs'), 'the page uses the same code as npm run verify');
});

test('the page loads nothing from another site and may call only the testnet RPC, Horizon and faucet', () => {
  const csp = page.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /connect-src 'self' https:\/\/soroban-testnet\.stellar\.org https:\/\/horizon-testnet\.stellar\.org https:\/\/friendbot\.stellar\.org(;|$)/);
  const inline = page.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1];
  assert.ok(csp.includes(`'sha256-${createHash('sha256').update(inline).digest('base64')}'`), 'update the import map hash in the policy');
  for (const [, src] of page.matchAll(/(?:src|<link[^>]*href)="([^"]+)"/g)) {
    assert.match(src, /^\.\//);
    assert.ok(existsSync(url(src)), src);
  }
});

test('the vendored SDK bundle is the file npm installs', () => {
  const v = JSON.parse(read('package.json')).dependencies['@stellar/stellar-sdk'];
  assert.equal(read(`vendor/stellar-sdk-${v}/stellar-sdk.min.js`), read('node_modules/@stellar/stellar-sdk/dist/stellar-sdk.min.js'));
});
