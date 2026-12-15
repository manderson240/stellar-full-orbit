import { canonicalize } from './jcs.mjs';
import { keccakHex } from './keccak.mjs';

/** The kernel work hash of a result manifest: keccak256 of its RFC 8785 bytes, 0x-prefixed. */
export const deliverableOf = (manifest) => keccakHex(canonicalize(manifest));

/** The buyer's rule: a body counts only if its hash is the deliverable read from the kernel. */
export const bodyMatches = (manifest, deliverableOnChain) =>
  deliverableOf(manifest) === String(deliverableOnChain).toLowerCase();
