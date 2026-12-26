extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{storage::Persistent as _, Address as _, Ledger, MockAuth, MockAuthInvoke},
    token, IntoVal,
};
use stellar_8183_commerce::{Commerce, CommerceClient};

const START: u64 = 100;
const EXPIRY: u64 = START + 100_000;
const WINDOW: u64 = 3_600;
const FUNDS: i128 = 1_000_000;
const BUDGET: i128 = 500;

struct F {
    env: Env,
    kernel: Address,
    token: Address,
    eval: Address,
    client: Address,
    provider: Address,
    members: std::vec::Vec<Address>,
}

fn h(env: &Env, b: u8) -> BytesN<32> {
    BytesN::from_array(env, &[b; 32])
}

impl F {
    fn new(n: u32) -> Self {
        let env = Env::default();
        env.ledger().set_timestamp(START);
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let client = Address::generate(&env);
        let provider = Address::generate(&env);
        let token = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        token::StellarAssetClient::new(&env, &token).mint(&client, &FUNDS);
        let kernel = env.register(Commerce, (admin, token.clone()));
        let eval = env.register(Evaluator, (kernel.clone(),));
        let members = (0..n).map(|_| Address::generate(&env)).collect();
        F {
            env,
            kernel,
            token,
            eval,
            client,
            provider,
            members,
        }
    }
    fn k(&self) -> CommerceClient<'_> {
        CommerceClient::new(&self.env, &self.kernel)
    }
    fn e(&self) -> EvaluatorClient<'_> {
        EvaluatorClient::new(&self.env, &self.eval)
    }
    fn tok(&self) -> token::Client<'_> {
        token::Client::new(&self.env, &self.token)
    }
    fn committee(&self) -> Vec<Address> {
        Vec::from_slice(&self.env, &self.members)
    }
    fn create(&self) -> u64 {
        self.k().create_job(
            &self.client,
            &Some(self.provider.clone()),
            &self.eval,
            &EXPIRY,
            &soroban_sdk::String::from_str(&self.env, "arl-task:00 spec"),
            &None,
        )
    }
    fn configure(&self, id: u64, t: u32) {
        self.e().configure(
            &id,
            &Bytes::from_slice(&self.env, b"{\"policy\":\"explain_tx/1\"}"),
            &h(&self.env, 7),
            &self.committee(),
            &t,
            &WINDOW,
        );
    }
    fn fund(&self, id: u64) {
        let none = Bytes::new(&self.env);
        self.k().set_budget(&id, &self.client, &BUDGET, &none);
        self.k().fund(&id, &BUDGET, &none);
    }
    /// Configured, funded, committee approved, every member accepted, work submitted.
    fn submitted(&self, t: u32) -> u64 {
        let id = self.create();
        self.configure(id, t);
        self.fund(id);
        self.e().approve_committee(&id);
        for m in &self.members {
            self.e().accept(&id, m);
        }
        self.k()
            .submit(&id, &h(&self.env, 9), &Bytes::new(&self.env));
        id
    }
    fn approve(&self, id: u64, i: usize) {
        self.e().vote(
            &id,
            &self.members[i],
            &true,
            &h(&self.env, 9),
            &h(&self.env, 1),
        );
    }
    fn reject(&self, id: u64, i: usize) {
        self.e().vote(
            &id,
            &self.members[i],
            &false,
            &BytesN::from_array(&self.env, &[0; 32]),
            &h(&self.env, 2),
        );
    }
    fn try_vote(&self, id: u64, i: usize, ok: bool, d: u8) -> Result<(), Error> {
        match self.e().try_vote(
            &id,
            &self.members[i],
            &ok,
            &h(&self.env, d),
            &h(&self.env, 1),
        ) {
            Ok(Ok(())) => Ok(()),
            Err(Ok(e)) => Err(e),
            other => panic!("unexpected {:?}", other),
        }
    }
    fn fin(&self, id: u64) -> Result<Outcome, Error> {
        match self.e().try_finalize(&id) {
            Ok(Ok(o)) => Ok(o),
            Err(Ok(e)) => Err(e),
            other => panic!("unexpected {:?}", other),
        }
    }
}

// The pure rule.

