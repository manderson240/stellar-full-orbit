//! Committee evaluator for an ERC-8183 kernel (stellar-8183), after the `arl-escrow` v0.2.0
//! committee decision rules. No dispute layer: there is no challenge window and no bond.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, Address,
    Bytes, BytesN, Env, Vec,
};
use stellar_8183_interfaces::{Error as KernelError, Job, JobState};

pub const SPEC_MAX: u32 = 512;
pub const MIN_MEMBERS: u32 = 3;
pub const MAX_MEMBERS: u32 = 7;
/// Longest vote window in seconds (30 days). It also keeps `vote_start + vote_window` far from u64 overflow.
pub const MAX_VOTE_WINDOW: u64 = 2_592_000;

/// The part of the kernel this contract calls. Same names and ABI as stellar-8183.
#[contractclient(name = "KernelClient")]
pub trait Kernel {
    fn get_job(env: Env, id: u64) -> Result<Job, KernelError>;
    fn complete(
        env: Env,
        id: u64,
        reason: Option<BytesN<32>>,
        opt: Bytes,
    ) -> Result<(), KernelError>;
    fn reject(env: Env, id: u64, reason: Option<BytesN<32>>, opt: Bytes)
        -> Result<(), KernelError>;
    fn keep_alive(env: Env, id: u64) -> Result<(), KernelError>;
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NoJob = 1,
    NotEvaluator = 2,
    BadState = 3,
    NotConfigured = 4,
    AlreadyConfigured = 5,
    SpecTooLong = 6,
    BadCommittee = 7,
    BadThreshold = 8,
    BadWindow = 9,
    NoProvider = 10,
    NotMember = 11,
    NotAccepted = 12,
    CommitteeNotApproved = 13,
    AlreadyAccepted = 14,
    AlreadyVoted = 15,
    WrongDeliverable = 16,
    VoteClosed = 17,
    Expired = 18,
    NotDecided = 19,
    Settled = 20,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Kernel,
    Cfg(u64),
    Spec(u64),
}

