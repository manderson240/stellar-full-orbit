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
  // Added for the reviewer in another browser: the event reads, from what happened above.
  async ledger() { return 100; }
  async getApproved(from) { // a number is a ledger to start from, a string is the cursor of the last answer
    const upTo = this.log.length;
    return { cursor: `at ${upTo}`, jobIds: this.log.slice(typeof from === 'string' ? Number(from.slice(3)) : 0).filter((l) => l === 'approveCommittee').map(() => '1') };
  }
  async getSeat(_id, member) {
    const vote = this.votes.find((v) => v.m === member);
    return { joined: this.cfg.accepted.includes(member) ? { txHash: 'a'.repeat(64) } : null, voted: vote ? { txHash: 'b'.repeat(64), approve: vote.approve } : null };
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

/** The pending deployments file as committed at the start, for tests that need an undeployed state. */
export const PENDING = new URL('./fixtures/deployments.pending.json', import.meta.url);

/** A temp snapshot dir holding only the shipped fixture, so the tests that use it do not depend on the recorded snapshot in docs/. */
export function fixtureSnapDir() {
  const dir = mkdtempSync(join(tmpdir(), 'snap-'));
  copyFileSync(new URL('../docs/snapshot/fixture.json', import.meta.url), join(dir, 'fixture.json'));
  return dir;
}