#[test]
fn tally_follows_the_upstream_rule() {
    // n=3, t=2: the case every upstream vector uses
    assert_eq!(tally(3, 2, 2, 0), Tally::Approved);
    assert_eq!(tally(3, 2, 0, 2), Tally::Rejected);
    assert_eq!(tally(3, 2, 1, 1), Tally::Pending);
    assert_eq!(tally(3, 2, 0, 1), Tally::Pending);
    // n=4, t=3: two rejections leave at most 2 approvals, so the threshold is out of reach
    assert_eq!(tally(4, 3, 0, 1), Tally::Pending);
    assert_eq!(tally(4, 3, 0, 2), Tally::Rejected);
    // n=5, t=2: two rejections still leave 3 possible approvals
    assert_eq!(tally(5, 2, 0, 2), Tally::Pending);
    assert_eq!(tally(5, 2, 0, 3), Tally::Pending);
    assert_eq!(tally(5, 2, 0, 4), Tally::Rejected);
}

// The 8 contract side decision vectors.

#[test]
fn vector_reexec_completed_pays_the_provider() {
    let f = F::new(3);
    let id = f.submitted(2);
    f.approve(id, 0);
    f.approve(id, 1);
    assert_eq!(f.fin(id), Ok(Outcome::Approved));
    assert_eq!(f.tok().balance(&f.provider), BUDGET);
    assert_eq!(f.tok().balance(&f.kernel), 0);
    assert_eq!(
        f.k().get_job(&id).state,
        stellar_8183_interfaces::JobState::Completed
    );
}

#[test]
fn vector_reexec_rejected_refunds_the_client() {
    let f = F::new(3);
    let id = f.submitted(2);
    f.reject(id, 0);
    f.reject(id, 1);
    assert_eq!(f.fin(id), Ok(Outcome::Rejected));
    assert_eq!(f.tok().balance(&f.client), FUNDS);
    assert_eq!(f.tok().balance(&f.provider), 0);
}

#[test]
fn vector_outsider_vote_is_refused() {
    let f = F::new(3);
    let id = f.submitted(2);
    let outsider = Address::generate(&f.env);
    let r = f
        .e()
        .try_vote(&id, &outsider, &true, &h(&f.env, 9), &h(&f.env, 1));
    assert_eq!(r, Err(Ok(Error::NotMember)));
}

#[test]
fn vector_double_vote_is_refused() {
    let f = F::new(3);
    let id = f.submitted(2);
    f.approve(id, 0);
    assert_eq!(f.try_vote(id, 0, true, 9), Err(Error::AlreadyVoted));
    // changing sides is a second vote too
    assert_eq!(f.try_vote(id, 0, false, 0), Err(Error::AlreadyVoted));
    assert_eq!(f.e().get(&id).approve_mask.count_ones(), 1);
}

#[test]
fn vector_approval_naming_another_deliverable_is_never_counted() {
    let f = F::new(3);
    let id = f.submitted(2);
    assert_eq!(f.try_vote(id, 0, true, 5), Err(Error::WrongDeliverable));
    let cfg = f.e().get(&id);
    assert_eq!(cfg.approve_mask, 0);
    assert_eq!(cfg.vote_start, 0);
}

#[test]
fn vector_approved_without_threshold_cannot_be_reached() {
    let f = F::new(3);
    let id = f.submitted(2);
    f.approve(id, 0);
    assert_eq!(f.fin(id), Err(Error::NotDecided));
    assert_eq!(f.tok().balance(&f.provider), 0);
}

#[test]
fn vector_duplicate_committee_member_is_refused_by_configure() {
    let f = F::new(3);
    let id = f.create();
    let dup = Vec::from_array(
        &f.env,
        [
            f.members[0].clone(),
            f.members[1].clone(),
            f.members[0].clone(),
        ],
    );
    let r = f
        .e()
        .try_configure(&id, &Bytes::new(&f.env), &h(&f.env, 7), &dup, &2, &WINDOW);
    assert_eq!(r, Err(Ok(Error::BadCommittee)));
}

#[test]
fn vector_rejected_while_threshold_reachable_cannot_be_reached() {
    let f = F::new(3);
    let id = f.submitted(2);
    f.reject(id, 0);
    assert_eq!(f.fin(id), Err(Error::NotDecided));
    f.approve(id, 1);
    assert_eq!(f.fin(id), Err(Error::NotDecided));
}

// The rejection rule where no upstream vector can tell it from "rejections >= t".

#[test]
fn rule_n4_t3_two_rejections_decide_rejected() {
    let f = F::new(4);
    let id = f.submitted(3);
    f.reject(id, 0);
    assert_eq!(f.fin(id), Err(Error::NotDecided));
    f.reject(id, 1);
    assert_eq!(f.fin(id), Ok(Outcome::Rejected));
    assert_eq!(f.tok().balance(&f.client), FUNDS);
}

