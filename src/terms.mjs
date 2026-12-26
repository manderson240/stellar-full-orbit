import { StrKey } from '@stellar/stellar-sdk';

// The x402 `arl-escrow` terms (spec v0.2.0 section 1), with the Stellar extensions
// extra.asset and extra.profile, which a spec client may ignore.

export class TermsError extends Error {
  name = 'TermsError';
  constructor(field, message) {
    super(`${field}: ${message}`);
    this.field = field;
  }
}

export const SCHEME = 'arl-escrow';
export const PROFILE = 'stellar/1';
const CAIP2 = /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/;
const DECIMAL = /^(0|[1-9][0-9]*)$/;
const HASH = /^0x[0-9a-f]{64}$/;
const matches = (re, v) => typeof v === 'string' && re.test(v);

const isAccount = (s) => typeof s === 'string' && StrKey.isValidEd25519PublicKey(s);
const isContract = (s) => typeof s === 'string' && StrKey.isValidContract(s);

function need(ok, field, message) {
  if (!ok) throw new TermsError(field, message);
}

/** Checks one `accepts` entry and returns it. Throws TermsError naming the field. */
export function parseEntry(entry) {
  need(entry && typeof entry === 'object', 'accepts[]', 'not an object');
  need(entry.scheme === SCHEME, 'scheme', `must be ${SCHEME}`);
  need(matches(CAIP2, entry.network), 'network', 'must be a CAIP-2 id');
  need(matches(DECIMAL, entry.amount) && BigInt(entry.amount) > 0n, 'amount', 'must be a positive decimal string');
  need(isAccount(entry.payTo) || isContract(entry.payTo), 'payTo', 'must be a Stellar address');
  const x = entry.extra;
  need(x && typeof x === 'object', 'extra', 'missing');
  need(isContract(x.jobs), 'extra.jobs', 'must be a contract id');
  need(isContract(x.evaluator), 'extra.evaluator', 'must be a contract id');
  need(typeof x.specUri === 'string' && x.specUri.length > 0, 'extra.specUri', 'must be a non empty string');
  need(matches(HASH, x.specHash), 'extra.specHash', 'must be 0x plus 64 lower case hex digits');
  need(Array.isArray(x.committee) && x.committee.every(isAccount), 'extra.committee', 'must be a list of account ids');
  const n = x.committee.length;
  need(n >= 3 && n <= 7, 'extra.committee', 'must have 3 to 7 members');
  need(new Set(x.committee).size === n, 'extra.committee', 'has a duplicate member');
  need(Number.isInteger(x.threshold) && x.threshold >= 1 && x.threshold <= n - 1, 'extra.threshold', 'must be an integer from 1 to n - 1');
  for (const f of ['voteWindow', 'challengeWindow', 'bond', 'expiresIn']) {
    need(matches(DECIMAL, x[f]), `extra.${f}`, 'must be a decimal string');
  }
  need(BigInt(x.voteWindow) > 0n, 'extra.voteWindow', 'must be above zero');
  need(BigInt(x.expiresIn) > 0n, 'extra.expiresIn', 'must be above zero');
  if (x.asset !== undefined) need(isContract(x.asset), 'extra.asset', 'must be a contract id');
  if (x.profile !== undefined) need(x.profile === PROFILE, 'extra.profile', `must be ${PROFILE}`);
  return entry;
}

/** Reads a 402 body and returns its first arl-escrow entry. */
export function parseTerms(body) {
  need(body && body.x402Version === 2, 'x402Version', 'must be 2');
  need(Array.isArray(body.accepts), 'accepts', 'must be a list');
  const entry = body.accepts.find((e) => e && e.scheme === SCHEME);
  need(entry, 'accepts', `no ${SCHEME} entry`);
  return parseEntry(entry);
}

/** Builds the 402 body. Windows are seconds read from the ledger timestamp. Dispute fields default to "0". */
export function buildTerms(o) {
  const str = (v) => String(v);
  const entry = {
    scheme: SCHEME,
    network: o.network,
    amount: str(o.amount),
    payTo: o.payTo,
    extra: {
      jobs: o.jobs,
      evaluator: o.evaluator,
      specUri: o.specUri,
      specHash: o.specHash,
      committee: [...o.committee],
      threshold: o.threshold,
      voteWindow: str(o.voteWindow),
      challengeWindow: str(o.challengeWindow ?? '0'),
      bond: str(o.bond ?? '0'),
      expiresIn: str(o.expiresIn),
      asset: o.asset,
      profile: PROFILE,
    },
  };
  parseEntry(entry);
  return { x402Version: 2, accepts: [entry] };
}