/// One entry per job. Votes are bit masks over the committee order, so a double vote is one bit test.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub spec_hash: BytesN<32>,
    pub committee: Vec<Address>,
    pub threshold: u32,
    pub vote_window: u64,
    pub committee_approved: bool,
    pub accepted_mask: u32,
    pub approve_mask: u32,
    pub reject_mask: u32,
    /// Ledger time of the first vote. 0 until then.
    pub vote_start: u64,
    pub settled: bool,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Outcome {
    Approved,
    Rejected,
    TimedOut,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Tally {
    Approved,
    Rejected,
    Pending,
}

/// The one decision rule. `finalize` applies it. `vote` only records a vote.
/// Rejection waits until the threshold can no longer be reached: `rejections > n - threshold`.
pub fn tally(n: u32, threshold: u32, approvals: u32, rejections: u32) -> Tally {
    if approvals >= threshold {
        Tally::Approved
    } else if rejections > n - threshold {
        Tally::Rejected
    } else {
        Tally::Pending
    }
}

#[contractevent(topics = ["configured"])]
pub struct Configured {
    #[topic]
    pub job_id: u64,
    pub spec_hash: BytesN<32>,
    pub threshold: u32,
}

#[contractevent(topics = ["committee_approved"])]
pub struct CommitteeApproved {
    #[topic]
    pub job_id: u64,
}

#[contractevent(topics = ["accepted"])]
pub struct Accepted {
    #[topic]
    pub job_id: u64,
    #[topic]
    pub member: Address,
}

#[contractevent(topics = ["voted"])]
pub struct Voted {
    #[topic]
    pub job_id: u64,
    #[topic]
    pub member: Address,
    pub approve: bool,
    pub deliverable: BytesN<32>,
    pub evidence: BytesN<32>,
}

#[contractevent(topics = ["finalized"])]
pub struct Finalized {
    #[topic]
    pub job_id: u64,
    pub outcome: Outcome,
}

#[contractevent(topics = ["declined"])]
pub struct Declined {
    #[topic]
    pub job_id: u64,
}

#[contract]
pub struct Evaluator;

#[contractimpl]
impl Evaluator {
    /// Pins the one kernel this evaluator serves.
    pub fn __constructor(env: Env, kernel: Address) {
        env.storage().instance().set(&Key::Kernel, &kernel);
        bump_instance(&env, true);
    }

    /// The job's client sets the committee. Spec bytes go on chain so members and judges read
    /// the request from the chain, not from a URI.
    pub fn configure(
        env: Env,
        job_id: u64,
        spec: Bytes,
        spec_hash: BytesN<32>,
        committee: Vec<Address>,
        threshold: u32,
        vote_window: u64,
    ) -> Result<(), Error> {
        let job = own_job(&env, job_id)?;
        job.client.require_auth();
        if job.state != JobState::Open {
            return Err(Error::BadState);
        }
        if env.storage().persistent().has(&Key::Cfg(job_id)) {
            return Err(Error::AlreadyConfigured);
        }
        if spec.len() > SPEC_MAX {
            return Err(Error::SpecTooLong);
        }
        let n = committee.len();
        if !(MIN_MEMBERS..=MAX_MEMBERS).contains(&n) {
            return Err(Error::BadCommittee);
        }
        for i in 0..n {
            for j in (i + 1)..n {
                if committee.get_unchecked(i) == committee.get_unchecked(j) {
                    return Err(Error::BadCommittee);
                }
            }
        }
        if threshold < 1 || threshold > n - 1 {
            return Err(Error::BadThreshold);
        }
        if vote_window == 0 || vote_window > MAX_VOTE_WINDOW {
            return Err(Error::BadWindow);
        }
        let cfg = Config {
            spec_hash: spec_hash.clone(),
            committee,
            threshold,
            vote_window,
            committee_approved: false,
            accepted_mask: 0,
            approve_mask: 0,
            reject_mask: 0,
            vote_start: 0,
            settled: false,
        };
        env.storage().persistent().set(&Key::Spec(job_id), &spec);
        write(&env, job_id, &cfg, false);
        Configured {
            job_id,
            spec_hash,
            threshold,
        }
        .publish(&env);
        Ok(())
    }

    /// The provider accepts the committee the client configured.
    pub fn approve_committee(env: Env, job_id: u64) -> Result<(), Error> {
        let job = own_job(&env, job_id)?;
        let mut cfg = read(&env, job_id)?;
        let provider = job.provider.ok_or(Error::NoProvider)?;
        provider.require_auth();
        if cfg.settled {
            return Err(Error::Settled);
        }
        if !matches!(job.state, JobState::Open | JobState::Funded) {
            return Err(Error::BadState);
        }
        cfg.committee_approved = true;
        write(&env, job_id, &cfg, false);
        CommitteeApproved { job_id }.publish(&env);
        Ok(())
    }

    /// A member takes the job. Refused once the job has expired.
    pub fn accept(env: Env, job_id: u64, member: Address) -> Result<(), Error> {
        member.require_auth();
        let job = own_job(&env, job_id)?;
        let mut cfg = read(&env, job_id)?;
        if env.ledger().timestamp() >= job.expires_at {
            return Err(Error::Expired);
        }
        if cfg.settled {
            return Err(Error::Settled);
        }
        if !cfg.committee_approved {
            return Err(Error::CommitteeNotApproved);
        }
        let bit = 1u32 << index_of(&cfg, &member)?;
        if cfg.accepted_mask & bit != 0 {
            return Err(Error::AlreadyAccepted);
        }
        cfg.accepted_mask |= bit;
        write(&env, job_id, &cfg, false);
        Accepted { job_id, member }.publish(&env);
        Ok(())
    }

    /// One vote per accepting member. An approval must name the work hash the kernel stores.
    /// A rejection may name the zero hash or that work hash.
    pub fn vote(
        env: Env,
        job_id: u64,
        member: Address,
        approve: bool,
        deliverable: BytesN<32>,
        evidence: BytesN<32>,
    ) -> Result<(), Error> {
        member.require_auth();
        let job = own_job(&env, job_id)?;
        let mut cfg = read(&env, job_id)?;
        if cfg.settled {
            return Err(Error::Settled);
        }
        if job.state != JobState::Submitted {
            return Err(Error::BadState);
        }
        let now = env.ledger().timestamp();
        if now >= job.expires_at {
            return Err(Error::Expired);
        }
        if cfg.vote_start != 0 && now > cfg.vote_start + cfg.vote_window {
            return Err(Error::VoteClosed);
        }
        let bit = 1u32 << index_of(&cfg, &member)?;
        if cfg.accepted_mask & bit == 0 {
            return Err(Error::NotAccepted);
        }
        if (cfg.approve_mask | cfg.reject_mask) & bit != 0 {
            return Err(Error::AlreadyVoted);
        }
        let work = job.work_hash.ok_or(Error::BadState)?;
        let zero = BytesN::from_array(&env, &[0u8; 32]);
        if approve {
            if deliverable != work {
                return Err(Error::WrongDeliverable);
            }
            cfg.approve_mask |= bit;
        } else {
            if deliverable != work && deliverable != zero {
                return Err(Error::WrongDeliverable);
            }
            cfg.reject_mask |= bit;
        }
        if cfg.vote_start == 0 {
            cfg.vote_start = now;
        }
        write(&env, job_id, &cfg, false);
        Voted {
            job_id,
            member,
            approve,
            deliverable,
            evidence,
        }
        .publish(&env);
        Ok(())
    }

    /// Anyone. Pays on a decided approval, refunds on a decided rejection, and refunds when the
    /// vote window ends with no decision. Before that it reverts.
    pub fn finalize(env: Env, job_id: u64) -> Result<Outcome, Error> {
        let job = own_job(&env, job_id)?;
        let mut cfg = read(&env, job_id)?;
        if cfg.settled {
            return Err(Error::Settled);
        }
        if job.state != JobState::Submitted {
            return Err(Error::BadState);
        }
        let n = cfg.committee.len();
        let outcome = match tally(
            n,
            cfg.threshold,
            cfg.approve_mask.count_ones(),
            cfg.reject_mask.count_ones(),
        ) {
            Tally::Approved => Outcome::Approved,
            Tally::Rejected => Outcome::Rejected,
            Tally::Pending => {
                let over = cfg.vote_start != 0
                    && env.ledger().timestamp() > cfg.vote_start + cfg.vote_window;
                if !over {
                    return Err(Error::NotDecided);
                }
                Outcome::TimedOut
            }
        };
        let kernel = kernel(&env);
        let none = Bytes::new(&env);
        if outcome == Outcome::Approved {
            kernel.complete(&job_id, &job.work_hash, &none);
        } else {
            kernel.reject(&job_id, &None, &none);
        }
        cfg.settled = true;
        write(&env, job_id, &cfg, true);
        Finalized { job_id, outcome }.publish(&env);
        Ok(outcome)
    }

    /// The provider refuses a funded job. The kernel refunds the client at once.
    pub fn decline(env: Env, job_id: u64) -> Result<(), Error> {
        let job = own_job(&env, job_id)?;
        let mut cfg = read(&env, job_id)?;
        let provider = job.provider.clone().ok_or(Error::NoProvider)?;
        provider.require_auth();
        if cfg.settled {
            return Err(Error::Settled);
        }
        if job.state != JobState::Funded {
            return Err(Error::BadState);
        }
        kernel(&env).reject(&job_id, &None, &Bytes::new(&env));
        cfg.settled = true;
        write(&env, job_id, &cfg, true);
        Declined { job_id }.publish(&env);
        Ok(())
    }

    /// Anyone. Pushes this job's entries, and the kernel's, to the network maximum TTL.
    pub fn extend(env: Env, job_id: u64) -> Result<(), Error> {
        read(&env, job_id)?;
        bump(&env, job_id, true);
        kernel(&env).keep_alive(&job_id);
        Ok(())
    }

    pub fn get(env: Env, job_id: u64) -> Result<Config, Error> {
        read(&env, job_id)
    }

    pub fn get_spec(env: Env, job_id: u64) -> Result<Bytes, Error> {
        env.storage()
            .persistent()
            .get(&Key::Spec(job_id))
            .ok_or(Error::NotConfigured)
    }

    pub fn get_kernel(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&Key::Kernel)
            .expect("constructed")
    }
}

