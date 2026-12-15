# Stellar Full Orbit: DoraHacks BUIDL submission

**Hackathon**: Stellar Hacks: Full Orbit (DoraHacks)
**Track**: No theme, any Stellar build
**Repository**: https://github.com/manderson240/stellar-full-orbit

This is the text I paste into the DoraHacks build form, kept in the repo so it stays in step with the code. Status on 2026-12-15: nothing is deployed to testnet. Every on chain value is pending deploy.

## Form fields

### Name
```text
Stellar Full Orbit
```

### Brief description (112 characters)
```text
A Soroban committee evaluator for stellar-8183 jobs. Members vote on chain and one signature opens a funded job.
```

### Tags
```text
Stellar, Soroban, x402, Escrow, ERC-8183, Rust
```

### Team
```text
Mike Anderson
```

### Links
- GitHub: https://github.com/manderson240/stellar-full-orbit
- Organizer page: https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail
- Architecture diagram: https://raw.githubusercontent.com/manderson240/stellar-full-orbit/main/docs/architecture_diagram.png
- Demo video: optional, recorded after deploy, link pending
- Contract ids and transaction hashes: pending deploy

### Contact
- Telegram: `manderson240`
- Discord: `miked238725`

## Description

### Why I built this

The stellar-8183 kernel holds money for a job and lets one trusted address decide the outcome. Its README lists threshold evaluators as a non-goal. The x402 `arl-escrow` v0.2.0 proposal describes a committee that decides, but only for Base. I wanted to see whether a committee evaluator fits on Soroban, and whether one buyer signature can open the whole job.

### How it works

- `contracts/router` has one function, `open`. It creates, configures, budgets and funds a kernel job under a single buyer signature.
- `contracts/evaluator` is the kernel's evaluator. Members `accept`, re-run the `explain_tx/1` policy against a pinned Horizon, and `vote`. `finalize` calls `kernel.complete` when approvals reach the threshold and `kernel.reject` when rejections exceed `n - threshold`.
- `src/` holds the x402 side: terms builder and parser, the `X-ARL-Job` header parser, a seller that runs the spec section 3 checks, a buyer that pins asset, kernel and `keccak256(body)`, and a member process.
- `vendor/` holds the kernel at `97363501078154c65179208985e56ebb3b326ec7` and the upstream arl-evidence vectors at `3ce324e9487ad0ac88ce8e9537128aeea2ffe377`, both unmodified.

The diagram is in `docs/architecture_diagram.png`.

### Verification

Every number below comes from a command I ran on 2026-12-15.

- `cargo test --offline -p arl-evaluator` runs 34 tests. `cargo test --offline -p arl-router` runs 5. The vendored kernel's own 27 tests pass unmodified on soroban-sdk 30.0.0.
- `npm test` runs 103 Node tests.
- `npm run check-vectors` prints "15 of 18 upstream vectors pass". The three it skips are the arbiter ruling vectors, which I did not build.
- Mutation check: I changed the rejection rule to `rejections >= threshold` and 3 evaluator tests failed. I restored it and all 34 passed.
- A judge can run `npm ci && npm test` and `npm run demo -- --offline --allow-fixture` with no key and no network.
- Testnet evidence: pending deploy. Contract ids, wasm hashes, transaction hashes, fees and ledger times will be added to `docs/deployments.json` and the README after I deploy.

### Limits

- Nothing is deployed yet. The RPC reader, the CLI signing adapter, the deploy script and the job recorder are written and tested with fakes, and have not run against deployed contracts.
- Node tests run against `FakeChain`, an in-memory test double. It is not the contracts.
- `docs/snapshot/fixture.json` is a fixture built by script. It is not a recorded testnet job.
- No dispute layer, no bond and no member payment. `challengeWindow` and `bond` are "0", so a policy aware ARL client would refuse these terms.
- A standard x402 client cannot pay this scheme. Only my buyer can.
- The planned demo committee is three keys run by one person. It shows the protocol and is not an independent committee.
- Market fit is interoperability only. The x402 proposal thread has no mention of Stellar and I have no customer.
- Testnet only. Nothing is audited.

### Future roadmap

- Deploy to testnet and record real jobs with their transaction hashes.
- Fold the provider approval into `router.open`.
- Add a dispute layer with a challenge window and a bond.
