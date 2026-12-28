import { Address, BASE_FEE, Contract, Keypair, Networks, Operation, StrKey, TransactionBuilder, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { fromHex, toHex } from './keccak.mjs';

// Throwaway testnet accounts that sign and send from a page or from Node. It has the write methods
// of cli.mjs under the same names. Keys are made here, stay in memory and are never printed, stored
// or sent. The passphrase is fixed to testnet, so nothing signed here is valid on mainnet.

const PASSPHRASE = Networks.TESTNET;
const SECONDS = 60; // a transaction in no ledger by then can never land, so sending it again is safe
const SILENCE = 45_000; // milliseconds without any answer before the caller is told
const LONGEST = 20_000; // one read cannot take longer, so the rest of a gap is a paused tab and not silence
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export class WalletError extends Error {
  name = 'WalletError';
}

const u64 = (n) => nativeToScVal(BigInt(n), { type: 'u64' });
const u32 = (n) => nativeToScVal(Number(n), { type: 'u32' });
const i128 = (n) => nativeToScVal(BigInt(n), { type: 'i128' });
const text = (s) => nativeToScVal(s, { type: 'string' });
const bytes = (b) => nativeToScVal(b, { type: 'bytes' });
const hash = (h) => bytes(fromHex(h));
const addr = (a) => new Address(a).toScVal();

/** Sends for any of the accounts made here. */
function createSender({ server, sleep = pause, clock = Date.now, pollMs = 1000, retryMs = 3000, tries = 5 }) {
  const unknown = new Map(); // by account: the last transaction whose answer never came, and what it does

  /** The answer for one sent transaction, or null once the ledger clock says it can no longer land. */
  async function landed(txHash, maxTime) {
    for (let i = 0, silent = 0; i < 180 && silent < SILENCE; i++) {
      const from = clock();
      try {
        const got = await server.getTransaction(txHash);
        if (got.status !== 'NOT_FOUND') return got;
        if (Number(got.latestLedgerCloseTime) > maxTime) return null;
        silent = 0;
      } catch {
        // A failed read is not an answer, so ask again.
      }
      await sleep(pollMs);
      silent += Math.min(clock() - from, LONGEST);
    }
    throw Object.assign(new WalletError(`testnet stopped answering, so transaction ${txHash} is unknown`), { unknown: true });
  }

  /**
   * Simulates, signs, sends and waits, and does it all again if that did not work. Two causes are
   * normal: the node read has not caught up with the last transaction yet, or two visitors opened a
   * job in the same ledger, and the second simulation named a job id that is now taken.
   */
  async function send(who, operations, { contractCall = true, what = operations.map((op) => op.toXDR('base64')).join() } = {}) {
    let last;
    const id = who.publicKey();
    const wait = async (txHash, maxTime) => {
      unknown.set(id, [txHash, maxTime, what]);
      const got = await landed(txHash, maxTime); // throws while the answer is still unknown
      unknown.delete(id);
      return got;
    };
    const done = (txHash, got) => ({ txHash, out: got.returnValue ? scValToNative(got.returnValue) : null });
    // After an unknown answer: that transaction may have landed, so look before sending another. Only the same call may take its result.
    if (unknown.has(id)) {
      const [txHash, maxTime, before] = unknown.get(id);
      const got = await landed(txHash, maxTime);
      unknown.delete(id);
      if (got?.status === 'SUCCESS' && before === what) return done(txHash, got);
    }
    for (let i = 0; i < tries; i++) {
      if (i > 0) await sleep(retryMs);
      let tx;
      let maxTime;
      try {
        const [account, ledger] = await Promise.all([server.getAccount(id), server.getLatestLedger()]);
        maxTime = Number(ledger.closeTime) + SECONDS; // the ledger's clock, because the visitor's may be wrong
        const draft = new TransactionBuilder(account, { fee: String(Number(BASE_FEE) * 100), networkPassphrase: PASSPHRASE, timebounds: { minTime: 0, maxTime } });
        for (const op of operations) draft.addOperation(op);
        tx = draft.build();
        if (contractCall) tx = await server.prepareTransaction(tx);
      } catch (e) {
        last = String(e?.message ?? e);
        continue;
      }
      tx.sign(who);
      const txHash = toHex(tx.hash()).slice(2);
      const sent = await server.sendTransaction(tx).catch(() => null); // no answer: it may still have arrived, so look for it
      if (sent?.status === 'ERROR' || sent?.status === 'TRY_AGAIN_LATER') { last = `testnet answered ${sent.status}`; continue; }
      const got = await wait(txHash, maxTime);
      if (got?.status === 'SUCCESS') return done(txHash, got);
      last = got ? `transaction ${txHash} failed on chain` : `transaction ${txHash} was not included`;
    }
    throw new WalletError(`${last} (${tries} tries)`);
  }
  return { send, call: (who, contract, fn, args) => send(who, [new Contract(contract).call(fn, ...args)]) };
}

const acceptArgs = (id, member) => [u64(id), addr(member)];
const voteArgs = (id, member, approve, deliverable, evidence) => [u64(id), addr(member), xdr.ScVal.scvBool(approve), hash(deliverable), hash(evidence)];

/** One reviewer with a key of their own, for a page that takes part in a job someone else opens. */
export function createReviewer({ server, evaluator, ...timing }) {
  const key = Keypair.random();
  const { call } = createSender({ server, ...timing });
  const address = key.publicKey();
  return {
    address,
    accept: (id) => call(key, evaluator, 'accept', acceptArgs(id, address)),
    vote: (id, approve, deliverable, evidence) => call(key, evaluator, 'vote', voteArgs(id, address, approve, deliverable, evidence)),
  };
}

/**
 * @param {{server:object, kernel:string, evaluator:string, router:string, guest?:string|null}} o server is an rpc.Server.
 * `guest` is the address of a reviewer whose key is somewhere else. They get the first seat.
 */
export function createWallet({ server, kernel, evaluator, router, guest = null, ...timing }) {
  const { sleep = pause, retryMs = 3000 } = timing;
  if (guest && !StrKey.isValidEd25519PublicKey(guest)) throw new WalletError('The reviewer link has a typing error. Ask for the link again.');
  const [buyer, seller, ...reviewers] = Array.from({ length: guest ? 4 : 5 }, () => Keypair.random());
  const byId = new Map([buyer, seller, ...reviewers].map((k) => [k.publicKey(), k]));
  const { send, call } = createSender({ server, ...timing });
  const committee = [...(guest ? [guest] : []), ...reviewers.map((k) => k.publicKey())];
  const signer = (id) => byId.get(id) ?? (() => { throw new WalletError(`no key for ${id}`); })();

  return {
    buyer: buyer.publicKey(),
    seller: seller.publicKey(),
    committee,
    guest,
    /** Friendbot gives the buyer free testnet XLM, then the buyer opens the other accounts in one transaction. */
    async fund(startingBalance = '500') {
      // Asked first, because the SDK reports a dead server as an account that was not found.
      const up = () => server.getLatestLedger();
      await up().catch(() => sleep(retryMs).then(up)).catch((e) => { throw new WalletError(`the testnet server did not answer: ${e.message}`); });
      // The SDK looks the funding up once, at once, so it can report a miss for money that did arrive. What counts is whether the buyer can pay.
      const refused = await server.fundAddress(buyer.publicKey()).then(() => null, (e) => e);
      // A reviewer from an earlier job already has an account, and opening it twice would fail.
      const known = guest && await server.getAccount(guest).then(() => true, () => false);
      const accounts = [seller.publicKey(), ...committee].filter((id) => !(known && id === guest)).map((destination) => Operation.createAccount({ destination, startingBalance }));
      return send(buyer, accounts, { contractCall: false, what: 'fund' }).catch((e) => { throw refused && /account not found/i.test(e.message) ? new WalletError(`the testnet faucet gave no money: ${refused.message}`) : e; });
    },
    async open({ client, provider, budget, expiresAt, taskHash, specUri, spec, specHash, committee, threshold, voteWindow }) {
      const r = await call(signer(client), router, 'open', [
        addr(client), addr(provider), i128(budget), u64(expiresAt), hash(taskHash), text(specUri), bytes(spec), hash(specHash),
        xdr.ScVal.scvVec(committee.map(addr)), u32(threshold), u64(voteWindow),
      ]);
      return { ...r, jobId: String(r.out) }; // from the landed transaction. The simulated id may have gone to someone else
    },
    approveCommittee: (id) => call(seller, evaluator, 'approve_committee', [u64(id)]),
    accept: async (id, member) => call(signer(member), evaluator, 'accept', acceptArgs(id, member)),
    vote: async (id, member, approve, deliverable, evidence) =>
      call(signer(member), evaluator, 'vote', voteArgs(id, member, approve, deliverable, evidence)),
    submit: (id, workHash) => call(seller, kernel, 'submit', [u64(id), hash(workHash), bytes(new Uint8Array())]),
    finalize: (id) => call(buyer, evaluator, 'finalize', [u64(id)]),
  };
}
