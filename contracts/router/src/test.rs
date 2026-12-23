extern crate std;

use super::*;
use arl_evaluator::{Evaluator as EvalContract, EvaluatorClient as Eval, Outcome};
use soroban_sdk::{
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    token, IntoVal, Val,
};
use stellar_8183_commerce::{Commerce, CommerceClient};
use stellar_8183_interfaces::JobState;

const EXPIRY: u64 = 100_000;
const BUDGET: i128 = 500;
const URI: &str = "https://seller.example/spec.json";

struct F {
    env: Env,
    kernel: Address,
    eval: Address,
    router: Address,
    token: Address,
    client: Address,
    provider: Address,
    members: std::vec::Vec<Address>,
}

fn h(env: &Env, b: u8) -> BytesN<32> {
    BytesN::from_array(env, &[b; 32])
}

impl F {
    fn new() -> Self {
        let env = Env::default();
        env.ledger().set_timestamp(100);
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let client = Address::generate(&env);
        let provider = Address::generate(&env);
        let token = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        token::StellarAssetClient::new(&env, &token).mint(&client, &1_000_000);
        let kernel = env.register(Commerce, (admin, token.clone()));
        let eval = env.register(EvalContract, (kernel.clone(),));
        let router = env.register(Router, (kernel.clone(), eval.clone()));
        let members = (0..3).map(|_| Address::generate(&env)).collect();
        F {
            env,
            kernel,
            eval,
            router,
            token,
            client,
            provider,
            members,
        }
    }
    fn r(&self) -> RouterClient<'_> {
        RouterClient::new(&self.env, &self.router)
    }
    fn open_args(&self) -> Vec<Val> {
        let spec = Bytes::from_slice(&self.env, b"{\"policy\":\"explain_tx/1\"}");
        (
            self.client.clone(),
            self.provider.clone(),
            BUDGET,
            EXPIRY,
            h(&self.env, 5),
            String::from_str(&self.env, URI),
            spec,
            h(&self.env, 7),
            Vec::from_slice(&self.env, &self.members),
            2u32,
            3_600u64,
        )
            .into_val(&self.env)
    }
    fn open(&self) -> u64 {
        self.r().open(
            &self.client,
            &self.provider,
            &BUDGET,
            &EXPIRY,
            &h(&self.env, 5),
            &String::from_str(&self.env, URI),
            &Bytes::from_slice(&self.env, b"{\"policy\":\"explain_tx/1\"}"),
            &h(&self.env, 7),
            &Vec::from_slice(&self.env, &self.members),
            &2,
            &3_600,
        )
    }
}

fn expected_desc(env: &Env) -> String {
    let mut s = std::string::String::from("arl-task:0x");
    s.push_str(&"05".repeat(32));
    s.push(' ');
    s.push_str(URI);
    String::from_str(env, &s)
}

#[test]
fn open_creates_configures_and_funds_the_job() {
    let f = F::new();
    let id = f.open();
    let job = CommerceClient::new(&f.env, &f.kernel).get_job(&id);
    assert_eq!(job.state, JobState::Funded);
    assert_eq!(job.budget, BUDGET);
    assert_eq!(job.client, f.client);
    assert_eq!(job.provider, Some(f.provider.clone()));
    assert_eq!(job.evaluator, f.eval);
    assert_eq!(job.desc, expected_desc(&f.env));
    let cfg = Eval::new(&f.env, &f.eval).get(&id);
    assert_eq!(cfg.threshold, 2);
    assert_eq!(cfg.committee.len(), 3);
    assert_eq!(
        token::Client::new(&f.env, &f.token).balance(&f.kernel),
        BUDGET
    );
}

#[test]
fn one_signature_covers_the_whole_open() {
    let f = F::new();
    // Only the buyer signs, once, over the root call. The nested calls are sub invocations.
    let a = f.open_args();
    let id = 1u64;
    let none = Bytes::new(&f.env);
    let spec = Bytes::from_slice(&f.env, b"{\"policy\":\"explain_tx/1\"}");
    let create_args: Vec<Val> = (
        f.client.clone(),
        Some(f.provider.clone()),
        f.eval.clone(),
        EXPIRY,
        expected_desc(&f.env),
        Option::<Address>::None,
    )
        .into_val(&f.env);
    let configure_args: Vec<Val> = (
        id,
        spec,
        h(&f.env, 7),
        Vec::from_slice(&f.env, &f.members),
        2u32,
        3_600u64,
    )
        .into_val(&f.env);
    let budget_args: Vec<Val> = (id, f.client.clone(), BUDGET, none.clone()).into_val(&f.env);
    let fund_args: Vec<Val> = (id, BUDGET, none).into_val(&f.env);
    let transfer_args: Vec<Val> = (f.client.clone(), f.kernel.clone(), BUDGET).into_val(&f.env);
    f.env.mock_auths(&[MockAuth {
        address: &f.client,
        invoke: &MockAuthInvoke {
            contract: &f.router,
            fn_name: "open",
            args: a,
            sub_invokes: &[
                MockAuthInvoke {
                    contract: &f.kernel,
                    fn_name: "create_job",
                    args: create_args,
                    sub_invokes: &[],
                },
                MockAuthInvoke {
                    contract: &f.eval,
                    fn_name: "configure",
                    args: configure_args,
                    sub_invokes: &[],
                },
                MockAuthInvoke {
                    contract: &f.kernel,
                    fn_name: "set_budget",
                    args: budget_args,
                    sub_invokes: &[],
                },
                MockAuthInvoke {
                    contract: &f.kernel,
                    fn_name: "fund",
                    args: fund_args,
                    sub_invokes: &[MockAuthInvoke {
                        contract: &f.token,
                        fn_name: "transfer",
                        args: transfer_args,
                        sub_invokes: &[],
                    }],
                },
            ],
        },
    }]);
    assert_eq!(f.open(), id);
    let auths = f.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, f.client);
    assert_eq!(auths[0].1.sub_invocations.len(), 4);
}

