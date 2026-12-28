import { readFileSync, mkdtempSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StrKey } from '@stellar/stellar-sdk';
import { buildTerms } from '../src/terms.mjs';
import { specBytes, SOURCE_ALLOWLIST } from '../src/policy.mjs';

export const acct = (n) => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, n));
export const ctr = (n) => StrKey.encodeContract(Buffer.alloc(32, n));
export const fixtureTxs = JSON.parse(readFileSync(new URL('./fixtures/horizon-testnet-txs.json', import.meta.url))).txs;

export const IDS = {
  payTo: acct(1), kernel: ctr(2), evaluator: ctr(3), asset: ctr(9),
  committee: [acct(4), acct(5), acct(6)], specHash: '0x' + 'ab'.repeat(32),
};
export const NOW = 1_000_000;
export const WINDOW = 3600;
export const AMOUNT = '50000000';

export const termsFor = (over = {}) =>
  buildTerms({
    network: 'stellar:testnet', amount: AMOUNT, payTo: IDS.payTo, jobs: IDS.kernel, evaluator: IDS.evaluator,
    specUri: 'https://seller.example/spec.json', specHash: IDS.specHash, committee: IDS.committee,
    threshold: 2, voteWindow: WINDOW, expiresIn: 86400, asset: IDS.asset, ...over,
  });

export const specFor = (tx, over = {}) =>
  specBytes({ policy: 'explain_tx/1', network: 'stellar:testnet', tx_hash: tx.hash, source: SOURCE_ALLOWLIST[0], ...over });

/** An in-memory stand in for the kernel and evaluator reads and writes. It is a test double, not the contracts. */
export class FakeChain {
  constructor({ tx = fixtureTxs[0], jobOver = {}, cfgOver = {}, now = NOW, evaluator = IDS.evaluator } = {}) {
    this.t = now;
    this.evaluator = evaluator;
    this.log = [];
    this.token = IDS.asset;
    this.wasm = { [IDS.kernel]: 'k'.repeat(64), [IDS.evaluator]: 'e'.repeat(64) };
    this.job = { id: '1', state: 'Funded', provider: IDS.payTo, evaluator: IDS.evaluator, budget: AMOUNT,
      expiresAt: now + 86400, workHash: null, ...jobOver };
    this.cfg = { specHash: IDS.specHash, threshold: 2, committee: IDS.committee, voteWindow: WINDOW, voteStart: 0,
      spec: specFor(tx), accepted: [], ...cfgOver };
    this.votes = [];
  }
  async now() { return this.t; }
  async getJob() { return { ...this.job }; }
  async getConfig() { return { ...this.cfg }; }
  async getToken() { return this.token; }
  async getWasmHash(c) { return this.wasm[c]; }
  async approveCommittee() { this.log.push('approveCommittee'); }
  async waitAccepted() { this.log.push('waitAccepted'); }
  async accept(_id, m) { this.log.push(`accept ${m}`); this.cfg.accepted = [...this.cfg.accepted, m]; }
  async submit(_id, h) { this.log.push('submit'); this.job.state = 'Submitted'; this.job.workHash = h; return { txHash: 'submit-tx' }; }
  async decline() { this.log.push('decline'); this.job.state = 'Rejected'; return { txHash: 'decline-tx' }; }
  async vote(_id, m, approve, deliverable) {
    this.log.push(`vote ${approve}`);
    if (this.t >= this.job.expiresAt) throw new Error('Error(Contract, #18) Expired');
    this.votes.push({ m, approve, deliverable });
    if (approve) this.cfg.approvals = (this.cfg.approvals ?? 0) + 1;
    else this.cfg.rejections = (this.cfg.rejections ?? 0) + 1;
    if (!this.cfg.voteStart) this.cfg.voteStart = this.t;
  }
  // Added for the recorder: the open, finalize and refund paths, a simplified model of the contract rules.
  async sleep(ms) { this.t += Math.ceil(ms / 1000); }
  async open({ budget, expiresAt, specHash, spec, committee, threshold, voteWindow, provider }) {
    this.log.push('open');
    this.job = { id: '1', state: 'Funded', provider, evaluator: this.evaluator, budget, expiresAt, workHash: null };
    this.cfg = { specHash, threshold, committee, voteWindow, voteStart: 0, spec, accepted: [], approvals: 0, rejections: 0, settled: false };
    this.votes = [];
    return { jobId: '1', txHash: 'open-tx' };
  }
  async finalize() {
    this.log.push('finalize');
    if (this.job.state !== 'Submitted') throw new Error('Error(Contract, #3) BadState');
    if (this.cfg.settled) throw new Error('Error(Contract, #20) Settled');
    const { approvals, rejections, committee, threshold } = this.cfg;
    if (approvals >= threshold) this.job.state = 'Completed';
    else if (rejections > committee.length - threshold) this.job.state = 'Rejected';
    else if (this.cfg.voteStart !== 0 && this.t > this.cfg.voteStart + this.cfg.voteWindow) this.job.state = 'Rejected';
    else throw new Error('Error(Contract, #19) NotDecided');
    this.cfg.settled = true;
    return { txHash: 'finalize-tx' };
  }
  async claimRefund() {
    this.log.push('claimRefund');
    if (this.t < this.job.expiresAt || !['Funded', 'Submitted'].includes(this.job.state)) throw new Error('refund refused');
    this.job.state = 'Expired';
    return { txHash: 'refund-tx' };
  }
}