fn kernel(env: &Env) -> KernelClient<'_> {
    let addr: Address = env
        .storage()
        .instance()
        .get(&Key::Kernel)
        .expect("constructed");
    KernelClient::new(env, &addr)
}

/// The kernel's job, and only if the kernel names this contract as its evaluator.
fn own_job(env: &Env, job_id: u64) -> Result<Job, Error> {
    let job = match kernel(env).try_get_job(&job_id) {
        Ok(Ok(job)) => job,
        _ => return Err(Error::NoJob),
    };
    if job.evaluator != env.current_contract_address() {
        return Err(Error::NotEvaluator);
    }
    Ok(job)
}

fn index_of(cfg: &Config, member: &Address) -> Result<u32, Error> {
    cfg.committee.first_index_of(member).ok_or(Error::NotMember)
}

fn read(env: &Env, job_id: u64) -> Result<Config, Error> {
    env.storage()
        .persistent()
        .get(&Key::Cfg(job_id))
        .ok_or(Error::NotConfigured)
}

fn write(env: &Env, job_id: u64, cfg: &Config, force: bool) {
    env.storage().persistent().set(&Key::Cfg(job_id), cfg);
    bump(env, job_id, force);
}

fn bump(env: &Env, job_id: u64, force: bool) {
    let to = env.storage().max_ttl();
    let threshold = if force { to } else { to / 2 };
    env.storage()
        .persistent()
        .extend_ttl(&Key::Cfg(job_id), threshold, to);
    env.storage()
        .persistent()
        .extend_ttl(&Key::Spec(job_id), threshold, to);
    bump_instance(env, force);
}

fn bump_instance(env: &Env, force: bool) {
    let to = env.storage().max_ttl();
    let threshold = if force { to } else { to / 2 };
    env.storage().instance().extend_ttl(threshold, to);
}

#[cfg(test)]
mod test;
