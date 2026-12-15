import { readFileSync } from 'node:fs';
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
  constructor({ tx = fixtureTxs[0], jobOver = {}, cfgOver = {}, now = NOW } = {}) {
    this.t = now;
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
  async submit(_id, h) { this.log.push('submit'); this.job.state = 'Submitted'; this.job.workHash = h; }
  async decline() { this.log.push('decline'); this.job.state = 'Rejected'; }
  async vote(_id, m, approve, deliverable) {
    this.log.push(`vote ${approve}`);
    this.votes.push({ m, approve, deliverable });
    if (!this.cfg.voteStart) this.cfg.voteStart = this.t;
  }
}