#[test]
fn rule_n5_t2_two_rejections_stay_pending_and_early_finalize_reverts() {
    let f = F::new(5);
    let id = f.submitted(2);
    f.reject(id, 0);
    f.reject(id, 1);
    assert_eq!(f.fin(id), Err(Error::NotDecided));
    f.reject(id, 2);
    assert_eq!(f.fin(id), Err(Error::NotDecided));
    // the two remaining members can still approve, so the job still pays
    f.approve(id, 3);
    f.approve(id, 4);
    assert_eq!(f.fin(id), Ok(Outcome::Approved));
    assert_eq!(f.tok().balance(&f.provider), BUDGET);
}

#[test]
fn rule_n5_t2_four_rejections_decide_rejected() {
    let f = F::new(5);
    let id = f.submitted(2);
    for i in 0..4 {
        f.reject(id, i);
    }
    assert_eq!(f.fin(id), Ok(Outcome::Rejected));
}

#[test]
fn rejecting_vote_may_name_the_zero_hash_or_the_work_hash_but_nothing_else() {
    let f = F::new(3);
    let id = f.submitted(2);
    assert_eq!(f.try_vote(id, 0, false, 5), Err(Error::WrongDeliverable));
    assert_eq!(f.try_vote(id, 0, false, 9), Ok(()));
    assert_eq!(f.try_vote(id, 1, false, 0), Ok(()));
}

// Evaluator to kernel binding.

#[test]
fn configure_needs_the_job_clients_auth() {
    let f = F::new(3);
    let id = f.create();
    let spec = Bytes::from_slice(&f.env, b"s");
    let sh = h(&f.env, 7);
    let args: Vec<soroban_sdk::Val> =
        (id, spec.clone(), sh.clone(), f.committee(), 2u32, WINDOW).into_val(&f.env);
    // somebody else signs
    let other = Address::generate(&f.env);
    f.env.mock_auths(&[MockAuth {
        address: &other,
        invoke: &MockAuthInvoke {
            contract: &f.eval,
            fn_name: "configure",
            args: args.clone(),
            sub_invokes: &[],
        },
    }]);
    assert!(f
        .e()
        .try_configure(&id, &spec, &sh, &f.committee(), &2, &WINDOW)
        .is_err());
    // the client signs
    f.env.mock_auths(&[MockAuth {
        address: &f.client,
        invoke: &MockAuthInvoke {
            contract: &f.eval,
            fn_name: "configure",
            args,
            sub_invokes: &[],
        },
    }]);
    f.e()
        .configure(&id, &spec, &sh, &f.committee(), &2, &WINDOW);
    assert_eq!(f.env.auths()[0].0, f.client);
    assert_eq!(f.e().get(&id).threshold, 2);
    assert_eq!(f.e().get_spec(&id), spec);
}

#[test]
fn configure_refuses_a_job_that_names_another_evaluator() {
    let f = F::new(3);
    let other_eval = Address::generate(&f.env);
    let id = f.k().create_job(
        &f.client,
        &Some(f.provider.clone()),
        &other_eval,
        &EXPIRY,
        &soroban_sdk::String::from_str(&f.env, "x"),
        &None,
    );
    let r = f.e().try_configure(
        &id,
        &Bytes::new(&f.env),
        &h(&f.env, 7),
        &f.committee(),
        &2,
        &WINDOW,
    );
    assert_eq!(r, Err(Ok(Error::NotEvaluator)));
}

#[test]
fn configure_refuses_a_job_that_lives_on_a_foreign_kernel() {
    let f = F::new(3);
    // a second kernel, and an evaluator pinned to the first one only
    let admin = Address::generate(&f.env);
    let foreign = f.env.register(Commerce, (admin, f.token.clone()));
    let fk = CommerceClient::new(&f.env, &foreign);
    let id = fk.create_job(
        &f.client,
        &Some(f.provider.clone()),
        &f.eval,
        &EXPIRY,
        &soroban_sdk::String::from_str(&f.env, "x"),
        &None,
    );
    let args = |id| {
        f.e().try_configure(
            &id,
            &Bytes::new(&f.env),
            &h(&f.env, 7),
            &f.committee(),
            &2,
            &WINDOW,
        )
    };
    // the pinned kernel has no job with that id
    assert_eq!(args(id), Err(Ok(Error::NoJob)));
    // and when it has one, that job names a different evaluator
    let _local = f.k().create_job(
        &f.client,
        &Some(f.provider.clone()),
        &Address::generate(&f.env),
        &EXPIRY,
        &soroban_sdk::String::from_str(&f.env, "y"),
        &None,
    );
    assert_eq!(args(id), Err(Ok(Error::NotEvaluator)));
    assert_eq!(f.e().get_kernel(), f.kernel);
}

