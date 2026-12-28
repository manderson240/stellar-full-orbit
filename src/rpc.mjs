import { rpc, Contract, TransactionBuilder, Account, Networks, scValToNative, nativeToScVal, Address, xdr, BASE_FEE } from '@stellar/stellar-sdk';
import { toHex as hex } from './keccak.mjs';

// Read only access to the public testnet Soroban RPC. It signs nothing and holds no key.
// Reads are simulations from a public account, so they need no funds and no secret.

export const RPC_URL = 'https://soroban-testnet.stellar.org';
const SIM_SOURCE = 'GCLWKHHHGBOYXMTSFBJNGCFEWIQ4NZWAGZR6GPB4NLMSLBYW4UP3N4SQ';

const bits = (mask, list) => list.filter((_, i) => (mask >> i) & 1);
const popcount = (m) => bits(m, Array.from({ length: 32 })).length;
const variant = (v) => (Array.isArray(v) ? v[0] : v);

/** Kernel `Job` as decoded by scValToNative, to the shape the seller, buyer and member read. */
export function mapJob(j) {
  return {
    id: String(j.id),
    state: variant(j.state),
    client: j.client,
    provider: j.provider ?? null,
    evaluator: j.evaluator,
    budget: String(j.budget),
    expiresAt: Number(j.expires_at),
    workHash: j.work_hash ? hex(j.work_hash) : null,
  };
}

/** Evaluator `Config` plus the stored spec bytes. */
export function mapConfig(c, spec) {
  return {
    specHash: hex(c.spec_hash),
    committee: [...c.committee],
    threshold: Number(c.threshold),
    voteWindow: Number(c.vote_window),
    voteStart: Number(c.vote_start),
    committeeApproved: c.committee_approved,
    settled: c.settled,
    accepted: bits(c.accepted_mask, c.committee),
    approvals: popcount(c.approve_mask),
    rejections: popcount(c.reject_mask),
    spec: new Uint8Array(spec),
  };
}

/** @param {{url?:string, kernel?:string, evaluator?:string, server?:object, source?:string, passphrase?:string}} o */
export function createReader({ url = RPC_URL, kernel, evaluator, server = new rpc.Server(url), source = SIM_SOURCE, passphrase = Networks.TESTNET } = {}) {
  async function call(contractId, fn, args = []) {
    const tx = new TransactionBuilder(new Account(source, '0'), { fee: BASE_FEE, networkPassphrase: passphrase })
      .addOperation(new Contract(contractId).call(fn, ...args)).setTimeout(30).build();
    const sim = await server.simulateTransaction(tx);
    if (sim.error) throw new Error(`${fn} on ${contractId} failed: ${sim.error}`);
    return scValToNative(sim.result.retval);
  }
  const u64 = (n) => nativeToScVal(BigInt(n), { type: 'u64' });
  return {
    call,
    /** Ledger close time in seconds of the newest ledger. */
    async now() { return Number((await server.getLatestLedger()).closeTime); },
    async getJob(id) { return mapJob(await call(kernel, 'get_job', [u64(id)])); },
    async getConfig(id) {
      const [c, spec] = await Promise.all([call(evaluator, 'get', [u64(id)]), call(evaluator, 'get_spec', [u64(id)])]);
      return mapConfig(c, spec);
    },
    async ledger() { return (await server.getLatestLedger()).sequence; },
    /**
     * Committee contract events with one of the names, then by topic. `from` is a ledger, or the cursor of an earlier answer.
     * One answer looks through about 10,000 ledgers, some 14 hours, and may be empty. Its cursor is where to go on.
     */
    async getEvents(names, topics, from) {
      const filters = [{ type: 'contract', contractIds: [evaluator], topics: names.map((name) => [xdr.ScVal.scvSymbol(name), ...topics].map((t) => (t === '*' ? t : t.toXDR('base64')))) }];
      const got = await server.getEvents({ filters, ...(typeof from === 'number' ? { startLedger: from } : { cursor: from }) });
      return { cursor: got.cursor, events: got.events.map((e) => ({ name: scValToNative(e.topic[0]), txHash: e.txHash, jobId: String(scValToNative(e.topic[1])), value: scValToNative(e.value) })) };
    },
    /** Jobs whose seller has approved the reviewers since `from`. */
    async getApproved(from) {
      const { cursor, events } = await this.getEvents(['committee_approved'], ['*'], from);
      return { cursor, jobIds: events.map((e) => e.jobId) };
    },
    /** What one reviewer did on one job in the stretch after `from`: the transactions, and the vote. Null for not there. */
    async getSeat(id, member, from) {
      const { cursor, events } = await this.getEvents(['accepted', 'voted'], [u64(id), new Address(member).toScVal()], from);
      const [joined, voted] = ['accepted', 'voted'].map((name) => events.find((e) => e.name === name));
      return { cursor, joined: joined ? { txHash: joined.txHash } : null, voted: voted ? { txHash: voted.txHash, approve: voted.value.approve } : null };
    },
    async getToken(contractId) { return call(contractId, 'get_token'); },
    /** Wasm hash of a deployed contract, 0x and 64 hex digits. Throws for a built in asset contract. */
    async getWasmHash(contractId) {
      const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
        contract: new Address(contractId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.fromName('persistent'),
      }));
      const { entries } = await server.getLedgerEntries(key);
      if (!entries.length) throw new Error(`no contract instance for ${contractId}`);
      const exec = entries[0].val.value.val.value.executable;
      if (exec.type !== 'contractExecutableWasm') throw new Error(`${contractId} is not a wasm contract`);
      return hex(exec.wasmHash.value);
    },
  };
}
