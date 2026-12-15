# Stellar Full Orbit: a committee evaluator for ERC-8183 jobs on Soroban

I built the part that stellar-8183 lists as a non-goal. A Soroban evaluator contract settles an ERC-8183 job only after a committee of 3 to 7 members has voted, and a router opens a funded job in one buyer signature. Around it sits the x402 `arl-escrow` v0.2.0 wire format: terms, the `X-ARL-Job` header, a seller, a buyer, a committee member and a checker for the upstream evidence vectors. It is for anyone selling work the buyer cannot judge on the spot, such as a transaction explanation that three members re-run before the money moves.

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail) on Soroban, using the [Stellar developer docs](https://developers.stellar.org) toolchain (stellar CLI 30.0.1, soroban-sdk 30.0.0).

Status on 2026-12-15: contracts and code are written and tested in the Soroban test environment. **Nothing is deployed to testnet yet.** Every on-chain value below reads "pending deploy". I will not write an id or a transaction hash here until it exists.

![Architecture](https://raw.githubusercontent.com/manderson240/stellar-full-orbit/main/docs/architecture_diagram.png)

## For judges

| Organizer criterion | Evidence | Where |
| --- | --- | --- |
| Working product (30) | Contracts build for wasm32v1-none on soroban-sdk 30.0.0. 34 evaluator tests, 5 router tests and the vendored kernel's own 27 tests pass. 15 of 18 upstream vectors pass offline, 3 out of scope. Testnet jobs: pending deploy | Tests, Real vs mock |
| Innovation (25) | A threshold committee evaluator on the stellar-8183 kernel, which lists threshold evaluators as a non-goal. No public Stellar implementation found by repo search on 2026-12-15 | Prior art |
| Market fit (25) | Interoperability with an x402 scheme that is live on Base. No customer. Stated plainly | Market fit |
| Code quality (20) | One pure `tally` function used by `vote` and `finalize`. Mutation check of the rejection rule. Vendored code kept unmodified in `vendor/`. New lines per file listed | Conformance, New lines of code |

Read-only commands a judge can paste today, none needs a key:

```
npm ci && npm test
npm run check-vectors
npm run demo -- --offline --allow-fixture
```

Chain getters will be listed here after deploy. Last read of live state: not yet, pending deploy.

## Quickstart

Run the commands in How to run below. `npm test` is the one that matters first. Real output from this clone on 2026-12-15, no key and no network:

```
$ npm run check-vectors
vectors.json sha256 cb57bd0f70a3fc74dc52159e69ab0d191877dbc411e12ccc90ece952d1525a2f matches the pin (arlcoin.io 3ce324e948)
Apache-2.0 notice: present (vendor/arl-evidence-v0.2.0/LICENSE)
pass         reexec-completed                     valid bundle accepted
pass         reexec-rejected                      valid bundle accepted
out of scope reexec-overturned                    needs the arbiter ruling
pass         policy-hash                          refused: policy_hash
pass         other-job                            refused: job id differs
pass         other-description                    refused: does not name this task
pass         other-budget                         refused: budget differs
pass         other-spec-hash                      refused: specHash differs
pass         other-deliverable                    refused: not this proof's
pass         outsider-vote                        refused: outside the committee
pass         double-vote                          refused: double vote
pass         approval-other-deliverable           refused: another deliverable
pass         approved-without-threshold           refused: without enough approvals
pass         finalize-settlement-mismatch         refused: disagree
out of scope overturned-without-ruling            needs the arbiter ruling
out of scope ruling-flag-mismatch                 needs the arbiter ruling
pass         duplicate-committee-member           refused: duplicate committee member
pass         rejected-while-threshold-reachable   refused: threshold was still reachable
15 of 18 upstream vectors pass, out of scope: reexec-overturned, overturned-without-ruling, ruling-flag-mismatch
Settlement binding and committee decision checks are ported. Document schema checks (parseTask, parseProof, parsePolicy) are not.

$ npm run demo -- --offline --allow-fixture
fixture.json: FIXTURE, not testnet evidence (3 jobs)
  job fixture-1 completed deliverable matches  tally matches  settle tx pending deploy
  job fixture-2 rejected  deliverable matches  tally matches  settle tx pending deploy
  job fixture-3 declined  deliverable n/a      tally n/a      settle tx pending deploy
RESULT: no recorded testnet job was verified (fixture only, pending deploy)
```

## How to run

Needs Node 22.13 or newer. Reading the demo needs no key, no network and no Rust.

```
npm ci
npm test
npm run check-vectors
npm run demo -- --offline --allow-fixture
npm run verify -- --offline --allow-fixture
npm run terms
```

`npm run demo -- --offline` and `npm run verify -- --offline` read `docs/snapshot/`, which today holds one fixture file marked as a fixture. They print "no recorded testnet job was verified" and exit 3 until real jobs are recorded, so the commands above pass `--allow-fixture` to accept that. After deploy, `npm run deploy`, `npm run record-jobs`, `npm run verify` and `npm run demo` are in RUNBOOK.md. `npm run terms` refuses and says "pending deploy" until `docs/deployments.json` is filled in. The contract tests need Rust, the wasm32v1-none target and stellar CLI 30.0.1: `cargo test --offline --workspace`, and `stellar contract build` to build the wasm.

## How it works

1. The buyer calls `router.open`. One signature covers `create_job`, `configure`, `set_budget` and `fund` on the kernel and the evaluator. The kernel `desc` is `arl-task:0x<task hash> <spec uri>`.
2. The seller answers an unpaid request with a 402 body in the `arl-escrow` terms. After the job exists it runs the checks of spec section 3, calls `approve_committee`, runs the policy and answers with `X-ARL-Job` and `X-ARL-Deliverable`.
3. Each member calls `accept`, reads the spec bytes from the evaluator, re-runs the `explain_tx/1` policy against a pinned Horizon, and calls `vote`. A member never sees the seller's bytes. It compares its own deliverable with the work hash the kernel holds.
4. The seller calls the kernel `submit` once `threshold` members accepted, and only if `now + voteWindow + margin < expires_at`.
5. Anyone calls `finalize`. Approvals reaching the threshold call `kernel.complete`. Rejections above `n - threshold` call `kernel.reject`. A window that ends with no decision also refunds. A decided approval that nobody finalizes before `expires_at` loses to the kernel refund, so the member process also runs a keeper (`runKeeper` in `src/member.mjs`) that calls `finalize` for anyone.

The deliverable is `keccak256` of the RFC 8785 bytes of the result manifest. The buyer accepts a response body only if its keccak256 equals the work hash stored in the kernel.

Data structures: one persistent `Cfg(job_id)` entry and one `Spec(job_id)` entry per job, found by key. Votes are bit masks over the committee order, so a double vote is one bit test. There is no list of jobs or users anywhere in storage, so no call's cost grows with past use. I have not measured fees yet: pending deploy.

## Conformance

This is the `arl-escrow` v0.2.0 wire format and committee decision rules, without the dispute layer. `challengeWindow` and `bond` are `"0"`, which is outside the upstream `reexec-standard` policy (challenge 86400 to 259200 seconds, bond floor 100e18). A policy aware ARL client would refuse these terms.

- Terms carry every v0.2.0 field under the spec's name: `scheme`, `network`, `amount`, `payTo`, `extra.jobs`, `extra.evaluator`, `extra.specUri`, `extra.specHash`, `extra.committee`, `extra.threshold`, `extra.voteWindow`, `extra.challengeWindow`, `extra.bond`, `extra.expiresIn`.
- Extensions a spec client may ignore: `extra.asset` (the token contract id), `extra.profile` (`"stellar/1"`) and the spec bytes stored on chain.
- Extension, not verbatim: `X-ARL-Job` is `<network>:<contract>:<job id>`, for example `stellar:testnet:C...:17`, read from the right because the CAIP-2 network holds a colon. The spec form has three parts and a numeric chain id.
- Rejection rule follows upstream: rejected only once the threshold can no longer be reached, `rejections > n - threshold`. Approvals must name the kernel work hash. A rejection may name the zero hash or that work hash.
- Upstream vectors: `npm run check-vectors` prints "15 of 18 upstream vectors pass, out of scope: reexec-overturned, overturned-without-ruling, ruling-flag-mismatch". The vendored file's sha256 is `cb57bd0f70a3fc74dc52159e69ab0d191877dbc411e12ccc90ece952d1525a2f`, upstream arlcoin.io commit `3ce324e948`, Apache-2.0 notice in `vendor/arl-evidence-v0.2.0/LICENSE`. The port covers the settlement binding and committee decision checks. It does not port the document schema checks (`parseTask`, `parseProof`, `parsePolicy`).
- All 18 upstream vectors use n=3 and threshold 2, where the old rule `rejections >= threshold` and the upstream rule agree. No vector can tell them apart, so my own tests do: `rule_n4_t3_two_rejections_decide_rejected` and `rule_n5_t2_two_rejections_stay_pending_and_early_finalize_reverts`. I changed the rule to `rejections >= threshold` once and ran `cargo test --offline -p arl-evaluator`. Three tests failed (the `tally` unit test and those two). I restored it and all 34 passed.

## Spec limits on Stellar

The spec's own section 7 lists four limits.

| Spec limit | Stellar answer | Proof |
| --- | --- | --- |
| Several transactions and gas for the client | `router.open` covers four kernel and evaluator calls under one buyer signature | In-env test `one_signature_covers_the_whole_open`. A testnet tx hash and fee: pending deploy |
| Terms do not carry `asset` | `extra.asset` is the token contract id and the buyer checks it against `kernel.get_token()` | Buyer test `asset pin: extra.asset must equal kernel.get_token()` |
| Committee acceptance is a transaction of its own | Unchanged here: `approve_committee` and each `accept` are separate calls. Folding the provider's approval into `router.open` is untested, pending deploy | none yet |
| Settlement takes the vote window | Unchanged. Ledger times: pending deploy | none yet |

## Real vs mock

| Part | Status |
| --- | --- |
| Evaluator and router contracts | Real code, run in the Soroban test environment against the real vendored kernel. Not deployed. |
| Kernel | Real stellar-8183 source, unmodified, built on soroban-sdk 30.0.0 |
| Node tests for seller, buyer and member | Run against `FakeChain`, an in-memory test double in `test/helpers.mjs`. It is not the contracts. |
| Transaction fixtures | 20 public testnet transactions read from Horizon on 2026-12-15, kept in `test/fixtures/` |
| `docs/snapshot/fixture.json` | A FIXTURE built by script from those transactions. It is not a recorded testnet job and the tools print that label. `verify` exits 3 when it is the only thing checked. |
| Live RPC reads (`src/rpc.mjs`) | Written. `npm run rpc-check` ran against the public testnet RPC on 2026-12-15: ledger time, the native XLM contract symbol, and the wasm hash of a public contract from a neighbour project. Reads of this build's own contracts: pending deploy |
| Signing and sending (`src/cli.mjs`), `npm run deploy`, `npm run record-jobs`, `npm run serve` | Written and tested with a fake runner that records the commands. They shell out to `stellar contract invoke --source-account <alias>` and never touch a key. Not run against deployed contracts: pending deploy. Steps and expected output are in RUNBOOK.md |
| Committee in the planned demo | 3 keys run by one person. It is a protocol demonstration, not an independent committee |

## Prior art

Every row below was read on 2026-12-15 (README through the GitHub API, or the thread comment for AgentKoin). "Not mentioned" means the string `8183` and `arl-escrow` do not appear in that README.

| Project | What releases the money | Committee or threshold on chain | ERC-8183 or `arl-escrow` |
| --- | --- | --- | --- |
| This build | Committee evaluator contract, threshold votes on chain | Yes, 3 to 7 members | Uses stellar-8183, speaks the v0.2.0 wire format |
| [trionlabs/stellar-8183](https://github.com/trionlabs/stellar-8183) | "a designated trusted address, not an arbitration system" (its README) | No. Its non-goals list "disputes or arbitration, threshold evaluators" | It is the ERC-8183 kernel |
| [ARL Protocol spec v0.2.0](https://github.com/armanalabsai/arlcoin.io/blob/3ce324e948/spec/x402-arl-escrow/v0.2.0/README.md) | Staked committee evaluator, challenge window, arbiter | Yes, on Base | Defines the scheme |
| [AgentKoin](https://github.com/x402-foundation/x402/issues/4593#issuecomment-7458757916) (Base, from a thread comment) | One staked evaluator per job | No | ERC-8183 style, per that comment |
| [Trestly-team/trestly-contract](https://github.com/Trestly-team/trestly-contract) | Dispute window, then one designated arbiter | No | Not mentioned |
| [dmustapha/verdikt](https://github.com/dmustapha/verdikt) | Automated quality checks, verdicts recorded on chain | No | Not mentioned |
| [crypto-mma/orbittoll](https://github.com/crypto-mma/orbittoll) | A schema valid HTTP 200 plus a receipt the contract verifies | No | Not mentioned |
| [Pactwright/Pactwright-contracts](https://github.com/Pactwright/Pactwright-contracts) | A verifier's signed ed25519 verdict | No, one verifier | Not mentioned |
| [bilgin-kocak/fermata-stellar](https://github.com/bilgin-kocak/fermata-stellar) | A registered verifier's signed ed25519 verdict | No | Not mentioned |
| [Veetor4x/Reddo](https://github.com/Veetor4x/Reddo) | The provider's own signed receipt | No | Not mentioned |
| [accensa/accensa-contracts](https://github.com/accensa/accensa-contracts) | Receipt anchoring and a policy bounded refund vault | No | Not mentioned |
| [SorobanAgents/agentslash](https://github.com/SorobanAgents/agentslash) | Its diagram shows an m-of-n validator vote, but its contract calls `slash_stake` and `release_bond` take one `auditor` address | Not on chain, per its README | Not mentioned |

Search on 2026-12-15 through the GitHub repository search API: `arl-escrow stellar` gave 0 results and `threshold evaluator soroban` gave 0 results. The control query `stellar escrow` gave 820 results, so the endpoint answers. The wording is "no public Stellar implementation found by repo search on 2026-12-15". It is not a claim to be first. stellar-8183 is credited as the kernel source. I did not read the code of the other projects, only their READMEs.

## Market fit

Interoperability, not demand. A service that already speaks `arl-escrow` on Base can offer the same terms on Stellar. A team that adopted the stellar-8183 kernel gets a threshold evaluator for it.

The x402 proposal thread (x402-foundation/x402 issue 4593) had 17 comments on 2026-12-15, read through the GitHub API. Among its six distinct commenters are the author (armanalabsai), a second implementer on Base (kemppelinvestments-del for AgentKoin) and two independent checkers (TheAliphant replayed an AgentKoin job, babyblueviper1 recomputed the arl-evidence vectors). zambodotdev also reviewed the spec. It has 0 mentions of Stellar or Soroban. There is no paying customer and no stated Stellar demand.

## Tests

| Suite | Command | Count |
| --- | --- | --- |
| Evaluator | `cargo test --offline -p arl-evaluator` | 34 |
| Router | `cargo test --offline -p arl-router` | 5 |
| Vendored kernel, upstream's own | `cargo test --offline -p stellar-8183-commerce` | 27 |
| Node | `npm test` | 105 |

The Node suite includes the `X-ARL-Job` right to left parser, one failing test per seller check of spec section 3, the 409 reuse test, the 8c submit refusal, the buyer's asset, contract, wasm hash and `keccak256(body)` refusals, and a determinism test: 3 runs over 20 transactions give identical manifests.

## Limits

- No dispute layer. No challenge window, no bond. Members are not paid and post no bond.
- A buyer who controls `n - threshold + 1` members gets free service.
- A standard x402 client cannot pay this scheme. Only my buyer can.
- After `expires_at` the kernel lets anyone refund a Funded or Submitted job. A job submitted near expiry can be refunded while votes are open. The seller refuses to submit unless `now + voteWindow + margin < expires_at`, the evaluator refuses `accept` and `vote` past `expires_at`, and the test `accept_and_vote_are_refused_past_expiry_and_the_kernel_refund_wins` shows the refund winning.
- My design choice: the vote window starts at the first `vote`, because the kernel stores no submit time. A submitted job that nobody votes on can only be refunded by the kernel's `claim_refund` after expiry.
- My design choice: `spec_hash` is stored as given and the contract does not check it against the spec bytes. The hash function is not pinned, and I would rather state no check than an unproven one. Members and the seller compare it.
- My design choice: a member must `accept` before it can `vote`.
- The manifest stays off chain. `verify` can show that recorded manifests match the chain, not that the buyer received them.
- Only small deterministic results. The policy is `explain_tx/1`, one transaction summary.
- `npm run check-vectors` does not port the document schema checks.
- `configure` refuses a vote window above 2592000 seconds (30 days), and the seller refuses a job whose on chain `voteWindow` differs from the terms.
- Testnet only. Nothing is audited.
- Measured fees, ledger times and the testnet job table: pending deploy.

## Integrity checklist

- Vendored, unmodified, one commit each: `vendor/stellar-8183` at `97363501078154c65179208985e56ebb3b326ec7` (MIT) and `vendor/arl-evidence-v0.2.0` at `3ce324e9487ad0ac88ce8e9537128aeea2ffe377` (Apache-2.0). See each `VENDORED.md`.
- Vector file pin: sha256 `cb57bd0f70a3fc74dc52159e69ab0d191877dbc411e12ccc90ece952d1525a2f`, checked by `npm run check-vectors` and a test.
- First commit time: `git log --reverse --format=%cI | head -1`.
- No secrets: `git grep -nE 'S[A-Z2-7]{55}'` returns nothing.
- Deployed ids, wasm hashes and transaction hashes: pending deploy.
- Node packages are installed at exact versions from `package-lock.json`.

## New lines of code

Code written here, vendored code excluded. Regenerate with `npm run loc`.

| File | Lines |
| --- | --- |
| contracts/evaluator/src/lib.rs | 476 |
| contracts/evaluator/src/test.rs | 745 |
| contracts/router/src/lib.rs | 156 |
| contracts/router/src/test.rs | 257 |
| src/arl-job.mjs | 33 |
| src/buyer.mjs | 47 |
| src/chain.mjs | 32 |
| src/check-vectors.mjs | 58 |
| src/cli.mjs | 79 |
| src/deliverable.mjs | 9 |
| src/demo.mjs | 8 |
| src/deploy.mjs | 94 |
| src/evidence.mjs | 84 |
| src/horizon.mjs | 10 |
| src/jcs.mjs | 22 |
| src/keccak.mjs | 87 |
| src/loc.mjs | 24 |
| src/member.mjs | 81 |
| src/policy.mjs | 54 |
| src/record-jobs.mjs | 176 |
| src/rpc-check.mjs | 16 |
| src/rpc.mjs | 79 |
| src/seller.mjs | 128 |
| src/serve.mjs | 40 |
| src/terms-cli.mjs | 19 |
| src/terms.mjs | 90 |
| src/verify.mjs | 104 |
| test/adapters.test.mjs | 236 |
| test/buyer.test.mjs | 68 |
| test/check-vectors.test.mjs | 49 |
| test/docs.test.mjs | 41 |
| test/hash.test.mjs | 40 |
| test/helpers.mjs | 98 |
| test/job-header.test.mjs | 33 |
| test/keeper.test.mjs | 79 |
| test/member.test.mjs | 94 |
| test/record-jobs.test.mjs | 123 |
| test/seller.test.mjs | 143 |
| test/terms.test.mjs | 77 |
| test/verify.test.mjs | 97 |
| total | 4186 |

## Future roadmap

- Deploy to testnet and record real jobs with their transaction hashes.
- Fold the provider approval into `router.open`.
- Add a dispute layer with a challenge window and a bond.

## Hackathon deliverables

- Organizer page: https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail
- Public repo with this README, How to run and the honesty sections above.
- Contract ids and transaction hashes: pending deploy.
- Demo video: optional, recorded after deploy, link pending.

## License

MIT, see `LICENSE`. Vendored code keeps its own licenses in `vendor/`.