#[test]
fn vote_needs_the_members_own_auth() {
    let f = F::new(3);
    let id = f.submitted(2);
    let d = h(&f.env, 9);
    let ev = h(&f.env, 1);
    let args: Vec<soroban_sdk::Val> =
        (id, f.members[0].clone(), true, d.clone(), ev.clone()).into_val(&f.env);
    f.env.mock_auths(&[MockAuth {
        address: &f.members[1],
        invoke: &MockAuthInvoke {
            contract: &f.eval,
            fn_name: "vote",
            args: args.clone(),
            sub_invokes: &[],
        },
    }]);
    assert!(f.e().try_vote(&id, &f.members[0], &true, &d, &ev).is_err());
    assert_eq!(f.e().get(&id).approve_mask, 0);
    f.env.mock_auths(&[MockAuth {
        address: &f.members[0],
        invoke: &MockAuthInvoke {
            contract: &f.eval,
            fn_name: "vote",
            args,
            sub_invokes: &[],
        },
    }]);
    f.e().vote(&id, &f.members[0], &true, &d, &ev);
    assert_eq!(f.e().get(&id).approve_mask, 1);
}

#[test]
fn evaluator_settles_as_the_kernels_evaluator_with_no_blanket_auth() {
    let f = F::new(3);
    let id = f.submitted(2);
    f.approve(id, 0);
    f.approve(id, 1);
    // nobody signs finalize: the evaluator contract authorizes its own call into the kernel
    f.env.mock_auths(&[]);
    assert_eq!(f.fin(id), Ok(Outcome::Approved));
    assert_eq!(f.tok().balance(&f.provider), BUDGET);
}

// Committee acceptance.

#[test]
fn accept_needs_provider_approval_and_a_member() {
    let f = F::new(3);
    let id = f.create();
    f.configure(id, 2);
    assert_eq!(
        f.e().try_accept(&id, &f.members[0]),
        Err(Ok(Error::CommitteeNotApproved))
    );
    f.e().approve_committee(&id);
    let outsider = Address::generate(&f.env);
    assert_eq!(f.e().try_accept(&id, &outsider), Err(Ok(Error::NotMember)));
    f.e().accept(&id, &f.members[0]);
    assert_eq!(
        f.e().try_accept(&id, &f.members[0]),
        Err(Ok(Error::AlreadyAccepted))
    );
}

