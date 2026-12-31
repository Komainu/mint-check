/** 18号。6号で点検したトークンの変化を、買い手が持つ基準から比較する。 */
import type { Product } from "../../shop/types";
import { ADDRESS, HASH, NUMBER, BPS, DEFAULT_BPS, preflight } from "./input";
import { PRICE, compare, runWatch } from "./watch";
import { SOURCES, isSource } from "./sources";
import sample from "./sample.json";

export const usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const inputSchema = {
  properties: {
    address: {
      type: "string",
      pattern: ADDRESS,
      description: "Base ERC-20. Address alone buys an initial report even if unchanged.",
    },
    sinceBlock: {
      type: "string",
      pattern: NUMBER,
      description: "Decimal Base block. Use next for follow-ups. Only matching changes settle.",
    },
    sinceHash: {
      type: "string",
      pattern: HASH,
      description: "Optional hash of sinceBlock. A mismatch stops the comparison.",
    },
    supplyBps: {
      type: "string",
      pattern: BPS,
      description: "100 = 1% (default), 0 = any net movement, off = controls and decimals only.",
    },
    ref: {
      type: "string",
      enum: [...SOURCES],
      description: "Optional referral label. Does not affect results or price.",
    },
  },
  required: ["address"],
};
const request = { address: usdc, supplyBps: DEFAULT_BPS };
const example = compare(request, sample[0], sample[1]).body as Record<string, unknown>;
const obj = { type: "object" };
export const baseTokenWatch: Product = {
  slug: "base-token-watch",
  serviceName: "Base Token Watch",
  price: () => PRICE,
  description:
    "What changed since your last Base ERC-20 check? Compare owner(), paused(), proxy slots, decimals and net supply at two blocks. Without sinceBlock the initial 432,000-block report costs $0.005 even if unchanged. Reuse next with sinceBlock: $0.005 only for matching changes, 404 otherwise. Default net supply threshold 1%. Pull only, misses reversals. Free dated example: /api/base-token-watch/sample",
  tags: ["base", "erc20", "token-monitoring", "proxy-upgrades", "supply-change"],
  bazaar: { inputExample: { ...request, ref: "bazaar" }, inputSchema, outputExample: example },
  manifest: {
    version: "0.1.0",
    inputs: { type: "object", ...inputSchema },
    outputs: {
      type: "object",
      properties: {
        address: { type: "string" },
        chainId: { type: "integer" },
        kind: { type: "string" },
        from: obj,
        to: obj,
        elapsedSeconds: { type: "integer" },
        supplyBps: { type: "string" },
        settlementReason: { type: "string" },
        matchedFields: { type: "array", items: { type: "string" } },
        supplyStatus: { type: "string" },
        changes: { type: "array", items: obj },
        before: obj,
        after: obj,
        supplyDelta: {
          type: ["object", "null"],
          description: "Signed units and percentage. Null if decimals changed.",
        },
        next: { type: "object", description: "Pass as the entire next JSON request. Keep on 404 NO_MATCH." },
        notMeasured: { type: "array", items: { type: "string" } },
        limits: { type: "array", items: { type: "string" } },
      },
    },
  },
  preflight,
  run: (input) => runWatch(input),
};

export function watchSample(origin: string, source: string | null = null) {
  const ref = isSource(source) ? source : "sample";
  const initial = { ...request, ref };
  const sinceBlock = sample[0].block.number;
  const follow = compare({ ...initial, sinceBlock }, sample[0], sample[1]);
  return {
    sample: true,
    live: false,
    token: "Base USDC",
    costUsdc: "0",
    note: "Historical example. For a live report use request below, not the historical cursor.",
    request: initial,
    quoteUrl: origin + "/api/base-token-watch?" + new URLSearchParams(initial),
    pricing: {
      successUsdc: PRICE.slice(1),
      initial: "Paid even without changes.",
      followUp: "Each call needs authorization. Send next via x402. Keep next on 404 NO_MATCH, no settlement.",
      failure: "Confirm settlement before signing again after an ambiguous payment error.",
    },
    historicalResponse: example,
    followUpExample: {
      sameTwoBlocks: true,
      sinceBlock: String(sinceBlock),
      supplyBps: DEFAULT_BPS,
      status: follow.status,
      body: follow.body,
    },
    evidence: sample.map((s) => "https://basescan.org/block/" + s.block.number),
  };
}
