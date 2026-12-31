import { formatUnits } from "viem";
import type { ProductInput, ProductResult } from "../../shop/types";
import { parseQuery, type Query } from "./input";
import { baseReader, Unsupported, type Snapshot } from "./rpc";

export const PRICE = "$0.005";
export const DEFAULT_SPAN = 432_000;
const controls = [
  "owner",
  "paused",
  "implementation",
  "admin",
  "beacon",
  "legacyImplementation",
  "legacyAdmin",
  "decimals",
] as const;
const limits = [
  "Two snapshots only. Reversals between them are invisible. No push notifications.",
  "Contract values and proxy slots only. Other roles, upgrade paths or beacon logic may change undetected.",
  "Net total supply, not gross mints, burns or circulating supply. No safety or trading verdict.",
];
function fail(status: number, code: string, error: string): ProductResult {
  return { status, body: { code, error, charged: false } };
}
function display({ block: _block, ...s }: Snapshot) {
  return { ...s, supply: formatUnits(BigInt(s.supplyRaw), s.decimals) };
}
function emptySlots(s: Snapshot) {
  return !s.implementation && !s.admin && !s.beacon && !s.legacyImplementation && !s.legacyAdmin;
}

/** 初回と再照会、見本と本番で一つの判定を使う。割合の比較は丸めずに行う。 */
export function compare(q: Query, before: Snapshot, after: Snapshot): ProductResult {
  const a = BigInt(before.supplyRaw),
    delta = BigInt(after.supplyRaw) - a;
  const magnitude = delta < 0n ? -delta : delta;
  const scaleChanged = before.decimals !== after.decimals;
  const changes: Array<{ field: string; before: unknown; after: unknown }> = [];
  const notMeasured: string[] = [];
  for (const key of controls) {
    if ((key === "owner" || key === "paused") && (before[key] === null || after[key] === null)) {
      if (before[key] !== after[key])
        return fail(422, "COVERAGE_CHANGED", key + "() readable at only one block. Check manually.");
      notMeasured.push(key + "() unavailable at both blocks");
    } else if (before[key] !== after[key]) {
      changes.push({ field: key, before: before[key], after: after[key] });
    }
  }
  if (q.supplyBps === "off" && notMeasured.length === 2 && emptySlots(before) && emptySlots(after) && !scaleChanged)
    return fail(
      422,
      "NO_CONTROL_SURFACE",
      "No readable owner, pause or populated proxy slots. Enable supply tracking.",
    );
  const supplyStatus = scaleChanged
    ? "decimals_changed"
    : q.supplyBps === "off"
      ? "disabled"
      : delta === 0n
        ? "unchanged"
        : magnitude * 10_000n >= a * BigInt(q.supplyBps)
          ? "matched"
          : "below_threshold";
  if (supplyStatus === "matched")
    changes.push({ field: "supplyRaw", before: before.supplyRaw, after: after.supplyRaw });
  const cursor = (s: Snapshot) => ({
    address: q.address,
    sinceBlock: String(s.block.number),
    sinceHash: s.block.hash,
    supplyBps: q.supplyBps,
    ...(q.ref ? { ref: q.ref } : {}),
  });
  const meta = {
    chainId: 8453,
    address: q.address,
    from: before.block,
    to: after.block,
    elapsedSeconds: (Date.parse(after.block.time) - Date.parse(before.block.time)) / 1000,
    supplyBps: q.supplyBps,
    notMeasured,
    limits,
  };
  const initial = q.sinceBlock === undefined;
  // 該当なしで基準を進めると、少しずつ積み上がる純増減を見逃す。
  if (!initial && !changes.length)
    return { status: 404, body: { code: "NO_MATCH", charged: false, ...meta, next: cursor(before) } };
  return {
    status: 200,
    body: {
      ...meta,
      kind: initial ? "initial_report" : "matching_change",
      settlementReason: initial ? "initial_report" : "matched_fields",
      matchedFields: changes.map((c) => c.field),
      supplyStatus,
      changes,
      before: display(before),
      after: display(after),
      supplyDelta: scaleChanged
        ? null
        : {
            raw: String(delta),
            units: formatUnits(delta, after.decimals),
            percentTruncated6: a === 0n ? null : formatUnits((delta * 100_000_000n) / a, 6),
          },
      next: cursor(after),
    },
  };
}

export async function runWatch(input: ProductInput, reader = baseReader()): Promise<ProductResult> {
  const q = parseQuery(input);
  if (typeof q === "string") return fail(400, "INVALID_QUERY", q);
  try {
    const end = await reader.head();
    const start = q.sinceBlock ?? end.number - DEFAULT_SPAN;
    if (start < 1 || start > end.number) return fail(400, "BLOCK_RANGE", "Choose a Base block before the safe head.");
    if (start === end.number) return fail(409, "WAIT_FOR_BLOCK", "No newer safe block yet. Keep your cursor.");
    const [before, after] = await Promise.all([
      reader.snapshot(q.address, start),
      reader.snapshot(q.address, end.number),
    ]);
    if (
      after.block.hash !== end.hash ||
      after.block.time !== end.time ||
      before.block.number !== start ||
      after.block.number !== end.number ||
      Date.parse(before.block.time) >= Date.parse(end.time)
    )
      throw Error();
    if (q.sinceHash && before.block.hash !== q.sinceHash)
      return fail(409, "BASELINE_MISMATCH", "Baseline hash differs. Confirm the original block before restarting.");
    return compare(q, before, after);
  } catch (e) {
    if (e instanceof Unsupported)
      return fail(
        422,
        "TOKEN_UNAVAILABLE",
        "Need totalSupply() and decimals() at both blocks. For a new token, use a sinceBlock after deployment.",
      );
    return fail(502, "RPC_UNAVAILABLE", "Base data unavailable, stale or inconsistent. Keep your cursor.");
  }
}