#[test]
fn open_without_the_buyers_signature_fails_and_moves_nothing() {
    let f = F::new();
    f.env.mock_auths(&[]);
    let r = f.r().try_open(
        &f.client,
        &f.provider,
        &BUDGET,
        &EXPIRY,
        &h(&f.env, 5),
        &String::from_str(&f.env, URI),
        &Bytes::new(&f.env),
        &h(&f.env, 7),
        &Vec::from_slice(&f.env, &f.members),
        &2,
        &3_600,
    );
    assert!(r.is_err());
    assert_eq!(token::Client::new(&f.env, &f.token).balance(&f.kernel), 0);
    assert_eq!(CommerceClient::new(&f.env, &f.kernel).job_count(), 0);
}

#[test]
fn an_overlong_uri_is_refused() {
    let f = F::new();
    let long = std::string::String::from_utf8(std::vec![b'a'; 401]).unwrap();
    let r = f.r().try_open(
        &f.client,
        &f.provider,
        &BUDGET,
        &EXPIRY,
        &h(&f.env, 5),
        &String::from_str(&f.env, &long),
        &Bytes::new(&f.env),
        &h(&f.env, 7),
        &Vec::from_slice(&f.env, &f.members),
        &2,
        &3_600,
    );
    assert_eq!(r, Err(Ok(Error::UriTooLong)));
}

#[test]
fn a_job_opened_through_the_router_settles_through_the_evaluator() {
    let f = F::new();
    let id = f.open();
    let eval = Eval::new(&f.env, &f.eval);
    eval.approve_committee(&id);
    for m in &f.members {
        eval.accept(&id, m);
    }
    CommerceClient::new(&f.env, &f.kernel).submit(&id, &h(&f.env, 9), &Bytes::new(&f.env));
    eval.vote(&id, &f.members[0], &true, &h(&f.env, 9), &h(&f.env, 1));
    eval.vote(&id, &f.members[1], &true, &h(&f.env, 9), &h(&f.env, 1));
    assert_eq!(eval.finalize(&id), Outcome::Approved);
    assert_eq!(
        token::Client::new(&f.env, &f.token).balance(&f.provider),
        BUDGET
    );
}

/// Fee report on the compiled contracts, for the costs in README's Market fit. Prints numbers
/// and checks nothing, so it is ignored by default. How to run it is in README.
#[test]
#[ignore]
fn fee_report() {
    let dir = std::env::var("WASM_DIR").expect("WASM_DIR");
    let wasm = |n: &str| std::fs::read(std::format!("{dir}/{n}.wasm")).expect("wasm");
    // Stroops for one whole approved job, by stage: rent, then every other fee.
    let run = |min_ttl: u32, price: i64, idle: u32| -> [[i64; 2]; 3] {
        let mut f = F::new();
        f.env.cost_estimate().disable_resource_limits();
        f.env.ledger().with_mut(|l| {
            l.min_persistent_entry_ttl = min_ttl;
            l.max_entry_ttl = 3_110_400;
            l.sequence_number = 1_000;
        });
        let admin = Address::generate(&f.env);
        let env = f.env.clone();
        f.kernel = env.register(wasm("kernel").as_slice(), (admin, f.token.clone()));
        f.eval = env.register(wasm("evaluator").as_slice(), (f.kernel.clone(),));
        f.router = env.register(
            wasm("router").as_slice(),
            (f.kernel.clone(), f.eval.clone()),
        );
        f.open();
        env.ledger().with_mut(|l| l.sequence_number += idle);
        let cost = || {
            let e = env.cost_estimate();
            let (used, fee) = (e.resources(), e.fee());
            let rent = used.persistent_rent_ledger_bytes * price / (1024 * 1215);
            // Temporary rent is the nonce of the mocked signature. An account's own signature has none.
            let other = fee.total - fee.persistent_entry_rent - fee.temporary_entry_rent;
            [rent, other]
        };
        let id = f.open();
        let open = cost();
        let eval = Eval::new(&env, &f.eval);
        let mut votes = [0i64; 2];
        let mut add = || {
            let c = cost();
            votes[0] += c[0];
            votes[1] += c[1];
        };
        eval.approve_committee(&id);
        add();
        for m in &f.members {
            eval.accept(&id, m);
            add();
        }
        CommerceClient::new(&env, &f.kernel).submit(&id, &h(&env, 9), &Bytes::new(&env));
        add();
        for m in &f.members[..2] {
            eval.vote(&id, m, &true, &h(&env, 9), &h(&env, 1));
            add();
        }
        eval.finalize(&id);
        [open, votes, cost()]
    };
    const DAY: u32 = 17_280;
    // Minimum persistent TTL and rent price per KB, read from each network on 2026-12-22.
    for (net, min_ttl, price) in [("testnet", 120_960, 1_117), ("mainnet", 2_073_600, 1_000)] {
        let (busy, quiet) = (run(min_ttl, price, 0), run(min_ttl, price, DAY));
        for (i, stage) in ["open", "votes", "settle"].iter().enumerate() {
            let [rent, other] = busy[i];
            // The network charges a third for contract code. The estimate above does not.
            let upkeep = (quiet[i][0] - rent) / 3;
            std::println!(
                "{net} {stage}: {} per job (rent {rent}), plus {upkeep} per day since the last job",
                rent + other
            );
        }
    }
}
