import { canonicalize } from './jcs.mjs';
import { keccakHex } from './keccak.mjs';

// A port of the settlement binding and committee decision checks of upstream `checkEvidence`
// (armanalabsai/arlcoin.io packages/protocol/src/evidence.ts at 3ce324e948). Error messages are
// upstream's. Not ported: the schema checks parseTask, parseProof, parsePolicy and the
// task against policy and proof against task checks, and the arbiter ruling (dispute layer).

export class EvidenceError extends Error {
  name = 'EvidenceError';
}

const hashOf = (doc) => keccakHex(canonicalize(doc));
const TIER_INDEX = { fallback: 0, reexecution: 1, attested: 2 };
const obj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

const taskHash = (task) => hashOf(task);
const committedSpecHash = (task) =>
  task.workload.class === 'reexec' && task.workload.spec_hash !== undefined
    ? task.workload.spec_hash
    : taskHash(task);
const submittedDeliverable = (proof) =>
  proof.result_manifest !== undefined ? hashOf(proof.result_manifest) : hashOf(proof);

export function checkEvidence(doc) {
  if (!obj(doc) || doc.version !== 'arl-evidence/2') throw new EvidenceError('version must be arl-evidence/2');
  const s = doc.settlement;
  if (!obj(s) || s.version !== 'arl-evidence/1') throw new EvidenceError('settlement must be arl-evidence/1');
  if (!obj(s.job) || !obj(s.config) || !Array.isArray(s.config.committee) || !Array.isArray(s.votes)) {
    throw new EvidenceError('settlement record is incomplete');
  }
  const { task, proof, policy } = doc;
  if (hashOf(policy) !== doc.policy_hash) throw new EvidenceError('policy_hash does not match the policy');
  if (task.verification.policy !== `arl-policy/1:${policy.id}`) throw new EvidenceError('the task names another policy');

  if (proof.chain_id !== s.chainId) throw new EvidenceError('proof chain differs from the settlement');
  if (proof.jobs.toLowerCase() !== s.jobs.toLowerCase()) throw new EvidenceError('proof escrow differs');
  if (proof.job_id !== s.jobId) throw new EvidenceError('proof job id differs');

  const th = taskHash(task);
  if (!s.job.description.startsWith(`arl-task:${th} `)) throw new EvidenceError('the on-chain description does not name this task');
  if (s.job.budget !== task.payment.budget) throw new EvidenceError('on-chain budget differs from the task');
  if (s.config.specHash !== committedSpecHash(task)) throw new EvidenceError("on-chain specHash differs from the task's committed spec hash");
  if (s.config.tier !== TIER_INDEX[task.verification.tier]) throw new EvidenceError('on-chain tier differs');
  if (s.config.threshold !== task.verification.threshold) throw new EvidenceError('on-chain threshold differs');
  if (s.config.committee.length !== task.verification.committee_size) throw new EvidenceError('on-chain committee size differs');
  const committee = new Set(s.config.committee.map((a) => a.toLowerCase()));
  if (committee.size !== s.config.committee.length) throw new EvidenceError('duplicate committee member');

  const deliverable = submittedDeliverable(proof);
  if (s.submitted === null) throw new EvidenceError('nothing was submitted for this job');
  if (s.submitted.deliverable !== deliverable) throw new EvidenceError("the submitted deliverable is not this proof's");

  const voted = new Set();
  let approvals = 0;
  let rejections = 0;
  for (const v of s.votes) {
    const who = v.validator.toLowerCase();
    if (!committee.has(who)) throw new EvidenceError(`vote from outside the committee: ${v.validator}`);
    if (voted.has(who)) throw new EvidenceError(`double vote: ${v.validator}`);
    voted.add(who);
    if (v.approve) {
      if (v.deliverable !== deliverable) throw new EvidenceError('an approval names another deliverable');
      approvals += 1;
    } else rejections += 1;
  }

  const threshold = task.verification.threshold;
  if (s.decided?.approved === true && approvals < threshold) {
    throw new EvidenceError('decided approved without enough approvals');
  }
  const open = s.config.committee.length - approvals - rejections;
  if (s.decided?.approved === false && approvals + open >= threshold) {
    throw new EvidenceError('decided rejected while the threshold was still reachable');
  }
  if (s.settlement === null) return { outcome: 'pending', approvals, rejections, overturned: false };
  if (s.settlement.outcome === 'completed' && (s.decided === null || s.finalized === null)) {
    throw new EvidenceError('a completed settlement needs a decision and a finalization');
  }
  if (s.finalized !== null && s.finalized.approved !== (s.settlement.outcome === 'completed')) {
    throw new EvidenceError('finalization and settlement disagree');
  }
  return { outcome: s.settlement.outcome, approvals, rejections, overturned: false };
}
