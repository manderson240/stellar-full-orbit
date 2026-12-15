import { createReader } from './rpc.mjs';

// Read only check of the live testnet RPC. Needs the network and no key.
// The wasm contract below is a public testnet contract id listed in a neighbour project's README.
const NATIVE_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const PUBLIC_WASM_CONTRACT = 'CBYOCC3HFKWSVLVQ5J7P2YYJYOKOET66Y7ICGCZ44YLYDEMECN7HFS37';

const r = createReader();
console.log('ledger close time', await r.now());
console.log('native SAC symbol', await r.call(NATIVE_SAC, 'symbol'));
console.log('wasm hash of the public contract', await r.getWasmHash(PUBLIC_WASM_CONTRACT));
try {
  await r.getWasmHash(NATIVE_SAC);
} catch (e) {
  console.log('control, the asset contract has no wasm:', e.message);
}
