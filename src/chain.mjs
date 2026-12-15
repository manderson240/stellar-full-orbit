/**
 * The one chain object the seller, buyer, member and keeper read. Reads come from the public RPC,
 * writes go through the stellar CLI. Anything else is a test double with the same methods.
 */
export function createChain({ reader, cli, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 3000 }) {
  return {
    now: () => reader.now(),
    getJob: (id) => reader.getJob(id),
    getConfig: (id) => reader.getConfig(id),
    getToken: (contract) => reader.getToken(contract),
    getWasmHash: (contract) => reader.getWasmHash(contract),
    sleep,
    open: (o) => cli.open(o),
    approveCommittee: (id) => cli.approveCommittee(id),
    accept: (id, m) => cli.accept(id, m),
    vote: (id, m, approve, deliverable, evidence) => cli.vote(id, m, approve, deliverable, evidence),
    submit: (id, h) => cli.submit(id, h),
    decline: (id) => cli.decline(id),
    finalize: (id) => cli.finalize(id),
    claimRefund: (id) => cli.claimRefund(id),
    /** Resolves once `threshold` members accepted. Throws when the job leaves Funded or expires first. */
    async waitAccepted(id, threshold) {
      for (;;) {
        const [cfg, job] = await Promise.all([reader.getConfig(id), reader.getJob(id)]);
        if (cfg.accepted.length >= threshold) return;
        if (job.state !== 'Funded') throw new Error(`job ${id} is ${job.state} while waiting for acceptances`);
        if ((await reader.now()) >= job.expiresAt) throw new Error(`job ${id} expired while waiting for acceptances`);
        await sleep(pollMs);
      }
    },
  };
}
