import { canonicalize } from './jcs.mjs';
import { deliverableOf } from './deliverable.mjs';

// explain_tx/1: a deterministic summary of one Stellar transaction read from a pinned Horizon.
// Same input bytes always give the same manifest, so every member computes the same deliverable.

export const POLICY = 'explain_tx/1';
export const NETWORK = 'stellar:testnet';
export const SOURCE_ALLOWLIST = Object.freeze(['https://horizon-testnet.stellar.org']);
export const SPEC_MAX = 512;

export class SpecError extends Error {
  name = 'SpecError';
}

/** Spec bytes (as stored by the evaluator) to a checked spec document. Exact keys only. */
export function parseSpec(bytes, { sources = SOURCE_ALLOWLIST } = {}) {
  if (bytes.length > SPEC_MAX) throw new SpecError('spec is over 512 bytes');
  let doc;
  try {
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new SpecError('spec is not UTF-8 JSON');
  }
  const keys = doc && typeof doc === 'object' ? Object.keys(doc).sort().join(',') : '';
  if (keys !== 'network,policy,source,tx_hash') throw new SpecError('spec keys must be policy, network, tx_hash, source');
  if (doc.policy !== POLICY) throw new SpecError(`policy must be ${POLICY}`);
  if (doc.network !== NETWORK) throw new SpecError(`network must be ${NETWORK}`);
  if (!/^[0-9a-f]{64}$/.test(doc.tx_hash)) throw new SpecError('tx_hash must be 64 lower case hex digits');
  if (!sources.includes(doc.source)) throw new SpecError('source is not on the allowlist');
  return doc;
}

export const specBytes = (doc) => new TextEncoder().encode(canonicalize(doc));

/** The result manifest. specHash is the on-chain value, echoed so the manifest names the request it answers. */
export function explainTx(spec, specHash, tx) {
  if (!tx || tx.hash !== spec.tx_hash) throw new SpecError('source returned another transaction');
  return {
    version: 'arl-explain/1',
    spec_hash: specHash,
    tx_hash: tx.hash,
    ledger: tx.ledger,
    created_at: tx.created_at,
    successful: tx.successful,
    fee_charged: String(tx.fee_charged),
    operation_count: tx.operation_count,
    source_account: tx.source_account,
    memo_type: tx.memo_type,
    memo: tx.memo ?? null,
  };
}

export const manifestDeliverable = deliverableOf;
