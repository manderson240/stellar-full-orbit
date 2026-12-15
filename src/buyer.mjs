import { parseTerms } from './terms.mjs';
import { deliverableOf } from './deliverable.mjs';

// The paying side. It trusts only contracts it pinned, and it ignores a body whose hash is not
// the work hash stored by the kernel.

export class BuyerRefusal extends Error {
  name = 'BuyerRefusal';
}

const refuse = (m) => {
  throw new BuyerRefusal(m);
};

/**
 * @param {object} o
 * @param {{network:string, kernel:string, evaluator:string, kernelWasmHash:string, evaluatorWasmHash:string, maxAmount:bigint}} o.pins
 * @param {object} o.chain  getToken, getWasmHash, getJob
 */
export function createBuyer({ pins, chain }) {
  return {
    /** Run before signing anything. Returns the parsed entry. */
    async checkTerms(body) {
      const t = parseTerms(body);
      const x = t.extra;
      if (t.network !== pins.network) refuse('network is not the pinned network');
      if (BigInt(t.amount) > pins.maxAmount) refuse('amount is above the most I will pay');
      if (x.jobs !== pins.kernel) refuse('escrow is not the pinned kernel');
      if (x.evaluator !== pins.evaluator) refuse('evaluator is not the pinned evaluator');
      if (!x.asset) refuse('terms carry no asset, so the token cannot be checked');
      if ((await chain.getToken(x.jobs)) !== x.asset) refuse('extra.asset is not the kernel token');
      if ((await chain.getWasmHash(x.jobs)) !== pins.kernelWasmHash) refuse('kernel wasm hash is not the pinned one');
      if ((await chain.getWasmHash(x.evaluator)) !== pins.evaluatorWasmHash) refuse('evaluator wasm hash is not the pinned one');
      return t;
    },

    /** Accepts a response body only if its keccak256 is the work hash the kernel holds. */
    async acceptBody({ jobId, manifest, headerDeliverable }) {
      const job = await chain.getJob(jobId);
      if (!job.workHash) refuse('the kernel holds no submitted work hash for this job yet');
      const got = deliverableOf(manifest);
      if (got !== job.workHash) refuse('body hash differs from the kernel work hash, body ignored');
      if (headerDeliverable !== undefined && headerDeliverable !== job.workHash) refuse('X-ARL-Deliverable differs from the kernel work hash');
      return manifest;
    },
  };
}
