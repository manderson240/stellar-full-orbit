# Runbook: from keys to recorded testnet jobs

Run these in a terminal in this folder. These are the steps behind the deployment on 2026-12-15. To repeat them with your own keys, start from empty files as step 3 says, because this repository already holds my ids and jobs. The deployed ids and the five recorded jobs are in `docs/`. To only check them, run `npm run verify`, which needs no key. The "expected" lines for steps 3 and 4 describe what the code prints. Only step 5 was re-run and captured on 2026-12-15.

## 0. What you need

Node 22.13 or newer, Rust with the `wasm32v1-none` target, and stellar CLI 30.0.1 in `PATH` (`stellar --version`). `npm ci` first.

## 1. Create the six keys (you, once)

The CLI keeps the secrets. This code only ever passes the alias name.

```
for a in sfo-admin sfo-seller sfo-buyer sfo-m1 sfo-m2 sfo-m3; do stellar keys generate $a --network testnet --fund; done
```

Check: `stellar keys address sfo-admin` prints a `G...` address for each alias. If `--fund` fails, fund each address from `https://friendbot.stellar.org?addr=<address>`.

## 2. Check the read path (no key needed)

```
npm run rpc-check
```

Expected: a ledger close time, `native SAC symbol native`, a `0x` plus 64 hex wasm hash for the public contract, and the control line `... is not a wasm contract`.

## 3. Deploy

Start from empty files. The committed ones hold my deployment and my five jobs, and both `deploy` and `record-jobs` refuse to write over them. This copies the empty deployment file in and moves the recorded jobs aside:

```
cp test/fixtures/deployments.pending.json docs/deployments.json
mkdir -p target/old-run
mv docs/jobs.json docs/snapshot/testnet.json docs/snapshot/testnet.json.keccak256 target/old-run/
```

Then deploy:

```
npm run deploy
```

Expected lines, in order: `aliases found: sfo-admin, sfo-seller, sfo-buyer, sfo-m1, sfo-m2, sfo-m3`, three `building ...` lines, then `kernel: C...`, `evaluator: C...`, `router: C...`, and `wrote docs/deployments.json and docs/spec.json`.

- A missing alias stops it first, naming the alias and the command to create it.
- Each contract id is written to `docs/deploy.partial.json` once the CLI returns it. If the run dies, run `npm run deploy` again and it resumes from that file without redeploying the contracts named there. If the CLI sent a deploy and then failed, for example on a timeout, that contract may exist on testnet but is not in the file, and the rerun deploys another one. The file also records the network and the sha256 of the built kernel wasm. If either differs on a rerun it refuses and tells you to delete the file. The file is removed when everything is written.
- A filled `docs/deployments.json` stops it with "already filled". Start from empty files as above. `git checkout docs/` brings my recorded files back.
- The kernel token is the native XLM contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`.

Then check the terms and the contracts:

```
npm run terms
```

Expected: a JSON 402 body with `scheme` `arl-escrow`, your kernel id as `extra.jobs` and your evaluator id as `extra.evaluator`. The router is not part of the terms.

## 4. Record the five jobs

```
npm run record-jobs
```

It took about 7 minutes on 2026-12-15, because two jobs must pass their 150 second expiry. Expected log: `approved: opened job N`, `N: completed, kernel state Completed`, then `rejected` (kernel state Rejected), `declined` (Rejected), `expired` (Expired) and `late-submit` (Expired), and the closing line `five jobs recorded.`

It writes `docs/jobs.json` (ids, outcomes, open and settle tx hashes), `docs/snapshot/testnet.json` and its hash in `docs/snapshot/testnet.json.keccak256`. Each job is written once the kernel shows its expected end state. If a job ends any other way, the run stops with an error and does not write it. `docs/jobs.json` says `partial` until all five exist, then `recorded`. A failure keeps the earlier jobs. Run `npm run record-jobs -- --resume` to add only the kinds missing from the file. A job that had started but was not written yet is opened again as a new job. If the CLI sent the closing transaction and then failed, the settle hash can be `null`. Without `--resume` it refuses to run over a jobs.json that already holds jobs. With `--resume` it refuses unless the jobs file and the snapshot name the same network, kernel and evaluator as `docs/deployments.json`.

The demo page also reads `docs/steps.json`. `npm run record-steps` rebuilds it, with its hash in `docs/steps.json.keccak256`, from public Horizon data. It needs no key and sends nothing.

## 5. Verify and replay

```
npm run verify
npm run demo
```

Expected: the fixture block, then a `testnet.json: recorded (5 jobs)` block with `deliverable matches` and `tally matches` where they apply, five `live job N: kernel ... matches` lines read from the RPC, and `RESULT: 5 recorded jobs checked`. Exit code 0.

Exit codes: 0 checked, 1 a mismatch, 2 not deployed, 3 only the fixture was checked (pass `--offline --allow-fixture` to accept that), 4 testnet could not be read.

## 6. Serve the seller (optional)

```
npm run serve
```

Expected: `seller listening on http://127.0.0.1:8402/explain`. A request with no `X-ARL-Job` header answers 402 with the terms.

## 7. Then

Commit `docs/deployments.json`, `docs/spec.json`, `docs/jobs.json`, `docs/snapshot/testnet.json` and `docs/snapshot/testnet.json.keccak256` by name. A test checks that every id and hash written in the README, the BUIDL file and this runbook appears in those files, in `docs/serve-check.json` or in `docs/live-runs.json`. The one exception is the sha256 of the upstream vectors file, which is pinned in `src/check-vectors.mjs`. After your own deployment the README and the BUIDL file still name my ids, so that test fails until you replace them.

## If a CLI call fails

The deploy and the five jobs on 2026-12-15 went through this adapter, so the flag names, the empty `--opt '""'` and the transaction hash line worked with stellar CLI 30.0.1. A plain empty string was replaced by `'""'` in commit `a5b5af2`. If a call fails on your run, the CLI's own error text is normally in the failure message or in a `seller:` line above it. Check it against `src/cli.mjs`.
