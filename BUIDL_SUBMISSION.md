# Stellar Full Orbit: DoraHacks BUIDL submission

**Hackathon**: Stellar Hacks: Full Orbit (DoraHacks)
**Track**: No theme, any Stellar build
**Repository**: https://github.com/manderson240/stellar-full-orbit

This is the text I paste into the DoraHacks build form, kept in the repo so it stays in step with the code. Status on 2026-12-27: deployed on Stellar testnet. Jobs 2 to 6 are recorded and still match the chain, and the demo page opens new ones. A committee decides on chain whether the money is released, and `npm run verify` checks the jobs against the chain with no key.

## Form fields

### Name
```text
Stellar Full Orbit
```

### Brief description (145 characters)
```text
Escrow on Stellar for work a buyer cannot judge alone. Both sides agree on a group of reviewers, and the group's vote decides who gets the money.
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
- Demo page: https://manderson240.github.io/stellar-full-orbit/
- GitHub: https://github.com/manderson240/stellar-full-orbit
- Organizer page: https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail
- Architecture diagram: https://raw.githubusercontent.com/manderson240/stellar-full-orbit/main/docs/architecture_diagram.png
- Demo video: https://raw.githubusercontent.com/manderson240/stellar-full-orbit/main/docs/stellar_orbit_demo.mp4
- Kernel contract: https://testnet.steexp.com/contract/CARPCOPSY5RUZ6UTCYSPAICCS5KLBAW7MH6PGHKBNANAPDPJCPJBKIZS
- Evaluator contract: https://testnet.steexp.com/contract/CD2CLL72DYV5W6LHLTLZI3Q7DTB34ZZXR5BDJHLTCBZ737A36YIF2YYS
- Router contract: https://testnet.steexp.com/contract/CBAKSYFO3HR5EA6L2ZRWATVQCV4CUZPG45GD3ADZEBZNCHCENO6MDQT2
- Job table with open and settle transaction links: README.md, section Live on testnet

### Contact
- Telegram: `manderson240`
- Discord: `miked238725`

## Description

Escrow on Stellar for work a buyer cannot judge alone. Both sides agree on a group of reviewers, and the group's vote decides who gets the money.

### See it work

- **[Open the demo page](https://manderson240.github.io/stellar-full-orbit/)** and follow one real testnet job in five steps, on a phone or a laptop, with no wallet and no install. Each step links its transactions, and a button compares the recorded job with the live chain.
- **Then run your own job on the same page.** It opens a new job on Stellar testnet with free test money. Pick an honest seller or one who changes the answer, see the same work done again, and cast the reviewers' votes. The contract pays the seller or refunds the buyer, and each step links its transaction. If a step fails or its transaction gets no answer, the page offers Try again, which carries on with the same job. If a wait passes a minute without progress, the page says so and lets you stop and start a new job. I recorded six of these live jobs on 27 December 2026, numbers 9 to 12, 15 and 22, four from the page and two with `npm run try`. Two paid the seller and four refunded the buyer.
- **Let a second person vote.** On the same page, Be a reviewer makes a key in another browser or on another phone and gives a link for the browser that runs the job. That reviewer does the work again from the chain, compares the fingerprints and signs their own vote. The person who runs the job still holds the other two votes. In job 30 those two votes differed, and [the vote signed in a second browser tab](https://testnet.steexp.com/tx/20b19d367809448d29b56cd624e8616c5335f82fff9c08fec6ca5bbedfeb5313) decided that the seller was paid. I pressed the buttons in both tabs.
- Watch the [demo video](https://raw.githubusercontent.com/manderson240/stellar-full-orbit/main/docs/stellar_orbit_demo.mp4), 2 minutes 32 seconds long.
- Run `npm ci && npm run demo`. It needs Node, but no wallet and no key. It replays five recorded testnet jobs and compares each one's state, work hash and vote counts with the live chain.
- Jobs 2 to 6, which `npm run verify` checks, show five different endings: paid, rejected, declined by the seller, expired, and delivered too close to the deadline for a vote. One paid job: [opened](https://testnet.steexp.com/tx/a158f729cc1d3ac92ac786d57ffd28e7439b87c1d5bc29167ef56f8542b1f99f), then [paid out](https://testnet.steexp.com/tx/5fb9eb7cdd564bfe49ef9eafbd36b3334e0883d25c8b0dadf52ed0dcc9b6c048) 55 seconds later.

### Why I built this

Software now buys small jobs from other software: a data lookup, a report, a check on a transaction. The buyer often cannot tell whether the answer is right. If it pays first, a bad seller keeps the money. If it pays later, a bad buyer may never pay. Many escrows hand the decision to one trusted address, so both sides have to trust that one party.

### What I built

Stellar Full Orbit lets a small group decide. A job names 3 to 7 reviewers and how many must agree. The buyer signs that list on chain, and no reviewer can accept the job until the seller approves the list too. Once enough reviewers vote yes, anyone can release the money to the seller. If they reject the work, or the job reaches its deadline before the money is released, the buyer can get it back.

It is for people who trade work that can be checked by doing it again, and who do not want either side to be the judge.

Other developers can reuse it. A job on the same stellar-8183 contract can name mine as its judge, and the README shows the calls.

### How it works

1. The buyer signs once. That one signature creates the job, names the reviewers, sets the price and locks the money.
2. The seller does the work and approves the reviewers. A fingerprint of the answer goes on chain.
3. My reviewer code reads the request from the chain, does the job itself, and votes yes only if its own fingerprint matches.
4. Once the vote is decided, anyone can trigger the payout or the refund. A payout has to be triggered before the job's deadline, or a refund can win.

### What is new

- **Reviewers can repeat the work, so a vote need not be an opinion.** Nothing forces them to. The contract refuses a yes vote for any answer other than the one the seller delivered.
- **It adds group decisions to a shared design.** ERC-8183 is a draft standard for paid jobs, and stellar-8183 brings it to Stellar. Its authors list group decisions as something they do not cover. My contract plugs in and adds them, with no change to their contract. Other Stellar escrows use juries or signers, but my repository search on 2026-12-23 found no other project adding reviewers to this one.
- **The contract does not depend on the kind of work.** It stores the request and compares fingerprints. Today my programs handle one kind of job, a summary of a Stellar transaction. Another repeatable job needs new seller and reviewer programs, not a new contract.

### Why it fits Stellar

- **One signature opens a job.** Soroban lets one approval cover nested contract calls. The buyer creates the job, names the reviewers and locks the money in a single transaction made of four calls.
- **The escrow holds XLM itself.** Fees are paid in the same coin, so a buyer needs no second token to start.
- **A group can decide quickly.** Job 2 went from opened to paid in 55 seconds, with two reviewers voting in between. I held every key, so that is the speed of the network and not of people.

Contract fees decide the smallest job worth protecting, so I measured them. By my estimate at mainnet prices on 2026-12-22, a job costs about 0.71 XLM in fees when there is one job a day, and about 0.42 XLM each at ten a day. At one job a day that is 5 percent of a 14 XLM job. For small jobs a direct payment is the better choice.

The seller asks for payment with x402, the web's "payment required" reply, so a program can read the price and the reviewers by asking for the page.

### Verification

- Live on Stellar testnet: the stellar-8183 job contract and my two contracts, one for the reviewers and one for the single signature.
- My 40 contract tests, the job contract's own 27 and 219 Node tests pass. I broke the rejection rule on purpose and three tests caught it.
- The seller server has completed a job on testnet.
- MIT licensed, and the README shows how to check the recorded jobs.

### Limits

This is a testnet build with no users yet and no security audit. I ran every side of the recorded jobs myself. Jobs 2 to 6 used one key each for buyer and seller, three for reviewers and one that deployed the contracts. The live jobs used throwaway accounts. The contract cannot prove a reviewer did the work. A buyer who controls enough reviewers can get it free, and a seller who controls enough can be paid for bad work. The seller also sends the answer before the vote. A standard x402 client cannot pay this yet, so a buyer has to open the job on chain. The demo page does that with test accounts, and I have no buyer app for real wallets. Reviewers are not paid, and there is no appeal. The README lists more limits.

### What comes next

Let standard x402 clients pay, pay reviewers for their time, and add an appeal step.