const SCAN = 20; // ledgers one event answer looks through. The real one takes about 10,000

/**
 * Several jobs on one chain, each in a FakeChain, for two pages that work on them at the same time.
 * It refuses what the evaluator refuses, and its events are read in stretches from a ledger or a cursor.
 * `job`, `cfg`, `votes` and `log` are those of the newest job.
 */
export class JobChain {
  jobs = new Map();
  seq = 100;
  events = [];
  finalized = [];
  get last() { return [...this.jobs.values()].at(-1); }
  get job() { return this.last.job; }
  get cfg() { return this.last.cfg; }
  get votes() { return this.last.votes; }
  #did(name, id, member, more = {}) {
    const txHash = String(++this.seq).padStart(64, '0');
    if (name) this.events.push({ ledger: this.seq, name, id: String(id), member, txHash, ...more });
    return { txHash };
  }
  #must(ok, code, name) { if (!ok) throw new Error(`Error(Contract, #${code}) ${name}`); }
  #open(id) {
    const c = this.jobs.get(String(id));
    this.#must(!c.cfg.settled, 20, 'Settled');
    return c;
  }
  async now() { return NOW; }
  async ledger() { return this.seq; }
  async getJob(id) { return this.jobs.get(String(id)).getJob(); }
  async getConfig(id) { return this.jobs.get(String(id)).getConfig(); }
  async open(o) {
    const c = new FakeChain();
    await c.open(o);
    const jobId = String(this.jobs.size + 1);
    this.jobs.set(jobId, c);
    return { ...this.#did(), jobId };
  }
  async approveCommittee(id) { return this.#did('committee_approved', id); }
  async accept(id, m) {
    const c = this.#open(id);
    this.#must(c.cfg.committee.includes(m), 11, 'NotMember');
    this.#must(this.events.some((e) => e.name === 'committee_approved' && e.id === String(id)), 13, 'CommitteeNotApproved');
    this.#must(!c.cfg.accepted.includes(m), 14, 'AlreadyAccepted');
    await c.accept(id, m);
    return this.#did('accepted', id, m);
  }
  async submit(id, h) { await this.jobs.get(id).submit(id, h); return this.#did(); }
  async vote(id, m, approve, deliverable, evidence) {
    const c = this.#open(id);
    this.#must(c.job.state === 'Submitted', 3, 'BadState');
    this.#must(c.cfg.accepted.includes(m), 12, 'NotAccepted');
    this.#must(!c.votes.some((v) => v.m === m), 15, 'AlreadyVoted');
    this.#must(deliverable === c.job.workHash || (!approve && /^0x0+$/.test(deliverable)), 16, 'WrongDeliverable');
    await c.vote(id, m, approve, deliverable);
    c.votes.at(-1).evidence = evidence;
    return this.#did('voted', id, m, { approve });
  }
  async finalize(id) { await this.#open(id).finalize(); this.finalized.push(id); return this.#did(); }
  #read(from) {
    const start = typeof from === 'number' ? from : Number(/^at (\d+)$/.exec(from)?.[1] ?? NaN);
    if (!(start >= 0)) throw new Error(`startLedger must be positive, got ${from}`);
    if (typeof from === 'number' && from > this.seq) throw new Error('startLedger must be within the ledger range');
    const end = Math.min(start + SCAN, this.seq + 1);
    return { cursor: `at ${end}`, events: this.events.filter((e) => e.ledger >= start && e.ledger < end) };
  }
  async getApproved(from) {
    const { cursor, events } = this.#read(from);
    return { cursor, jobIds: events.filter((e) => e.name === 'committee_approved').map((e) => e.id) };
  }
  async getSeat(id, member, from) {
    const { cursor, events } = this.#read(from);
    const mine = (name) => events.find((e) => e.name === name && e.id === String(id) && e.member === member) ?? null;
    return { cursor, joined: mine('accepted'), voted: mine('voted') };
  }
}

/** The pending deployments file as committed at the start, for tests that need an undeployed state. */
export const PENDING = new URL('./fixtures/deployments.pending.json', import.meta.url);

/** A temp snapshot dir holding only the shipped fixture, so the tests that use it do not depend on the recorded snapshot in docs/. */
export function fixtureSnapDir() {
  const dir = mkdtempSync(join(tmpdir(), 'snap-'));
  copyFileSync(new URL('../docs/snapshot/fixture.json', import.meta.url), join(dir, 'fixture.json'));
  return dir;
}
