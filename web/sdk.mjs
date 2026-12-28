// Lets src/rpc.mjs run unchanged in a browser. The import map in index.html points '@stellar/stellar-sdk'
// here. The bundle is a classic script that sets one global, so it is added as a script tag on first use.
await new Promise((resolve, reject) => {
  const s = document.createElement('script');
  s.src = new URL('../vendor/stellar-sdk-17.5.0/stellar-sdk.min.js', import.meta.url);
  s.onload = resolve;
  s.onerror = () => reject(new Error('the Stellar SDK file did not load'));
  document.head.append(s);
});

export const { rpc, Contract, TransactionBuilder, Account, Networks, scValToNative, nativeToScVal, Address, xdr, BASE_FEE, Keypair, Operation, StrKey } = globalThis.StellarSdk;
