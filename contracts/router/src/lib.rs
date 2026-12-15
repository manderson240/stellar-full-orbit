//! One call that opens an `arl-escrow` job: create, configure, set the budget and fund.
//! The buyer signs `open` once. The calls below it ride in the same authorization tree.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, Address, Bytes, BytesN,
    Env, String, Vec,
};

const PREFIX: &[u8] = b"arl-task:0x";
const URI_MAX: u32 = 400;
const DESC_MAX: usize = PREFIX.len() + 64 + 1 + URI_MAX as usize;

#[contractclient(name = "KernelClient")]
pub trait Kernel {
    fn create_job(
        env: Env,
        client: Address,
        provider: Option<Address>,
        evaluator: Address,
        expires_at: u64,
        desc: String,
        hook: Option<Address>,
    ) -> u64;
    fn set_budget(env: Env, id: u64, actor: Address, amount: i128, opt: Bytes);
    fn fund(env: Env, id: u64, expected_budget: i128, opt: Bytes);
}

#[contractclient(name = "EvaluatorClient")]
pub trait Evaluator {
    fn configure(
        env: Env,
        job_id: u64,
        spec: Bytes,
        spec_hash: BytesN<32>,
        committee: Vec<Address>,
        threshold: u32,
        vote_window: u64,
    );
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    UriTooLong = 1,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Kernel,
    Evaluator,
}

#[contract]
pub struct Router;

#[contractimpl]
impl Router {
    pub fn __constructor(env: Env, kernel: Address, evaluator: Address) {
        env.storage().instance().set(&Key::Kernel, &kernel);
        env.storage().instance().set(&Key::Evaluator, &evaluator);
        bump(&env);
    }

    /// Returns the kernel job id. The kernel description is `arl-task:0x<task hash> <spec uri>`.
    #[allow(clippy::too_many_arguments)]
    pub fn open(
        env: Env,
        client: Address,
        provider: Address,
        budget: i128,
        expires_at: u64,
        task_hash: BytesN<32>,
        spec_uri: String,
        spec: Bytes,
        spec_hash: BytesN<32>,
        committee: Vec<Address>,
        threshold: u32,
        vote_window: u64,
    ) -> Result<u64, Error> {
        if spec_uri.len() > URI_MAX {
            return Err(Error::UriTooLong);
        }
        // One signature: the nested calls below are covered by this root invocation.
        client.require_auth();
        let kernel_addr: Address = env
            .storage()
            .instance()
            .get(&Key::Kernel)
            .expect("constructed");
        let eval_addr: Address = env
            .storage()
            .instance()
            .get(&Key::Evaluator)
            .expect("constructed");
        let kernel = KernelClient::new(&env, &kernel_addr);
        let evaluator = EvaluatorClient::new(&env, &eval_addr);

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
        bump(&env);
        Ok(id)
    }

    pub fn get_kernel(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&Key::Kernel)
            .expect("constructed")
    }

    pub fn get_evaluator(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&Key::Evaluator)
            .expect("constructed")
    }
}

fn description(env: &Env, task_hash: &BytesN<32>, uri: &String) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut buf = [0u8; DESC_MAX];
    buf[..PREFIX.len()].copy_from_slice(PREFIX);
    let mut at = PREFIX.len();
    for byte in task_hash.to_array() {
        buf[at] = HEX[(byte >> 4) as usize];
        buf[at + 1] = HEX[(byte & 15) as usize];
        at += 2;
    }
    buf[at] = b' ';
    at += 1;
    let n = uri.len() as usize;
    uri.copy_into_slice(&mut buf[at..at + n]);
    at += n;
    String::from_bytes(env, &buf[..at])
}

fn bump(env: &Env) {
    let to = env.storage().max_ttl();
    env.storage().instance().extend_ttl(to / 2, to);
}

#[cfg(test)]
mod test;
