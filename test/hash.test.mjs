import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keccakHex, keccak256 } from '../src/keccak.mjs';
import { canonicalize } from '../src/jcs.mjs';
import { deliverableOf, bodyMatches } from '../src/deliverable.mjs';
import { loadVectors } from '../src/check-vectors.mjs';

test('keccak256 of the empty string and of abc (original padding, not SHA3)', () => {
  assert.equal(keccakHex(''), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(keccakHex('abc'), '0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
});

test('keccak256 crosses the 136 byte block boundary', () => {
  // 135 bytes pads to one block with 0x81, 136 bytes needs a second block. Values from the reference
  // implementation in ethereum-cryptography are not in the install list, so check the structure instead:
  const a = keccak256(new Uint8Array(135).fill(97));
  const b = keccak256(new Uint8Array(136).fill(97));
  const c = keccak256(new Uint8Array(137).fill(97));
  assert.equal(new Set([Buffer.from(a).toString('hex'), Buffer.from(b).toString('hex'), Buffer.from(c).toString('hex')]).size, 3);
  assert.equal(a.length, 32);
});

test('RFC 8785: keys sort by UTF-16 code units, no whitespace, ES strings and numbers', () => {
  assert.equal(canonicalize({ b: 1, a: [true, null, 'x'], 'é': 1e21, '😀': 2 }),
    '{"a":[true,null,"x"],"b":1,"é":1e+21,"😀":2}');
  assert.equal(canonicalize({ n: 0.000001, m: -0, k: 1.5 }), '{"k":1.5,"m":0,"n":0.000001}');
  assert.throws(() => canonicalize({ x: NaN }));
  assert.equal(canonicalize({ x: undefined, y: 1 }), '{"y":1}');
});

test('the upstream reexec-completed result_manifest hashes to the submitted deliverable', () => {
  // One test for both the RFC 8785 bytes and the keccak256 implementation.
  const { vectors } = loadVectors();
  const ev = vectors.valid.find((v) => v.name === 'reexec-completed').evidence;
  const expected = '0xbf31f464010ea1b6905d32a060ba43b78874cff1b345d6d4ad8940d56caab330';
  assert.equal(ev.settlement.submitted.deliverable, expected);
  assert.equal(deliverableOf(ev.proof.result_manifest), expected);
  assert.ok(bodyMatches(ev.proof.result_manifest, expected));
  assert.ok(!bodyMatches({ ...ev.proof.result_manifest, exit_code: 1 }, expected));
});
