import { formatUnits } from "viem";
import { USDC, type Query } from "./input";
export type Hit = { block: number; txHash: string; logIndex: number; sender: string };
export const iso = (s: number) => new Date(s * 1000).toISOString().replace(".000Z", "Z");
// Baseの200msブロック期間の基準点。RPC側でも窓の両端を検査する。
export const blockAt = (sec: number) => 77257992 + (sec - 1798641974) * 5;
export const seconds = (block: number) => 1798641974 + Math.floor((block - 77257992) / 5);
export function bounds(q: Query) {
  const center = Date.parse(q.at) / 1000;
  const start = center - q.radiusSec,
    end = center + q.radiusSec;
  return { start: iso(start), endExclusive: iso(end), firstBlock: blockAt(start), lastBlock: blockAt(end) - 1 };
}
export const fail = (status: number, code: string, error: string) => ({
  status,
  body: { code, error, charged: false },
});
export const caution =
  "A transfer cannot prove order settlement, delivery, or whether to pay again. Check the original order with the seller before retrying.";
export function reconcile(q: Query, hits: Hit[]) {
  const window = bounds(q);
  const t = Date.parse(q.at) / 1000;
  const list = hits
    .filter((l) => l.block >= window.firstBlock && l.block <= window.lastBlock && (!q.sender || q.sender === l.sender))
    .map((l) => ({
      ...l,
      time: iso(seconds(l.block)),
      offsetSec: seconds(l.block) - t,
      explorer: "https://basescan.org/tx/" + l.txHash + "#eventlog",
    }))
    .sort((a, b) => Math.abs(a.offsetSec) - Math.abs(b.offsetSec) || a.block - b.block || a.logIndex - b.logIndex);
  if (!list.length)
    return fail(404, "NO_MATCH", "No matching transfer in this window. This is not proof of nonpayment. " + caution);
  if (list.length > 100)
    return fail(422, "TOO_MANY", "More than 100 candidates. Narrow the time window or add sender.");
  return {
    status: 200,
    body: {
      chainId: 8453,
      asset: USDC,
      recipient: q.recipient,
      sender: q.sender ?? null,
      amountAtomic: q.amountAtomic,
      amountUsdc: formatUnits(BigInt(q.amountAtomic), 6),
      at: q.at,
      radiusSec: q.radiusSec,
      window,
      match: list.length === 1 ? "ONE_CANDIDATE" : "MULTIPLE_CANDIDATES",
      count: list.length,
      transactionCount: new Set(list.map((l) => l.txHash)).size,
      orderSettlement: "unknown",
      delivery: "unknown",
      caution,
      candidates: list,
    },
  };
}
