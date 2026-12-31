/** 19号。取引番号を見失った場合に Base USDC の送金候補を探す。 */
import type { Product } from "../../shop/types";
import { ADDRESS, AMOUNT, ISO, RADIUS, PRICE, preflight, parse } from "./input";
import { reconcile } from "./reconcile";
import { run } from "./rpc";
import fixture from "./fixture.json";

const inputSchema = {
  properties: {
    recipient: { type: "string", pattern: ADDRESS, description: "Base recipient (payTo)." },
    amountUsdc: { type: "string", pattern: AMOUNT, description: "Positive USDC decimal string, up to 6 places." },
    at: { type: "string", pattern: ISO, description: "Approximate UTC time. Window starts on or after 2026-11-06." },
    sender: { type: "string", pattern: ADDRESS, description: "Optional USDC sender, not the relayer." },
    radiusSec: {
      type: "string",
      pattern: RADIUS,
      description: "1-300 seconds each side, default 30. Start included, end excluded.",
    },
  },
  required: ["recipient", "amountUsdc", "at"],
};
export function historical(radiusSec = 300) {
  const q = parse({ ...fixture.q, radiusSec: String(radiusSec) });
  if (typeof q === "string") throw Error(q);
  const hits = fixture.events.map(([block, logIndex, txHash]) => ({
    block: Number(block),
    logIndex: Number(logIndex),
    txHash: String(txHash),
    sender: fixture.q.sender,
  }));
  const result = reconcile(q, hits);
  if (result.status !== 200) throw Error("Invalid reference interval");
  return result.body as Record<string, unknown>;
}
const request = { ...fixture.q, radiusSec: "5" };
const example = historical(5);
const str = { type: "string" },
  num = { type: "integer" };
export const baseUsdcReconcile: Product = {
  slug: "base-usdc-reconcile",
  serviceName: "Base USDC Reconcile",
  price: () => PRICE,
  description:
    "Missing a tx hash after a timeout? Find matching Base USDC transfers by recipient, exact amount and approximate UTC time. Optionally filter by sender. Returns transaction hashes, log indices and offsets. $0.001 once per successful report (1-100 candidates). No matches: 404, no settlement. Cannot prove order payment or delivery. Never auto-retry a payment. Free historical demo: /api/base-usdc-reconcile/demo",
  tags: ["base", "usdc", "reconciliation", "x402", "transfer-search"],
  bazaar: { inputExample: request, inputSchema, outputExample: example },
  manifest: {
    version: "0.1.0",
    inputs: { type: "object", ...inputSchema },
    outputs: {
      type: "object",
      properties: {
        chainId: num,
        asset: str,
        recipient: str,
        sender: { type: ["string", "null"] },
        amountUsdc: str,
        amountAtomic: str,
        at: str,
        radiusSec: num,
        window: { type: "object" },
        match: { type: "string", enum: ["ONE_CANDIDATE", "MULTIPLE_CANDIDATES"] },
        count: num,
        transactionCount: num,
        candidates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              txHash: str,
              block: num,
              logIndex: num,
              sender: str,
              time: str,
              offsetSec: num,
              explorer: str,
            },
          },
        },
        orderSettlement: str,
        delivery: str,
        caution: str,
        source: { type: "object", description: "Live reports include the safe height and boundary block hashes." },
      },
    },
  },
  preflight,
  run,
  omitTarget: true,
};
export function reconcileSample() {
  return {
    sample: true,
    live: false,
    costUsdc: "0",
    note: "Fixed historical Base data. Never authorize the sample request to preview it. One candidate cannot establish an order match.",
    request,
    response: example,
  };
}
