import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { parseJobHeader, formatJobHeader, JobHeaderError } from '../src/arl-job.mjs';

const C = StrKey.encodeContract(Buffer.alloc(32, 7));

test('parses stellar:testnet:<contract>:<job id> from the right', () => {
  const h = parseJobHeader(`stellar:testnet:${C}:17`);
  assert.deepEqual(h, { network: 'stellar:testnet', contract: C, jobId: '17' });
  assert.equal(formatJobHeader(h), `stellar:testnet:${C}:17`);
});

test('a numeric job id up to 2^64 - 1 is accepted, 2^64 and leading zeros are not', () => {
  assert.equal(parseJobHeader(`stellar:pubnet:${C}:18446744073709551615`).jobId, '18446744073709551615');
  assert.throws(() => parseJobHeader(`stellar:testnet:${C}:18446744073709551616`), JobHeaderError);
  assert.throws(() => parseJobHeader(`stellar:testnet:${C}:017`), JobHeaderError);
  assert.throws(() => parseJobHeader(`stellar:testnet:${C}:`), JobHeaderError);
  assert.throws(() => parseJobHeader(`stellar:testnet:${C}:-1`), JobHeaderError);
});

test('refuses a header that has no CAIP-2 network, a bad contract or too few parts', () => {
  assert.throws(() => parseJobHeader(`${C}:17`), JobHeaderError);
  assert.throws(() => parseJobHeader(`testnet:${C}:17`), JobHeaderError);
  assert.throws(() => parseJobHeader(`stellar:testnet:${Keypair.random().publicKey()}:17`), JobHeaderError, 'a G account is not a contract');
  assert.throws(() => parseJobHeader(`stellar:testnet:CAAAA:17`), JobHeaderError);
  assert.throws(() => parseJobHeader('stellar:testnet:17'), JobHeaderError);
  assert.throws(() => parseJobHeader(42), JobHeaderError);
});

test('the spec form with a numeric chain id and a Base address is not a Stellar header', () => {
  assert.throws(() => parseJobHeader('8453:0xa45f9eCC89444CbDdF84A17c0ff520C56Bea735f:17'), JobHeaderError);
});
