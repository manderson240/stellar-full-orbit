import { StrKey } from '@stellar/stellar-sdk';

// X-ARL-Job on Stellar: <network>:<contract>:<job id>, for example stellar:testnet:C...:17.
// The network is a CAIP-2 id and holds a colon itself, so the header is read from the right:
// the last part is the job id, the one before is the contract (base32, no colon), the rest is the network.
// This differs from spec v0.2.0, which has exactly three parts with a numeric chain id.

export class JobHeaderError extends Error {
  name = 'JobHeaderError';
}

const CAIP2 = /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/;
const U64_MAX = (1n << 64n) - 1n;

export function formatJobHeader({ network, contract, jobId }) {
  return `${network}:${contract}:${jobId}`;
}

export function parseJobHeader(value) {
  if (typeof value !== 'string') throw new JobHeaderError('header is not a string');
  const last = value.lastIndexOf(':');
  const prev = value.lastIndexOf(':', last - 1);
  if (last < 0 || prev < 0) throw new JobHeaderError('expected <network>:<contract>:<job id>');
  const jobId = value.slice(last + 1);
  const contract = value.slice(prev + 1, last);
  const network = value.slice(0, prev);
  if (!/^(0|[1-9][0-9]*)$/.test(jobId) || BigInt(jobId) > U64_MAX) {
    throw new JobHeaderError('job id must be a decimal number below 2^64');
  }
  if (!StrKey.isValidContract(contract)) throw new JobHeaderError('contract is not a C... id');
  if (!CAIP2.test(network)) throw new JobHeaderError('network is not a CAIP-2 id');
  return { network, contract, jobId };
}
