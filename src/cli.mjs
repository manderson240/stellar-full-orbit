import { spawnSync } from 'node:child_process';

// Signing and sending go through `stellar contract invoke --source-account <alias>`. The alias is a
// name in the stellar CLI's own key store. This code never reads, prints or passes key material.

export const ALIASES = Object.freeze(['sfo-admin', 'sfo-seller', 'sfo-buyer', 'sfo-m1', 'sfo-m2', 'sfo-m3']);

/** Role to key store alias. The user creates these six, see RUNBOOK.md. */
export const ACCOUNTS = Object.freeze({ admin: 'sfo-admin', seller: 'sfo-seller', buyer: 'sfo-buyer', m1: 'sfo-m1', m2: 'sfo-m2', m3: 'sfo-m3' });

export class CliError extends Error {
  name = 'CliError';
}

/** Default runner. Returns stdout and stderr, throws CliError with the CLI's stderr on a nonzero exit. */
export function runStellar(argv, { bin = 'stellar' } = {}) {
  const r = spawnSync(bin, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new CliError(`cannot run ${bin}: ${r.error.message}`);
  if (r.status !== 0) throw new CliError(`${bin} ${argv.slice(0, 3).join(' ')} failed: ${(r.stderr || r.stdout).trim().slice(-400)}`);
  return { stdout: r.stdout, stderr: r.stderr };
}

const strip0x = (h) => String(h).replace(/^0x/, '');
const hexOf = (b) => Buffer.from(b).toString('hex');

/** The transaction hash the CLI prints on stderr after it sends. */
export function txHashFrom(stderr) {
  const m = /transaction hash is\s+([0-9a-f]{64})/i.exec(stderr) ?? /\b([0-9a-f]{64})\b/.exec(stderr);
  return m ? m[1] : null;
}

/** @param {{run?:Function, network?:string, kernel?:string, evaluator?:string, router?:string, accounts:Record<string,string>}} o accounts: alias by role */
export function createCli({ run = runStellar, network = 'testnet', kernel, evaluator, router, accounts }) {
  const aliasOf = new Map(); // account id to alias, filled by load()

  function send(contract, alias, fn, args) {
    const argv = ['contract', 'invoke', '--id', contract, '--source-account', alias, '--network', network, '--send', 'yes', '--', fn, ...args];
    const { stdout, stderr } = run(argv);
    return { out: stdout.trim(), txHash: txHashFrom(stderr) };
  }
  const aliasFor = (member) => {
    const a = aliasOf.get(member);
    if (!a) throw new CliError(`no alias is known for ${member}`);
    return a;
  };

  return {
    /** Public address of one alias. Fails with the name of the missing alias. */
    address(alias) {
      try {
        return run(['keys', 'address', alias]).stdout.trim();
      } catch (e) {
        throw new CliError(`alias ${alias} is missing, create it with: stellar keys generate ${alias} --network testnet --fund (${e.message})`);
      }
    },
    /** Maps every account id to its alias, so a member address finds its signer. */
    load(aliases = Object.values(accounts)) {
      for (const a of aliases) aliasOf.set(this.address(a), a);
      return aliasOf;
    },
    async open({ client, provider, budget, expiresAt, taskHash, specUri, spec, specHash, committee, threshold, voteWindow }) {
      const r = send(router, accounts.buyer, 'open', [
        '--client', client, '--provider', provider, '--budget', String(budget), '--expires_at', String(expiresAt),
        '--task_hash', strip0x(taskHash), '--spec_uri', specUri, '--spec', hexOf(spec), '--spec_hash', strip0x(specHash),
        '--committee', JSON.stringify(committee), '--threshold', String(threshold), '--vote_window', String(voteWindow),
      ]);
      return { ...r, jobId: String(JSON.parse(r.out)) };
    },
    approveCommittee: async (id) => send(evaluator, accounts.seller, 'approve_committee', ['--job_id', String(id)]),
    accept: async (id, member) => send(evaluator, aliasFor(member), 'accept', ['--job_id', String(id), '--member', member]),
    vote: async (id, member, approve, deliverable, evidence) =>
      send(evaluator, aliasFor(member), 'vote', ['--job_id', String(id), '--member', member, '--approve', String(approve),
        '--deliverable', strip0x(deliverable), '--evidence', strip0x(evidence)]),
    submit: async (id, hash) => send(kernel, accounts.seller, 'submit', ['--id', String(id), '--work_hash', strip0x(hash), '--opt', '""']),
    decline: async (id) => send(evaluator, accounts.seller, 'decline', ['--job_id', String(id)]),
    finalize: async (id) => send(evaluator, accounts.admin, 'finalize', ['--job_id', String(id)]),
    claimRefund: async (id) => send(kernel, accounts.admin, 'claim_refund', ['--id', String(id)]),
  };
}
