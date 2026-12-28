# Stellar Full Orbit

Escrow on Stellar for work a buyer cannot judge alone. Both sides agree on a group of reviewers, and the group's vote decides who gets the money. If the deadline passes before the money is released, the buyer can get it back.

**[Open the demo page](https://manderson240.github.io/stellar-full-orbit/)** and follow one real testnet job in five steps, on a phone or a laptop. Each step links its transactions, and a button compares the recorded job with the live chain. Then run your own job on the same page: it opens a new one on testnet, you cast the reviewers' votes, and the contract pays the seller or refunds the buyer. It needs no wallet, no key of yours and no install. A second person can take one of the three votes from their own phone or browser, with a key your page never sees.

## For judges: check it with one command

The page checks the paid job and the rejected one. This command checks all five recorded jobs. No wallet and no key. It needs Node 22.13 or newer and a network connection.

```
git clone https://github.com/manderson240/stellar-full-orbit
cd stellar-full-orbit
npm ci && npm run demo
```

It replays five recorded testnet jobs, each with a different ending, and compares each one's state, work hash and vote counts with the live chain. Look for `RESULT: 5 recorded jobs checked` and then five `live job` lines that end in `matches`. If testnet cannot be reached, `npm run demo -- --offline` checks the recorded copy alone.

- **A paid job:** [opened](https://testnet.steexp.com/tx/a158f729cc1d3ac92ac786d57ffd28e7439b87c1d5bc29167ef56f8542b1f99f), then [paid out](https://testnet.steexp.com/tx/5fb9eb7cdd564bfe49ef9eafbd36b3334e0883d25c8b0dadf52ed0dcc9b6c048) 55 seconds later.
- **A rejected job:** [refunded to the buyer](https://testnet.steexp.com/tx/734560b753b3672d268cf93be0a7d14c42ca6d801f4f4e8c0fa665bb3f2a0df0) after two reviewers voted no.
- **What is not done yet:** no users, no audit and testnet only. I ran every side of these jobs myself, reviewers included. See Limits.

To run your own job from a terminal instead, use `npm run try`. It asks whether the seller should tell the truth and how each reviewer votes. `npm run try -- --seller wrong --votes no,no` does not ask.

The page is static files in this repository. To open it from a clone, run `python3 -m http.server 8000` in the folder and go to `http://localhost:8000`.

## In detail

This is a committee evaluator for ERC-8183 jobs on Soroban.

A committee of 3 to 7 members decides on chain whether a Soroban job gets paid, and anyone can check the result with no key. I built the part that stellar-8183 lists as a non-goal: an evaluator contract that pays only after the committee approves and refunds on a rejection, a timed out vote or a seller decline, and a router that opens a funded job in one buyer signature. Five real testnet jobs cover five outcomes, and `npm run verify` checks them against the chain. Around the contracts sits the x402 `arl-escrow` v0.2.0 wire format: terms, the `X-ARL-Job` header, a seller you can start, the buyer's checks, a committee member function and a checker for the upstream evidence vectors. It is for anyone selling work the buyer cannot judge on the spot, such as a transaction explanation that at least two of three members must approve before the seller is paid.

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail) on Soroban, using the [Stellar developer docs](https://developers.stellar.org) toolchain (stellar CLI 30.0.1, soroban-sdk 30.0.0).

Status on 2026-12-27: the contracts are deployed on Stellar testnet, jobs 2 to 6 are recorded and still match the chain, the demo page opens new jobs on the same contracts, and the seller ran against them through `npm run serve` on 2026-12-21. See Live on testnet.

![Architecture](https://raw.githubusercontent.com/manderson240/stellar-full-orbit/main/docs/architecture_diagram.png)

Demo video: https://raw.githubusercontent.com/manderson240/stellar-full-orbit/main/docs/stellar_orbit_demo.mp4

## Use it in your own build

A job on the same stellar-8183 kernel can name this contract as its evaluator, with no change to the kernel. The evaluator serves one kernel, set when it is deployed, so for another kernel you deploy your own copy. A buyer can sign one call to `router.open`, or your contract can make the same calls itself:

```rust
let id = kernel.create_job(
    &client,
    &Some(provider),
    &eval_addr,
    &expires_at,
    &description(&env, &task_hash, &spec_uri),
    &None,
);
evaluator.configure(&id, &spec, &spec_hash, &committee, &threshold, &vote_window);
let none = Bytes::new(&env);
kernel.set_budget(&id, &client, &budget, &none);
kernel.fund(&id, &budget, &none);
```

These lines are from `contracts/router/src/lib.rs`. The test `a_job_opened_through_the_router_settles_through_the_evaluator` opens a job through them, takes two yes votes and pays the seller.

## Live on testnet

Deployed on Stellar testnet on 2026-12-15. A k-of-n committee decides on chain whether the money is released. Five real testnet jobs cover five outcomes: completed, rejected, declined, expired, and expired after a late submit. A vote window that times out is covered only by tests, not by a testnet job. Anyone can check them against the chain with no key.

| Contract | Id |
| --- | --- |
| Kernel (stellar-8183) | [CARPCOPSY5RUZ6UTCYSPAICCS5KLBAW7MH6PGHKBNANAPDPJCPJBKIZS](https://testnet.steexp.com/contract/CARPCOPSY5RUZ6UTCYSPAICCS5KLBAW7MH6PGHKBNANAPDPJCPJBKIZS) |
| Evaluator (committee) | [CD2CLL72DYV5W6LHLTLZI3Q7DTB34ZZXR5BDJHLTCBZ737A36YIF2YYS](https://testnet.steexp.com/contract/CD2CLL72DYV5W6LHLTLZI3Q7DTB34ZZXR5BDJHLTCBZ737A36YIF2YYS) |
| Router (one signature open) | [CBAKSYFO3HR5EA6L2ZRWATVQCV4CUZPG45GD3ADZEBZNCHCENO6MDQT2](https://testnet.steexp.com/contract/CBAKSYFO3HR5EA6L2ZRWATVQCV4CUZPG45GD3ADZEBZNCHCENO6MDQT2) |

The committee is 3 members with threshold 2. The price is 10000000 stroops of the native XLM contract.

| Job | Outcome | Kernel state | Open tx | Settle tx | Fee open / settle (stroops) |
| --- | --- | --- | --- | --- | --- |
| 2 | completed | Completed | [a158f729](https://testnet.steexp.com/tx/a158f729cc1d3ac92ac786d57ffd28e7439b87c1d5bc29167ef56f8542b1f99f) | [5fb9eb7c](https://testnet.steexp.com/tx/5fb9eb7cdd564bfe49ef9eafbd36b3334e0883d25c8b0dadf52ed0dcc9b6c048) | 13849402 / 397579 |
| 3 | rejected | Rejected | [187377ee](https://testnet.steexp.com/tx/187377ee51b522fd81a260fb274b6618fbc3853a16036de5dd5fb9da21b47c2b) | [734560b7](https://testnet.steexp.com/tx/734560b753b3672d268cf93be0a7d14c42ca6d801f4f4e8c0fa665bb3f2a0df0) | 13791714 / 18845 |
| 4 | declined | Rejected | [c3c4b078](https://testnet.steexp.com/tx/c3c4b078a6c787e74c7dc28f8353031b48dfeae8b3b3d1c28f58735ca2d30432) | [92798962](https://testnet.steexp.com/tx/927989621cf54cf40f2c218c7bad31b13593f7d2e0b2bc3a98599c9a7467aa0b) | 13790234 / 17039 |
| 5 | expired | Expired | [5876e757](https://testnet.steexp.com/tx/5876e7579a38228ee7eecfa86f92afd777092a81c2725b51fcc0c24640f8ba2f) | [828721c0](https://testnet.steexp.com/tx/828721c08835b21986a5b32f5a1d71abdb620833cae42f3fcc21f6718ff3769c) | 13788015 / 8472 |
| 6 | expired-after-late-submit | Expired | [2576e7a9](https://testnet.steexp.com/tx/2576e7a9d938e5f8a3a5ba5c473dd16a19cd2555e530fa73e7969972eb0f4e96) | [b1da5b1d](https://testnet.steexp.com/tx/b1da5b1d996bf31485e1a9d124d36a316bd1e486021c1b40f4aafbef1f669472) | 13798740 / 8489 |

Fees are `fee_charged` from `https://horizon-testnet.stellar.org/transactions/<hash>`, read on 2026-12-15. Job 2 settled 55 seconds after its open transaction (16:10:33Z to 16:11:28Z) with a vote window of 3600 seconds, because approvals reached the threshold. Hashes, ids and outcomes are in `docs/deployments.json`, `docs/jobs.json` and `docs/snapshot/testnet.json`.

Check it yourself, read only, no key. It replays the five recorded jobs and reads each one from the testnet RPC:

```
npm ci
npm run verify
```

It exits 0 when all five match the chain. The live check compares the kernel state, the work hash, the committee size, the threshold and the vote counts. Settle transaction hashes come from the snapshot and are not looked up on chain. The snapshot's own keccak256 is kept in `docs/snapshot/testnet.json.keccak256`, so a changed field is reported with `--offline` too. That hash is not a signature. Someone who rewrites the snapshot so that it still agrees with itself, and its hash file too, gets past the offline check. Then only the live check can tell, and only for the fields it compares. On 2026-12-23 it printed `RESULT: 5 recorded jobs checked` and five `live job N ... matches` lines.

### The seller on testnet

On 2026-12-21 I started `npm run serve` against the deployed contracts and drove one job through it from a client on the same machine. The buyer opened job 8, the served seller approved the committee and submitted, two members voted and the keeper finalized. Output, with long JSON bodies cut at the `...`:

```
$ npm run serve
seller listening on http://127.0.0.1:8402/explain (no X-ARL-Job header answers 402 with the terms)

GET /explain (no header) -> 402
{"x402Version":2,"accepts":[{"scheme":"arl-escrow","network":"stellar:testnet","amount":"10000000",...
buyer opened job 8 tx 5f439607a6c74514233d9e0a7e81b987ae11bd37874b704c1daf62eab8f112ad
GET /explain X-ARL-Job: stellar:testnet:CARPCOPSY5RUZ6UTCYSPAICCS5KLBAW7MH6PGHKBNANAPDPJCPJBKIZS:8 -> 200
{"version":"arl-explain/1","spec_hash":"0x6863ffbafe6fbd784d836ab6ef775744bc52c722f0fafa2e776af453444fb657",...
second request, same header, before settlement -> 409 {"error":"job already used"}
two members accepted and voted
keeper finalized tx 35d3015e0617011f4d5563647f811083a5cdd88701c4c9c6aca0065f3e3e6be2, kernel state Completed
replay same header -> 402 {"x402Version":2,"accepts":[...
```

The seller's own two transactions for job 8 are `0db70db814adf3ce41e2f698da9aa46a472c9e4cdd17c2789eca31514af85b5b` and `c3fe46c936c5772307d85d7fbcc1fee37a0921b42ebb7b0d6197aa8d1617ac21`. The members' accept and vote transactions for jobs 7 and 8 are listed with the other hashes in `docs/serve-check.json`. Job 7 also completed through the same server, but my first client run for it started the members before the seller approved the committee, so a member `accept` failed with `CommitteeNotApproved` (#13) and that client stopped. A second client run finished it. The client script was a scratch file and is not in this repository.

The explorer pages are a JavaScript app, so a plain request cannot confirm their content. On 27 December 2026 I opened every transaction and contract linked here and on the demo page in a browser, and each one showed its record. steexp gives ledger 6360326 as the creation of the kernel, which is 21 December. That is not when I deployed it: job 2 was already opened on it on 15 December in ledger 6265476. I link to steexp because stellar.expert refused my browser that day and showed "Transaction not found" for a transaction that Horizon returns. When it answers, the same ids are JSON at `https://api.stellar.expert/explorer/testnet/contract/<id>` and `/tx/<hash>`. The `wasm` field of the three contracts equals `kernelWasmHash`, `evaluatorWasmHash` and `routerWasmHash` in `docs/deployments.json`. An invalid id returns 400 and an unknown hash returns 404 there.

## Evidence by criterion

| Organizer criterion | Evidence | Where |
| --- | --- | --- |
| Working product (30) | Contracts build for wasm32v1-none on soroban-sdk 30.0.0. 35 evaluator tests, 5 router tests and the vendored kernel's own 27 tests pass. 15 of 18 upstream vectors pass offline, 3 out of scope. Five testnet jobs recorded and checked against the chain by `npm run verify` | Tests, Real vs mock |
| Innovation (25) | A threshold committee evaluator on the stellar-8183 kernel, which lists threshold evaluators as a non-goal. No other public Stellar implementation of that found by repo search on 2026-12-23. Other Stellar escrows do use juries or attestors, and they are compared | Prior art |
| Market fit (25) | Interoperability with an x402 scheme that is live on Base. No customer. Stated plainly | Market fit |
| Code quality (20) | One pure `tally` function makes the decision, called by `finalize`. `vote` only records a vote. Mutation check of the rejection rule. Vendored code kept unmodified in `vendor/`. New lines per file listed | Conformance, New lines of code |

Read-only commands, none needs a key:

```
npm ci && npm test
npm run check-vectors
npm run verify
npm run terms
```

`npm run verify` reads `docs/` and the public testnet RPC. `npm run terms` reads only `docs/deployments.json`. Last read of live state: 2026-12-27, from a fresh clone. `npm run verify` exited 0. On 2026-12-27 every transaction hash in this README, in `docs/jobs.json`, `docs/serve-check.json` and `docs/live-runs.json` answered on `https://horizon-testnet.stellar.org` as successful, with a time after 2026-12-14 16:00Z.

## Quickstart

Run the commands in How to run below. `npm test` is the one that matters first. Real output, no key. `check-vectors` is from 2026-12-15 and `verify` from 2026-12-27:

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

$ npm run verify
fixture.json: FIXTURE, not testnet evidence (3 jobs)
  job fixture-1 completed                 deliverable matches  tally matches  settle tx none, fixture
  job fixture-2 rejected                  deliverable matches  tally matches  settle tx none, fixture
  job fixture-3 declined                  deliverable n/a      tally n/a      settle tx none, fixture
testnet.json: recorded (5 jobs)
  job 2 completed                 deliverable matches  tally matches  settle tx 5fb9eb7cdd564bfe49ef9eafbd36b3334e0883d25c8b0dadf52ed0dcc9b6c048
  job 3 rejected                  deliverable matches  tally matches  settle tx 734560b753b3672d268cf93be0a7d14c42ca6d801f4f4e8c0fa665bb3f2a0df0
  job 4 declined                  deliverable n/a      tally n/a      settle tx 927989621cf54cf40f2c218c7bad31b13593f7d2e0b2bc3a98599c9a7467aa0b
  job 5 expired                   deliverable n/a      tally n/a      settle tx 828721c08835b21986a5b32f5a1d71abdb620833cae42f3fcc21f6718ff3769c
  job 6 expired-after-late-submit deliverable matches  tally n/a      settle tx b1da5b1d996bf31485e1a9d124d36a316bd1e486021c1b40f4aafbef1f669472
RESULT: 5 recorded jobs checked
  live job 2: kernel Completed, snapshot completed, votes 2 yes 0 no, matches
  live job 3: kernel Rejected, snapshot rejected, votes 0 yes 2 no, matches
  live job 4: kernel Rejected, snapshot declined, votes 0 yes 0 no, matches
  live job 5: kernel Expired, snapshot expired, votes 0 yes 0 no, matches
  live job 6: kernel Expired, snapshot expired-after-late-submit, votes 0 yes 0 no, matches
```

## How to run

Needs Node 22.13 or newer. One command starts the demo, with no key, no environment variables and no Rust:

```
npm ci && npm run demo
```

The other checks:

```
npm ci
npm test
npm run check-vectors
npm run verify
npm run demo
npm run terms
```

`npm run verify` and `npm run demo` replay `docs/snapshot/` and read each recorded job from the testnet RPC, so they need the network. Add `--offline` to skip the RPC. If testnet cannot be read they say so in one line and exit 4. With `--offline` and only the fixture present they exit 3 unless `--allow-fixture` is passed. `npm run terms` prints the 402 body from `docs/deployments.json`. `npm run serve` needs the six key aliases in RUNBOOK.md and your own deployment in `docs/deployments.json`. It listens on port 8402 unless `PORT` is set. Deploying and recording again is in RUNBOOK.md and needs your own keys. The contract tests need only Rust: `cargo test --locked --workspace`. Building the wasm needs the wasm32v1-none target and stellar CLI 30.0.1: `stellar contract build`.

## How it works

1. The buyer calls `router.open`. One signature covers `create_job`, `configure`, `set_budget` and `fund` on the kernel and the evaluator. The kernel `desc` is `arl-task:0x<task hash> <spec uri>`.
2. The seller answers an unpaid request with a 402 body in the `arl-escrow` terms. After the job exists it runs the checks of spec section 3, runs the policy, calls `approve_committee` and answers with the full result, `X-ARL-Job` and `X-ARL-Deliverable`. The answer goes out before any member votes and before its hash is on chain.
3. Each member calls `accept`, reads the spec bytes from the evaluator, re-runs the `explain_tx/1` policy against a pinned Horizon, and calls `vote`. My member code never reads the seller's answer. The contract cannot stop a member from seeing it or from copying the public work hash. My member code compares its own deliverable with the work hash the kernel holds.
4. The seller calls the kernel `submit` once `threshold` members accepted, and only if `now + voteWindow + margin < expires_at`.
5. Anyone calls `finalize`. Approvals reaching the threshold call `kernel.complete`. Rejections above `n - threshold` call `kernel.reject`. A window that ends with no decision also refunds. A decided approval that nobody finalizes before `expires_at` can lose the race to the kernel refund, so someone has to call `finalize` in time. I wrote `runKeeper` in `src/member.mjs` for this. In this repository only `npm run record-jobs` runs it.

The deliverable is `keccak256` of the RFC 8785 bytes of the result manifest. My buyer check `acceptBody` accepts a response body only if its keccak256 equals the work hash stored in the kernel. It is tested, but no program in this repository runs it.

Data structures: one persistent `Cfg(job_id)` entry and one `Spec(job_id)` entry per job, found by key. Votes are bit masks over the committee order, so a double vote is one bit test. There is no list of jobs or users anywhere in storage, so no call's cost grows with past use. Fees read from Horizon are in Live on testnet.

## Conformance

This is the `arl-escrow` v0.2.0 wire format and committee decision rules, without the dispute layer. `challengeWindow` and `bond` are `"0"`, which is outside the upstream `reexec-standard` policy (challenge 86400 to 259200 seconds, bond floor 100e18). A policy aware ARL client would refuse these terms.

- Terms carry every v0.2.0 field under the spec's name: `scheme`, `network`, `amount`, `payTo`, `extra.jobs`, `extra.evaluator`, `extra.specUri`, `extra.specHash`, `extra.committee`, `extra.threshold`, `extra.voteWindow`, `extra.challengeWindow`, `extra.bond`, `extra.expiresIn`.
- Extensions a spec client may ignore: `extra.asset` (the token contract id), `extra.profile` (`"stellar/1"`) and the spec bytes stored on chain.
- Extension, not verbatim: `X-ARL-Job` is `<network>:<contract>:<job id>`, for example `stellar:testnet:C...:17`, read from the right because the CAIP-2 network holds a colon. The spec form has three parts and a numeric chain id.
- Rejection rule follows upstream: rejected only once the threshold can no longer be reached, `rejections > n - threshold`. Approvals must name the kernel work hash. A rejection may name the zero hash or that work hash.
- Upstream vectors: `npm run check-vectors` prints "15 of 18 upstream vectors pass, out of scope: reexec-overturned, overturned-without-ruling, ruling-flag-mismatch". The vendored file's sha256 is `cb57bd0f70a3fc74dc52159e69ab0d191877dbc411e12ccc90ece952d1525a2f`, upstream arlcoin.io commit `3ce324e948`, Apache-2.0 notice in `vendor/arl-evidence-v0.2.0/LICENSE`. The port covers the settlement binding and committee decision checks. It does not port the document schema checks (`parseTask`, `parseProof`, `parsePolicy`).
- All 18 upstream vectors use n=3 and threshold 2, where the old rule `rejections >= threshold` and the upstream rule agree. No vector can tell them apart, so my own tests do: `rule_n4_t3_two_rejections_decide_rejected` and `rule_n5_t2_two_rejections_stay_pending_and_early_finalize_reverts`. I changed the rule to `rejections >= threshold` once and ran `cargo test --locked -p arl-evaluator`. Three tests failed (the `tally` unit test and those two). I restored it and all of them passed.

## Spec limits on Stellar

The spec's own section 7 lists four limits.

| Spec limit | Stellar answer | Proof |
| --- | --- | --- |
| Several transactions and gas for the client | `router.open` covers four kernel and evaluator calls under one buyer signature | In-env test `one_signature_covers_the_whole_open`. On testnet, job 2 opened in one transaction (`a158f729`, 1 operation, fee 13849402 stroops) |
| Terms do not carry `asset` | `extra.asset` is the token contract id and the buyer checks it against `kernel.get_token()` | Buyer test `asset pin: extra.asset must equal kernel.get_token()` |
| Committee acceptance is a transaction of its own | Unchanged here: `approve_committee` and each `accept` are separate calls. Folding the provider's approval into `router.open` is untested | none yet |
| Settlement takes the vote window | Unchanged in principle. Job 2 settled 55 seconds after its open transaction because approvals reached the threshold. A job with some votes and no decision waits for the window, which starts at the first vote. A job with no votes waits for expiry | Job 2's open and settle transactions in Live on testnet, ledgers 6265476 and 6265487 on Horizon |

## Real vs mock

| Part | Status |
| --- | --- |
| Evaluator and router contracts | Real code, run in the Soroban test environment against the real vendored kernel, and deployed to testnet on 2026-12-15. |
| Kernel | Real stellar-8183 source, unmodified, built on soroban-sdk 30.0.0 and deployed to testnet |
| Node tests for seller, buyer and member | Run against `FakeChain`, an in-memory test double in `test/helpers.mjs`. It is not the contracts. |
| Transaction fixtures | 20 public testnet transactions read from Horizon on 2026-12-15, kept in `test/fixtures/` |
| `docs/snapshot/fixture.json` | A FIXTURE built by script from those transactions. It is not a recorded testnet job and the tools print that label. `verify` exits 3 when it is the only thing checked. The recorded jobs are in `docs/snapshot/testnet.json`. |
| Live RPC reads (`src/rpc.mjs`) | `npm run verify` reads each recorded job from the kernel and the evaluator on the public testnet RPC and compares state, work hash and vote counts with the snapshot. `npm run rpc-check` also ran on 2026-12-15. |
| Demo page (`index.html`, `web/`) | Real recorded data for jobs 2 and 3. The steps come from `docs/steps.json`, which `npm run record-steps` read from Horizon on 2026-12-27, and from `docs/snapshot/testnet.json`. The button reads one job from the public testnet RPC in the browser, with the same code as `npm run verify`, and compares state, work hash, committee size, threshold, vote counts, amount, buyer and seller. The last three are recorded in `docs/deployments.json`, not in the snapshot. It also checks `docs/steps.json` against its hash file, which is not a signature either, against the snapshot on the fingerprint, the votes and the last transaction, and against `docs/deployments.json` on the money. It does not look up the linked transactions. These two parts are read only. |
| Run your own job (`src/live-job.mjs`, `src/wallet.mjs`, `web/live.mjs`), also `npm run try` | Real transactions on the deployed testnet contracts. Run alone, the page makes five throwaway accounts: the testnet faucet funds the buyer, and the buyer opens the other four. The job is to summarise the transaction that opened them. The page plays the buyer and the seller, does the work again from Horizon data, and you decide the votes. Run alone, one person holds every key, so it shows the contract at work and not an independent committee. For a vote from someone else see the next row. The keys are in memory only. The wrong seller changes the fee in its answer to 1. The tests use a stand in for the network. If a step fails or its transaction gets no answer for about 45 seconds, the page offers Try again. That carries on with the same job, after looking for the first transaction so it is never sent twice. Some failures take longer: over a minute if the server hangs before a transaction is sent, and five to six minutes if the network drops a transaction or if reading the chain hangs after the seller hands in. After a minute without progress the page says so and shows Stop waiting, which lets you start a new job. The job you left may still finish some steps in the background. Loading the Stellar code gives up after 45 seconds and asks you to reload. On 27 December 2026 I recorded six live jobs with it, numbers 9 to 12, 15 and 22. They are not the five jobs that `verify` checks, which are numbers 2 to 6. [Job 9](https://testnet.steexp.com/tx/53a3cd372c2b2fc517c1678f9f64053f83d7fb6a526b922a01a55cc6d80f3eb3) paid the seller and [job 10](https://testnet.steexp.com/tx/a223cc096274bc1dabfca15fcbbe55879381180d5b9757d3791f4e7e76f0d039) refunded the buyer, both from `npm run try`. [Job 11](https://testnet.steexp.com/tx/fb87ce4e2baf15e62b25240d7d2be7a4385fddf56f0364685865bcdeaedd5771) ran from the page in a desktop browser, with one no and two yes votes, and paid the seller. [Job 12](https://testnet.steexp.com/tx/5a1ae3bc96e90db6ff683855e9d91074faa05a62e8319a0da5dc8bd43fb2475d) also ran from the page and refunded the buyer. [Job 15](https://testnet.steexp.com/tx/271418c40bc22b8685f24ea5b627a037f1e4e2e3870b52c2da30f692febaba2a) and [job 22](https://testnet.steexp.com/tx/9f30f0803a340033b3c4eda546749333164c8d221425236b460b52b5ab3c48cb) did the same, and job 22 is the one filmed for the demo. Every transaction of those six is in `docs/live-runs.json`. The other jobs I opened from number 13 on are test runs made while checking the page. I left three of them unfinished on purpose. In job 19 I blocked an answer. In job 31 all three votes are in and I never triggered the refund. There I tested that its reviewer goes on to the next job. In job 33 I dropped the answer to the opening call, and the second try opened no second job. The fee shown at the end counts the contract calls and leaves out the faucet and account setup. |
| A reviewer in another browser (`web/review.mjs`), on the same page | Real transactions on the same contracts. The second browser makes one key and a link that holds only its public address. The job opened from that link gives that address the first of the three seats, and the job's page has no key for it. The second browser finds the job from the contract's events, joins, reads the request from the contract and the transaction from Horizon, does the work again and shows whether the fingerprints match. Its person then votes, with a transaction it signs itself. The job's page learns of the vote from the chain. If the other person does not come, the job's page can go on without them, and a late vote still counts while the job is open. If the two votes cast there differ, only the other person can decide, so the page waits for them and also offers a new job. The person who runs the job still holds two of the three votes, enough to decide alone, so this shows separate keys and not a neutral committee. On 28 December 2026 I recorded three jobs this way with two tabs of one browser, and I pressed the buttons in all of them. [Job 28](https://testnet.steexp.com/tx/7106f47a73fccbbc595364c37824cfb122d9a0d0d6bc76ab43b28074d9b7bdca) paid the seller. [Job 29](https://testnet.steexp.com/tx/7ce8cbc1d3af1eed2a482faead91700d2a65095860f42ef1152724d347b27081) refunded the buyer. The vote of reviewer 1 is a transaction signed by its own account, [yes](https://testnet.steexp.com/tx/dcf93a1e3c0b263d6a6c3d2aaf496fbf0fbbe143cbc5d7405b98094b728f128a) in the first and [no](https://testnet.steexp.com/tx/32d0df74ede81d9fb53f5f58c49ad361a1c3e7f160f3f2a6f01c215f686a9d82) in the second. In [job 30](https://testnet.steexp.com/tx/cb1a691a91f4b5de472bec1e267671c35c6a251e355f2559128ae8ec27f7cec6) the two votes on the job's page differed, and [the vote of reviewer 1](https://testnet.steexp.com/tx/20b19d367809448d29b56cd624e8616c5335f82fff9c08fec6ca5bbedfeb5313) decided that the seller was paid. All their transactions are in `docs/live-runs.json`. Both tabs must stay open. The key is lost when its tab closes. |
| Signing and sending (`src/cli.mjs`), `npm run deploy`, `npm run record-jobs` | Ran against testnet on 2026-12-15 and produced `docs/deployments.json`, `docs/jobs.json` and `docs/snapshot/testnet.json`. The recorded jobs were not the first attempt: job 1 was opened earlier with my keys and never finished, see Limits. They shell out to the `stellar` CLI with key aliases and never touch a key. `npm run serve` ran against the deployed contracts on 2026-12-21, see The seller on testnet. |
| Committee in the five recorded jobs, 2 to 6 | I ran every side: the admin, seller, buyer and three member keys are all mine, and no job had more than two votes. It is a protocol demonstration, not an independent committee |

## Prior art

Group decisions over escrow are not new on Stellar. Pacta, PassGate and Even below are other entries in this hackathon that do it in their own way. What I found nowhere else on Stellar is a committee that plugs into the ERC-8183 kernel as its evaluator and speaks the `arl-escrow` terms.

The Pacta, PassGate and Even rows were read on 2026-12-23. Every other row was read on 2026-12-15 (README through the GitHub API, or the thread comment for AgentKoin). "Not mentioned" means the string `8183` and `arl-escrow` do not appear in that README.

| Project | What releases the money | Committee or threshold on chain | ERC-8183 or `arl-escrow` |
| --- | --- | --- | --- |
| This build | Committee evaluator contract, threshold votes on chain | Yes, 3 to 7 members | Uses stellar-8183, speaks the v0.2.0 wire format |
| [trionlabs/stellar-8183](https://github.com/trionlabs/stellar-8183) | "a designated trusted address, not an arbitration system" (its README) | No. Its non-goals list "disputes or arbitration, threshold evaluators" | It is the ERC-8183 kernel |
| [ARL Protocol spec v0.2.0](https://github.com/armanalabsai/arlcoin.io/blob/3ce324e948/spec/x402-arl-escrow/v0.2.0/README.md) | Staked committee evaluator, challenge window, arbiter | Yes, on Base | Defines the scheme |
| [AgentKoin](https://github.com/x402-foundation/x402/issues/4593#issuecomment-7458757916) (Base, from a thread comment) | One staked evaluator per job | No | ERC-8183 style, per that comment |
| [ralphcoins/pacta](https://github.com/ralphcoins/pacta) | Client approval or a ledger deadline. A dispute goes to a jury with stakes, by commit and reveal vote | Yes, a jury, for disputes only | Not mentioned |
| [17291856/passgate](https://github.com/17291856/passgate) | k signatures from up to 10 attestors who ran a hidden testbench, checked by the contract in one claim | Yes, k of n signatures | Not mentioned |
| [Even](https://github.com/Ckryzx/Even) | An "on-chain arbitration panel for escrow disputes", per its one line entry description | Yes, per that line. The repository answered 404, so I could not read more | Unknown |
| [Trestly-team/trestly-contract](https://github.com/Trestly-team/trestly-contract) | Dispute window, then one designated arbiter | No | Not mentioned |
| [dmustapha/verdikt](https://github.com/dmustapha/verdikt) | Automated quality checks, verdicts recorded on chain | No | Not mentioned |
| [crypto-mma/orbittoll](https://github.com/crypto-mma/orbittoll) | A schema valid HTTP 200 plus a receipt the contract verifies | No | Not mentioned |
| [Pactwright/Pactwright-contracts](https://github.com/Pactwright/Pactwright-contracts) | A verifier's signed ed25519 verdict | No, one verifier | Not mentioned |
| [bilgin-kocak/fermata-stellar](https://github.com/bilgin-kocak/fermata-stellar) | A registered verifier's signed ed25519 verdict | No | Not mentioned |
| [Veetor4x/Reddo](https://github.com/Veetor4x/Reddo) | The provider's own signed receipt | No | Not mentioned |
| [accensa/accensa-contracts](https://github.com/accensa/accensa-contracts) | Receipt anchoring and a policy bounded refund vault | No | Not mentioned |
| [SorobanAgents/agentslash](https://github.com/SorobanAgents/agentslash) | Its diagram shows an m-of-n validator vote, but its contract calls `slash_stake` and `release_bond` take one `auditor` address | Not on chain, per its README | Not mentioned |

Search on 2026-12-23 through the GitHub repository search API: `arl-escrow stellar`, `threshold evaluator soroban`, `8183 soroban` and `x402 committee soroban` gave 0 results each, and `8183 stellar` gave only trionlabs/stellar-8183. The control query `stellar escrow` gave 942 results, so the endpoint answers. On 2026-12-28 I searched the names and one line descriptions of the 1506 entries listed for this hackathon, my own included, and none names ERC-8183 or `arl-escrow`. In the same search 233 mention escrow, so escrow itself is common here. Several of those also use a verifier, a jury or an arbiter. The wording is "no other public Stellar implementation found by repo search on 2026-12-23". It is not a claim to be first. stellar-8183 is credited as the kernel source. I did not read the code of the other projects, only their READMEs.

## Market fit

**Who it is for.** A buyer and a seller who agree on a job whose result others can check by running it again, and who do not want either side to be the judge. A job names 3 to 7 reviewers and how many must agree. In my seller the terms carry that list and the buyer signs it on chain. No reviewer can accept until the seller approves it on chain. The money moves when enough reviewers agree, or goes back. For small jobs a direct payment is the better choice, for the reason below.

**What a job costs.** Fees set the smallest job this makes sense for, so I measured them. Almost all of the cost is storage rent, not computation.

| Prices from | Open | Accept, submit and vote | Settle | Whole job | Code upkeep per day |
| --- | --- | --- | --- | --- | --- |
| mainnet settings | 2678324 | 172041 | 1057633 | 3907998 | 3144329 |
| testnet settings | 3623900 | 183741 | 229079 | 4036720 | 3513373 |

Values are stroops, for an approved job with 3 members and 2 votes. These are estimates from the deployed contract code run in the SDK's test host, with rent settings read from each network on 2026-12-22. Nothing here ran on mainnet. The code upkeep is paid by the next job after a quiet spell, so jobs on the same day share it. Job 7 opened 94784 ledgers after the job before it and cost 107776396 to open. Settling it cost another 61970753, about 6.2 XLM, against 748375 for job 8. Job 8 opened 13 ledgers later and cost 30388300. Scaled to the rent job 8 paid, my estimate of the open call's upkeep for that gap is about 18 percent above the difference between the two. Other fees use the SDK's mainnet snapshot of 2026-07-10. Left out are transaction size and history fees, the small fee for writing lifetime extensions, and the one time cost of deploying and first extending the code.

At those mainnet prices a day with one job costs 0.39 XLM for the job plus 0.31 XLM of upkeep, about 0.71 XLM. That is 5 percent of a 14 XLM job, and rarer jobs need to be larger. With ten jobs in a day the upkeep is split ten ways and each costs about 0.42 XLM, or 5 percent of an 8.4 XLM job. The 1 XLM jobs recorded on testnet are far below that and only show the protocol.

The rent price is the main risk. It stays at the minimum until the network's stored state reaches about two thirds of its target, then rises. On 2026-12-22 mainnet held about 57 percent. At the full target the price is ten times higher, and a single job in a day would cost about 6.9 XLM. The recorded testnet jobs cost more than the table because, I infer, testnet's price was higher on those days. I did not record the price then. The open call simulated on testnet on 2026-12-22 asked for 9177082, including 33864 quiet ledgers of upkeep and the RPC's safety margin.

To repeat the table you need Rust and the stellar CLI. Fetch the three deployed contracts and run the report:

```
mkdir -p /tmp/wasm
for c in kernel:CARPCOPSY5RUZ6UTCYSPAICCS5KLBAW7MH6PGHKBNANAPDPJCPJBKIZS evaluator:CD2CLL72DYV5W6LHLTLZI3Q7DTB34ZZXR5BDJHLTCBZ737A36YIF2YYS router:CBAKSYFO3HR5EA6L2ZRWATVQCV4CUZPG45GD3ADZEBZNCHCENO6MDQT2; do
  stellar contract fetch --network testnet --id "${c#*:}" --out-file "/tmp/wasm/${c%%:*}.wasm"
done
WASM_DIR=/tmp/wasm cargo test --locked -p arl-router fee_report -- --ignored --nocapture
```

**Why not a shared signature account.** If the reviewers can simply co-sign one payment, a Stellar multisig account is cheaper and simpler. Claimable balances and time bounds can add deadlines without a contract. This design combines a refund that anyone can trigger after expiry with recorded votes on the exact work hash, a committee chosen per job and no new account.

**Why Stellar.** Three things about the network and one existing contract shape this design.

- One signature opens a job. Soroban passes a buyer's approval down through nested contract calls, so `router.open` creates the job, sets the reviewers and locks the money in one transaction. The `arl-escrow` spec lists needing several transactions as a limit, see Spec limits on Stellar.
- The escrow holds XLM itself. Fees are paid in the same coin, so a buyer needs no second token to start.
- A group can decide quickly. Job 2 went from opened to paid in 55 seconds, with two reviewers voting in between, each in a transaction of their own. I held every key, so this is the speed of the network and not of people.
- An open source job contract for Stellar already existed. stellar-8183 gives each job one address that decides, and leaves how it decides to others. This puts a group behind that address without changing the contract.

**What is missing.** A service that already speaks `arl-escrow` on Base can reuse the same fields and flow on Stellar. Its policy aware clients would still refuse the zero bond and challenge window, see Conformance. A team that adopted the stellar-8183 kernel gets a threshold evaluator for it.

The x402 proposal thread (x402-foundation/x402 issue 4593) had 17 comments on 2026-12-15, read through the GitHub API. Its five distinct commenters are the author (armanalabsai), a second implementer on Base (kemppelinvestments-del for AgentKoin), two independent checkers (TheAliphant replayed an AgentKoin job, babyblueviper1 recomputed the arl-evidence vectors) and zambodotdev, who reviewed the spec. It has 0 mentions of Stellar or Soroban. There is no paying customer and no stated Stellar demand.

## Tests

| Suite | Command | Count |
| --- | --- | --- |
| Evaluator | `cargo test --locked -p arl-evaluator` | 35 |
| Router | `cargo test --locked -p arl-router` | 5 |
| Vendored kernel, upstream's own | `cargo test --locked -p stellar-8183-commerce` | 27 |
| Node | `npm test` | 219 |

The Node suite covers the demo page's steps, its check, the job a visitor runs and the reviewer in another browser, including a changed snapshot and an unreachable testnet, without opening a browser. It also includes the `X-ARL-Job` right to left parser, one failing test per seller check of spec section 3, the 409 reuse test, the 8c submit refusal, the buyer's asset, contract, wasm hash and `keccak256(body)` refusals, and a determinism test: 3 runs over 20 transactions give identical manifests.

## Limits

- No dispute layer. No challenge window, no bond. Members are not paid and post no bond.
- A buyer who controls `n - threshold + 1` members gets free service.
- A seller who controls `threshold` members can be paid for wrong work. The contract cannot prove that a member did the work, because the work hash is public and can be copied into a yes vote.
- The seller sends the full answer before any vote. A buyer keeps it even if the job ends in a refund.
- An approved job that nobody finalizes before `expires_at` can still be refunded.
- Opening each of jobs 2 to 8 cost more than the work it paid for. The five jobs of 2026-12-15 cost about 13.8 million stroops each against a price of 10 million, and jobs 7 and 8 cost 107776396 and 30388300. Settling job 7 cost 61970753 more, so that 1 XLM job cost about 17 XLM in those two transactions. Market fit gives the job size where the cost makes sense.
- The `X-ARL-Job` header is not signed. Job ids are public, so someone else can send a funded job's header first. They get the answer. The buyer then gets a 409 while the job is still Funded, and a 402 once the work is submitted.
- A standard x402 client cannot pay this scheme. A buyer has to open the job on chain with `router.open` or the four separate calls. In this repository only `npm run record-jobs`, `npm run try` and the demo page do that, each for accounts it controls. `src/buyer.mjs` checks terms and answers and never opens or funds a job.
- Only the seller has a start command. I ship no command that starts a buyer or a member on its own. The demo page can act as one reviewer for a job opened from its link. The served seller is set up for one request with one fixed member list.
- After `expires_at` the kernel lets anyone refund a Funded or Submitted job. A job submitted near expiry can be refunded while votes are open. The seller refuses to submit unless `now + voteWindow + margin < expires_at`, the evaluator refuses `accept` and `vote` past `expires_at`, and the test `accept_and_vote_are_refused_past_expiry_and_the_kernel_refund_wins` shows the refund winning.
- My design choice: the vote window starts at the first `vote`, because the kernel stores no submit time. A submitted job that nobody votes on can only be refunded by the kernel's `claim_refund` after expiry.
- My design choice: `spec_hash` is stored as given and the contract does not check it against the spec bytes. The hash function is not pinned, and I would rather state no check than an unproven one. The seller compares it with the hash in its terms. Neither the seller nor my member code checks it against the spec bytes, so a buyer can put a different transaction in the bytes under the same hash, and the seller explains that one for the same price.
- My design choice: a member must `accept` before it can `vote`.
- The manifest stays off chain. `verify` can show that recorded manifests match the chain, not that the buyer received them.
- Only small deterministic results. The policy is `explain_tx/1`, one transaction summary.
- `npm run check-vectors` does not port the document schema checks.
- `configure` refuses a vote window above 2592000 seconds (30 days), and the seller refuses a job whose on chain `voteWindow` differs from the terms.
- Testnet only. Nothing is audited.
- A rebuild gives other wasm hashes unless the compiler matches. The deployed contracts carry Rust 1.93.0 in their metadata (`stellar contract info meta`). On 2026-12-23 I rebuilt the same source with Rust 1.100.1 and all three hashes differed from `docs/deployments.json`. I have not repeated the build with 1.93.0 from a fresh clone, so I do not claim a reproducible build.
- `docs/jobs.json` lists open and settle transactions only. `voteTxs` is empty for all five jobs. `docs/steps.json` has every transaction of jobs 2 and 3, votes included, and the demo page links them. For jobs 4 to 6 only the open and settle transactions are linked. Approval and rejection counts are read from the evaluator contract.
- The five jobs start at job id 2. Job 1 on the kernel is not one of them. It is an unfinished job of mine. On 2026-12-15 my buyer key opened it at 15:56:33Z, my seller key approved the committee and two of my member keys accepted by 15:56:48Z. Nothing was submitted, and the kernel showed it as Funded with no work hash and an expiry of 2026-12-16 15:56:28Z. Job 2 opened at 16:10:33Z. Commit `a5b5af2`, dated 16:10:44Z, changed how an empty `--opt` is passed to `submit`, the next step job 1 never reached. I kept no log of that attempt, so I do not state its cause.
- The explorer pages cannot be confirmed by a plain request, see Live on testnet.
- Replay protection lives in memory only. The seller keeps the job ids it already answered in a `Set` (`src/seller.mjs`), so a restart forgets them and a job still open on chain could be answered again.
- 3 of the 18 upstream vectors do not pass: `reexec-overturned`, `overturned-without-ruling` and `ruling-flag-mismatch`. All three need the arbiter ruling, which is not built.
- Jobs 7 and 8 come from the serve run on 2026-12-21 and are listed in `docs/serve-check.json`, not in `docs/jobs.json`. `npm run verify` checks jobs 2 to 6 only.

## Integrity checklist

- Vendored, unmodified, one commit each: `vendor/stellar-8183` at `97363501078154c65179208985e56ebb3b326ec7` (MIT), `vendor/arl-evidence-v0.2.0` at `3ce324e9487ad0ac88ce8e9537128aeea2ffe377` (Apache-2.0) and `vendor/stellar-sdk-17.5.0`, the browser build of the Stellar SDK that the demo page loads (Apache-2.0). See each `VENDORED.md`.
- Vector file pin: sha256 `cb57bd0f70a3fc74dc52159e69ab0d191877dbc411e12ccc90ece952d1525a2f`, checked by `npm run check-vectors` and a test.
- First commit time: `git log --reverse --format=%cI | head -1`.
- No secrets: `git grep -nE 'S[A-Z2-7]{55}'` returns nothing.
- Deployed ids, wasm hashes and transaction hashes: `docs/deployments.json`, `docs/jobs.json`, and the table in Live on testnet. The `wasm` field of each contract on the explorer API equals the hash in `docs/deployments.json`.
- Node packages are installed at exact versions from `package-lock.json`.

## Prior work

The hackathon counts work from 2026-12-14 16:00Z. Every commit in this repository is later. The first is `ecfef67` at 2026-12-15T04:31:47Z. List them all with `git log --format='%h %aI %s'`. The contracts were deployed on 2026-12-15. Jobs 2 to 6 ran that day, jobs 7 and 8 on 2026-12-21, jobs 9 to 12, 15 and 22 on 2026-12-27, and jobs 28 to 30 on 2026-12-28.

Work this build uses that existed before the start:

- [trionlabs/stellar-8183](https://github.com/trionlabs/stellar-8183), the ERC-8183 kernel, MIT, vendored unmodified at `97363501078154c65179208985e56ebb3b326ec7` (committed 2026-08-17) in `vendor/stellar-8183`.
- The `arl-escrow` v0.2.0 spec and its evidence vectors from [armanalabsai/arlcoin.io](https://github.com/armanalabsai/arlcoin.io), Apache-2.0, vectors vendored unmodified at `3ce324e9487ad0ac88ce8e9537128aeea2ffe377` (committed 2026-12-11) in `vendor/arl-evidence-v0.2.0`.
- My own design notes and prior art search from 2026-12-10 and 2026-12-11. They are prose, not code, and are not in this repository.

## New lines of code

Code written here, vendored code excluded. Regenerate with `npm run loc`.

| File | Lines |
| --- | --- |
| contracts/evaluator/src/lib.rs | 476 |
| contracts/evaluator/src/test.rs | 765 |
| contracts/router/src/lib.rs | 156 |
| contracts/router/src/test.rs | 331 |
| src/arl-job.mjs | 33 |
| src/buyer.mjs | 47 |
| src/chain.mjs | 32 |
| src/check-vectors.mjs | 58 |
| src/cli.mjs | 79 |
| src/compare.mjs | 52 |
| src/deliverable.mjs | 9 |
| src/demo.mjs | 8 |
| src/deploy.mjs | 95 |
| src/evidence.mjs | 84 |
| src/horizon.mjs | 10 |
| src/jcs.mjs | 22 |
| src/keccak.mjs | 90 |
| src/live-job.mjs | 136 |
| src/loc.mjs | 25 |
| src/member.mjs | 85 |
| src/policy.mjs | 54 |
| src/record-jobs.mjs | 180 |
| src/record-steps.mjs | 70 |
| src/rpc-check.mjs | 16 |
| src/rpc.mjs | 100 |
| src/seller.mjs | 136 |
| src/serve.mjs | 45 |
| src/terms-cli.mjs | 19 |
| src/terms.mjs | 90 |
| src/try.mjs | 79 |
| src/verify.mjs | 83 |
| src/wallet.mjs | 157 |
| test/adapters.test.mjs | 252 |
| test/buyer.test.mjs | 68 |
| test/check-vectors.test.mjs | 49 |
| test/docs.test.mjs | 44 |
| test/hash.test.mjs | 40 |
| test/helpers.mjs | 176 |
| test/job-header.test.mjs | 33 |
| test/keeper.test.mjs | 86 |
| test/live-job.test.mjs | 128 |
| test/live-page.test.mjs | 358 |
| test/member.test.mjs | 94 |
| test/page.test.mjs | 260 |
| test/record-jobs.test.mjs | 130 |
| test/record-steps.test.mjs | 58 |
| test/review.test.mjs | 752 |
| test/seller.test.mjs | 150 |
| test/terms.test.mjs | 77 |
| test/verify.test.mjs | 155 |
| test/wallet.test.mjs | 288 |
| web/style.css | 95 |
| web/live.mjs | 257 |
| web/page.mjs | 113 |
| web/review.mjs | 229 |
| web/sdk.mjs | 11 |
| web/story.mjs | 157 |
| index.html | 97 |
| total | 7779 |

## Future roadmap

- Link every transaction of jobs 4 to 6 too, as `docs/steps.json` does for jobs 2 and 3.
- Fold the provider approval into `router.open`.
- Add a dispute layer with a challenge window and a bond.

## Hackathon deliverables

- Organizer page: https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail
- Demo page: https://manderson240.github.io/stellar-full-orbit/
- Public repo with this README, How to run and the honesty sections above.
- Contract ids and transaction hashes: Live on testnet above.
- Demo video: [docs/stellar_orbit_demo.mp4](https://raw.githubusercontent.com/manderson240/stellar-full-orbit/main/docs/stellar_orbit_demo.mp4), 2560x1440, 152 seconds, narrated by a local text to speech voice. It shows job 22 running on the demo page and real `npm run verify` output. The wait while the job opens is played at 4x and marked.

## License

MIT, see `LICENSE`. Vendored code keeps its own licenses in `vendor/`.
