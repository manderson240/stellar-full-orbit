import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { buildTerms, parseTerms, parseEntry, TermsError } from '../src/terms.mjs';

const acct = (n) => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, n));
const ctr = (n) => StrKey.encodeContract(Buffer.alloc(32, n));
const base = () => ({
  network: 'stellar:testnet', amount: 50000000, payTo: acct(1), jobs: ctr(2), evaluator: ctr(3),
  specUri: 'https://seller.example/spec.json', specHash: '0x' + 'ab'.repeat(32),
  committee: [acct(4), acct(5), acct(6)], threshold: 2, voteWindow: 3600, expiresIn: 86400, asset: ctr(9),
});

test('builds terms with every v0.2.0 field under the spec names', () => {
  const body = buildTerms(base());
  const e = body.accepts[0];
  assert.equal(body.x402Version, 2);
  assert.deepEqual(Object.keys(e), ['scheme', 'network', 'amount', 'payTo', 'extra']);
  assert.deepEqual(Object.keys(e.extra), ['jobs', 'evaluator', 'specUri', 'specHash', 'committee', 'threshold',
    'voteWindow', 'challengeWindow', 'bond', 'expiresIn', 'asset', 'profile']);
  assert.equal(e.scheme, 'arl-escrow');
  assert.equal(e.amount, '50000000');
  assert.equal(e.extra.challengeWindow, '0');
  assert.equal(e.extra.bond, '0');
  assert.equal(e.extra.profile, 'stellar/1');
});

test('terms round trip through JSON and the parser', () => {
  const body = buildTerms(base());
  assert.deepEqual(parseTerms(JSON.parse(JSON.stringify(body))), body.accepts[0]);
});

test('a spec client that ignores asset and profile still reads a valid entry', () => {
  const e = buildTerms(base()).accepts[0];
  delete e.extra.asset; delete e.extra.profile;
  assert.doesNotThrow(() => parseEntry(e));
});

const refuses = (mutate, field) => {
  const body = buildTerms(base());
  mutate(body.accepts[0]);
  assert.throws(() => parseTerms(body), (e) => e instanceof TermsError && e.field === field, field);
};

test('refuses each bad field and names it', () => {
  refuses((e) => { e.scheme = 'exact'; }, 'accepts');
  refuses((e) => { e.network = 'testnet'; }, 'network');
  refuses((e) => { e.amount = '0'; }, 'amount');
  refuses((e) => { e.amount = '1.5'; }, 'amount');
  refuses((e) => { e.payTo = '0x1234'; }, 'payTo');
  refuses((e) => { e.extra.jobs = acct(1); }, 'extra.jobs');
  refuses((e) => { e.extra.evaluator = 'C123'; }, 'extra.evaluator');
  refuses((e) => { e.extra.specUri = ''; }, 'extra.specUri');
  refuses((e) => { e.extra.specHash = '0xAB'; }, 'extra.specHash');
  refuses((e) => { e.extra.committee = e.extra.committee.slice(0, 2); }, 'extra.committee');
  refuses((e) => { e.extra.committee[2] = e.extra.committee[0]; }, 'extra.committee');
  refuses((e) => { e.extra.threshold = 3; }, 'extra.threshold');
  refuses((e) => { e.extra.threshold = 0; }, 'extra.threshold');
  refuses((e) => { e.extra.voteWindow = 3600; }, 'extra.voteWindow');
  refuses((e) => { e.extra.voteWindow = '0'; }, 'extra.voteWindow');
  refuses((e) => { e.extra.challengeWindow = '-1'; }, 'extra.challengeWindow');
  refuses((e) => { e.extra.bond = undefined; }, 'extra.bond');
  refuses((e) => { e.extra.expiresIn = '0'; }, 'extra.expiresIn');
  refuses((e) => { e.extra.asset = 'USDC'; }, 'extra.asset');
  refuses((e) => { e.extra.profile = 'other/9'; }, 'extra.profile');
});

test('refuses a body that is not x402 version 2 or has no arl-escrow entry', () => {
  assert.throws(() => parseTerms({ x402Version: 1, accepts: [] }), TermsError);
  assert.throws(() => parseTerms({ x402Version: 2, accepts: [{ scheme: 'exact' }] }), TermsError);
  assert.throws(() => parseTerms(null), TermsError);
});

test('buildTerms refuses to emit terms that its own parser would refuse', () => {
  assert.throws(() => buildTerms({ ...base(), threshold: 3 }), TermsError);
  assert.throws(() => buildTerms({ ...base(), payTo: Keypair.random().secret() }), TermsError);
});
