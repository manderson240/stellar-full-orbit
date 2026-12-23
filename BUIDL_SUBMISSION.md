# Stellar Full Orbit: DoraHacks BUIDL submission

**Hackathon**: Stellar Hacks: Full Orbit (DoraHacks)
**Track**: No theme, any Stellar build
**Repository**: https://github.com/manderson240/stellar-full-orbit

This is the text I paste into the DoraHacks build form, kept in the repo so it stays in step with the code. Status on 2026-12-23: deployed on Stellar testnet with five recorded jobs that still match the chain. A committee decides on chain whether the money is released, and `npm run verify` checks the jobs against the chain with no key.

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
- Demo video: https://raw.githubusercontent.com/manderson240/stellar-full-orbit/main/docs/stellar_orbit_demo.mp4
- Kernel contract: https://stellar.expert/explorer/testnet/contract/CARPCOPSY5RUZ6UTCYSPAICCS5KLBAW7MH6PGHKBNANAPDPJCPJBKIZS
- Evaluator contract: https://stellar.expert/explorer/testnet/contract/CD2CLL72DYV5W6LHLTLZI3Q7DTB34ZZXR5BDJHLTCBZ737A36YIF2YYS
- Router contract: https://stellar.expert/explorer/testnet/contract/CBAKSYFO3HR5EA6L2ZRWATVQCV4CUZPG45GD3ADZEBZNCHCENO6MDQT2
- Job table with open and settle transaction links: README.md, section Live on testnet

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

Every number below comes from a command I ran on 2026-12-15, except the job 7 and 8 costs, which date from 2026-12-21, the cost estimates, from 2026-12-22, the `npm run serve` line, from 2026-12-21, and the `npm run verify` line, from 2026-12-23.

- `cargo test --locked -p arl-evaluator` runs 34 tests. `cargo test --locked -p arl-router` runs 5. The vendored kernel's own 27 tests pass unmodified on soroban-sdk 30.0.0.
- `npm test` runs 105 Node tests.
- `npm run check-vectors` prints "15 of 18 upstream vectors pass". The three it skips are the arbiter ruling vectors, which I did not build.
- Mutation check: I changed the rejection rule to `rejections >= threshold` and 3 evaluator tests failed. I restored it and all 34 passed.
- Anyone can run `npm ci && npm test` with no key, and `npm run verify` with no key. On 2026-12-23 `npm run verify` exited 0 and printed `RESULT: 5 recorded jobs checked`, then five `live job N ... matches` lines read from the testnet RPC.
- Testnet evidence: five jobs, outcomes completed, rejected, declined, expired and expired after a late submit. A vote window that times out is covered only by a contract test. Ids, wasm hashes and transaction hashes are in `docs/deployments.json`, `docs/jobs.json` and `docs/snapshot/testnet.json`. Fees are read from Horizon and listed in the README.

### Limits

- `docs/jobs.json` lists open and settle transactions only. No vote transaction hash is recorded for any of the five jobs.
- `npm run serve` ran against the deployed contracts on 2026-12-21 and settled job 8 as Completed. Transcript in the README.
- Node tests run against `FakeChain`, an in-memory test double. It is not the contracts.
- `docs/snapshot/fixture.json` is a fixture built by script. It is not a recorded testnet job.
- No dispute layer, no bond and no member payment. `challengeWindow` and `bond` are "0", so a policy aware ARL client would refuse these terms.
- A standard x402 client cannot pay this scheme. Only my buyer can.
- Opening each of the five jobs recorded on 2026-12-15 cost about 13.8 million stroops against a price of 10 million, and jobs 7 and 8 cost 107776396 and 30388300. By my estimate from the deployed code at mainnet prices, a whole job costs about 0.39 XLM plus about 0.31 XLM a day of code upkeep. At one job a day that is 5 percent of a job of about 14 XLM. Rarer jobs need to be larger, and a rise in mainnet's rent price, at its minimum on 2026-12-22, would raise the cost.
- The `X-ARL-Job` header is not signed, so someone else can send a funded job's header first and the buyer gets a 409.
- The committee in the five recorded jobs is three keys run by one person. It shows the protocol and is not an independent committee.
- It is for a buyer and a seller who want named reviewers to decide a job that can be checked by running it again. The x402 proposal thread has no mention of Stellar and I have no customer.
- Other entries also let a group decide an escrow, such as Pacta (a jury for disputes) and PassGate (k of n attestors). The README compares them. The new part here is a committee evaluator for the ERC-8183 kernel that speaks `arl-escrow`.
- Testnet only. Nothing is audited. The deployed contracts were built with Rust 1.93.0, and a rebuild with 1.100.1 gave other wasm hashes.

### Future roadmap

- Record the vote transactions in `docs/jobs.json`.
- Fold the provider approval into `router.open`.
- Add a dispute layer with a challenge window and a bond.