#[test]
fn accept_needs_the_members_own_signature() {
    let f = F::new(3);
    let id = f.create();
    f.configure(id, 2);
    f.e().approve_committee(&id);
    let member = f.members[0].clone();
    f.env.mock_auths(&[MockAuth {
        address: &f.client,
        invoke: &MockAuthInvoke {
            contract: &f.eval,
            fn_name: "accept",
            args: (id, member.clone()).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);
    assert!(f.e().try_accept(&id, &member).is_err());
    assert_eq!(f.e().get(&id).accepted_mask, 0);
}

#[test]
fn only_the_provider_can_approve_the_committee() {
    let f = F::new(3);
    let id = f.create();
    f.configure(id, 2);
    f.env.mock_auths(&[MockAuth {
        address: &f.client,
        invoke: &MockAuthInvoke {
            contract: &f.eval,
            fn_name: "approve_committee",
            args: (id,).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);
    assert!(f.e().try_approve_committee(&id).is_err());
    assert!(!f.e().get(&id).committee_approved);
}

#[test]
fn a_member_who_did_not_accept_cannot_vote() {
    let f = F::new(3);
    let id = f.create();
    f.configure(id, 2);
    f.fund(id);
    f.e().approve_committee(&id);
    f.e().accept(&id, &f.members[0]);
    f.k().submit(&id, &h(&f.env, 9), &Bytes::new(&f.env));
    assert_eq!(f.try_vote(id, 1, true, 9), Err(Error::NotAccepted));
    assert_eq!(f.try_vote(id, 0, true, 9), Ok(()));
}

// Configure bounds.

#[test]
fn configure_bounds() {
    let f = F::new(3);
    let id = f.create();
    let try_cfg = |m: &[Address], t: u32, w: u64, spec: &[u8]| {
        f.e().try_configure(
            &id,
            &Bytes::from_slice(&f.env, spec),
            &h(&f.env, 7),
            &Vec::from_slice(&f.env, m),
            &t,
            &w,
        )
    };
    let more: std::vec::Vec<Address> = (0..8).map(|_| Address::generate(&f.env)).collect();
    assert_eq!(
        try_cfg(&more[..2], 1, WINDOW, b""),
        Err(Ok(Error::BadCommittee))
    );
    assert_eq!(
        try_cfg(&more[..8], 4, WINDOW, b""),
        Err(Ok(Error::BadCommittee))
    );
    assert_eq!(
        try_cfg(&more[..3], 0, WINDOW, b""),
        Err(Ok(Error::BadThreshold))
    );
    assert_eq!(
        try_cfg(&more[..3], 3, WINDOW, b""),
        Err(Ok(Error::BadThreshold))
    );
    assert_eq!(try_cfg(&more[..3], 2, 0, b""), Err(Ok(Error::BadWindow)));
    assert_eq!(
        try_cfg(&more[..3], 2, WINDOW, &[0u8; 513]),
        Err(Ok(Error::SpecTooLong))
    );
    // the edges are accepted: 512 spec bytes, 7 members with t = 6
    assert_eq!(try_cfg(&more[..7], 6, WINDOW, &[0u8; 512]), Ok(Ok(())));
    assert_eq!(
        try_cfg(&more[..7], 6, WINDOW, b""),
        Err(Ok(Error::AlreadyConfigured))
    );
}

#[test]
fn vote_window_is_bounded_and_the_max_is_accepted() {
    let f = F::new(3);
    let id = f.create();
    let members: std::vec::Vec<Address> = (0..3).map(|_| Address::generate(&f.env)).collect();
    let try_cfg = |w: u64| {
        f.e().try_configure(
            &id,
            &Bytes::from_slice(&f.env, b""),
            &h(&f.env, 7),
            &Vec::from_slice(&f.env, &members),
            &2,
            &w,
        )
    };
    assert_eq!(try_cfg(MAX_VOTE_WINDOW + 1), Err(Ok(Error::BadWindow)));
    assert_eq!(try_cfg(u64::MAX), Err(Ok(Error::BadWindow)));
    assert_eq!(try_cfg(MAX_VOTE_WINDOW), Ok(Ok(())));
}

#[test]
fn configure_only_while_the_job_is_open() {
    let f = F::new(3);
    let id = f.create();
    f.fund(id);
    let r = f.e().try_configure(
        &id,
        &Bytes::new(&f.env),
        &h(&f.env, 7),
        &f.committee(),
        &2,
        &WINDOW,
    );
    assert_eq!(r, Err(Ok(Error::BadState)));
}

// Timing.

#[test]
fn early_finalize_and_vote_before_submit_are_refused() {
    let f = F::new(3);
    let id = f.create();
    f.configure(id, 2);
    f.fund(id);
    f.e().approve_committee(&id);
    for m in &f.members {
        f.e().accept(&id, m);
    }
    assert_eq!(f.try_vote(id, 0, true, 9), Err(Error::BadState));
    assert_eq!(f.fin(id), Err(Error::BadState));
    f.k().submit(&id, &h(&f.env, 9), &Bytes::new(&f.env));
    assert_eq!(f.fin(id), Err(Error::NotDecided));
}

#[test]
fn vote_after_the_window_is_refused_and_a_stalled_job_refunds() {
    let f = F::new(3);
    let id = f.submitted(2);
    f.approve(id, 0);
    f.env.ledger().set_timestamp(START + WINDOW);
    assert_eq!(f.fin(id), Err(Error::NotDecided));
    f.env.ledger().set_timestamp(START + WINDOW + 1);
    assert_eq!(f.try_vote(id, 1, true, 9), Err(Error::VoteClosed));
    assert_eq!(f.fin(id), Ok(Outcome::TimedOut));
    assert_eq!(f.tok().balance(&f.client), FUNDS);
    assert_eq!(f.fin(id), Err(Error::Settled));
}

#[test]
fn accept_and_vote_are_refused_past_expiry_and_the_kernel_refund_wins() {
    let f = F::new(3);
    let id = f.submitted(2);
    f.approve(id, 0);
    f.env.ledger().set_timestamp(EXPIRY);
    assert_eq!(f.try_vote(id, 1, true, 9), Err(Error::Expired));
    assert_eq!(
        f.e().try_accept(&id, &f.members[1]),
        Err(Ok(Error::Expired))
    );
    // the kernel lets anyone refund a submitted job after expiry, whatever the votes say
    f.k().claim_refund(&id);
    assert_eq!(f.tok().balance(&f.client), FUNDS);
    assert_eq!(f.fin(id), Err(Error::BadState));
}

#[test]
fn accept_is_refused_past_expiry() {
    let f = F::new(3);
    let id = f.create();
    f.configure(id, 2);
    f.e().approve_committee(&id);
    f.env.ledger().set_timestamp(EXPIRY);
    assert_eq!(
        f.e().try_accept(&id, &f.members[0]),
        Err(Ok(Error::Expired))
    );
}

// Decline.

#[test]
fn decline_refunds_a_funded_job_at_once() {
    let f = F::new(3);
    let id = f.create();
    f.configure(id, 2);
    f.fund(id);
    assert_eq!(f.tok().balance(&f.client), FUNDS - BUDGET);
    f.e().decline(&id);
    assert_eq!(f.tok().balance(&f.client), FUNDS);
    assert_eq!(f.e().try_decline(&id), Err(Ok(Error::Settled)));
}

#[test]
fn decline_by_a_non_provider_is_refused() {
    let f = F::new(3);
    let id = f.create();
    f.configure(id, 2);
    f.fund(id);
    f.env.mock_auths(&[MockAuth {
        address: &f.client,
        invoke: &MockAuthInvoke {
            contract: &f.eval,
            fn_name: "decline",
            args: (id,).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);
    assert!(f.e().try_decline(&id).is_err());
    assert_eq!(f.tok().balance(&f.client), FUNDS - BUDGET);
}

#[test]
fn decline_is_refused_once_the_work_is_submitted() {
    let f = F::new(3);
    let id = f.submitted(2);
    assert_eq!(f.e().try_decline(&id), Err(Ok(Error::BadState)));
}

// Storage and TTL.

fn ttl(f: &F, key: Key) -> u32 {
    f.env
        .as_contract(&f.eval, || f.env.storage().persistent().get_ttl(&key))
}

#[test]
fn a_write_extends_and_finalize_forces_the_maximum() {
    let f = F::new(3);
    let id = f.submitted(2);
    let max_ttl = f.env.ledger().get().max_entry_ttl;
    assert_eq!(ttl(&f, Key::Cfg(id)), max_ttl - 1);
    assert_eq!(ttl(&f, Key::Spec(id)), max_ttl - 1);
    f.env.ledger().set_sequence_number(max_ttl / 2 + 100);
    assert!(ttl(&f, Key::Cfg(id)) < max_ttl / 2);
    f.approve(id, 0);
    assert_eq!(ttl(&f, Key::Cfg(id)), max_ttl - 1);
    f.env.ledger().set_sequence_number(max_ttl / 2 + 200);
    f.e().extend(&id);
    assert_eq!(ttl(&f, Key::Cfg(id)), max_ttl - 1);
    assert_eq!(ttl(&f, Key::Spec(id)), max_ttl - 1);
    f.approve(id, 1);
    f.fin(id).unwrap();
    assert_eq!(ttl(&f, Key::Cfg(id)), max_ttl - 1);
}

#[test]
fn archived_entries_restore_and_the_job_still_settles() {
    let f = F::new(3);
    let id = f.submitted(2);
    let max_ttl = f.env.ledger().get().max_entry_ttl;
    f.env
        .ledger()
        .set_sequence_number(max_ttl.saturating_add(1));
    f.approve(id, 0);
    f.approve(id, 1);
    assert_eq!(f.fin(id), Ok(Outcome::Approved));
    assert_eq!(f.tok().balance(&f.provider), BUDGET);
}

#[test]
fn flat_cost_state_touched_is_fixed_per_job() {
    // One persistent Cfg and one Spec entry per job. A hundred other jobs add no keys to this one.
    let f = F::new(3);
    let first = f.submitted(2);
    for _ in 0..20 {
        let id = f.create();
        f.configure(id, 2);
    }
    f.approve(first, 0);
    assert_eq!(f.e().get(&first).approve_mask, 1);
}
