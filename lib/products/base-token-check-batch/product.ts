/**
 * 17号商品: Base Token Check Batch（Base Token Check を最大10件まとめて）
 * 企画: CMD-48（x402 週次サイクル 2026-12-24）。巡回でない客が付いている唯一の商品が Base Token Check で、
 * 0x84e2…4bfa は 12/19 に別々のトークン5つを1件ずつ照会していた。まとめて払える形を足して、まとめ照会が来るかを見る。
 *
 * 別の窓口にした理由（CMD-48 のやること2）: 料金所の価格は窓口ごとに1つで（catalog.ts の buildRouteConfig）、
 * 入力の形もマニフェストに入るため、Base Token Check に addresses= を足すとマニフェストのハッシュが変わり、
 * OpenSea のツール1074 の記録と合わなくなる。単品の窓口・値段・説明文は1文字も変えない。
 * 窓口の URL は店の決まり（/api/<slug>、slug は表示名から作る OpenSea のスラッグ）に合わせて /api/base-token-check-batch。
 */
import { createPublicClient, http, type PublicClient } from "viem";
import { base } from "viem/chains";
import type { Product } from "@/lib/shop/types";
import { isValidAddress } from "../mint-check/checks";
import { runTokenCheck, type TokenCheckResult } from "../base-token-check/checks";

export const BATCH_MIN = 2;
export const BATCH_MAX = 10;

const DISCLAIMER =
  "On-chain facts and bytecode heuristics only. Not an audit, not a honeypot simulation, not financial advice.";

/** "0xA,0xB 0xC" → 重なりを除いた並び（大文字小文字は区別しない）。形の誤りは bad に分ける */
export function parseAddresses(raw: string | null | undefined): { addresses: string[]; bad: string[] } {
  const parts = (raw ?? "").split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
  const seen = new Set<string>();
  const addresses: string[] = [];
  const bad: string[] = [];
  for (const p of parts) {
    if (!isValidAddress(p)) {
      bad.push(String(p).slice(0, 60));
      continue;
    }
    const k = p.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    addresses.push(p);
  }
  return { addresses, bad };
}

export type BatchItem =
  | { address: string; ok: true; result: TokenCheckResult }
  | { address: string; ok: false; error: string };

export interface BatchResult {
  chain: "base";
  checkedAt: string;
  count: number;
  succeeded: number;
  failed: number;
  pricing: { price: string; perToken: string; singleEndpoint: string };
  results: BatchItem[];
  disclaimer: string;
}

/** 全部を同時に読む。1件の失敗はほかに広げず、理由つきでその件だけ ok:false にする */
export async function runBatch(
  addresses: string[],
  client: PublicClient,
  opts: { sourcify?: boolean; price?: string } = {},
): Promise<BatchResult> {
  const settled = await Promise.allSettled(addresses.map(a => runTokenCheck(a, client, { sourcify: opts.sourcify })));
  const results: BatchItem[] = settled.map((s, i) =>
    s.status === "fulfilled"
      ? { address: s.value.address, ok: true, result: s.value }
      : { address: addresses[i], ok: false, error: "Upstream RPC failed for this token; it was not checked." },
  );
  const succeeded = results.filter(r => r.ok).length;
  const price = opts.price ?? "$0.05";
  const cents = Number(price.replace("$", ""));
  return {
    chain: "base",
    checkedAt: new Date().toISOString(),
    count: results.length,
    succeeded,
    failed: results.length - succeeded,
    pricing: {
      price,
      perToken: `$${(cents / results.length).toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`,
      singleEndpoint: "/api/base-token-check ($0.01 per token)",
    },
    results,
    disclaimer: DISCLAIMER,
  };
}

/**
 * まとめて読む用の接続。同時に出した読み取りを JSON-RPC の batch で1通にまとめる
 * （10件 × 1件あたり約15回の読み取りを、Workers の1リクエストあたりの外部接続の上限より十分少ない数に収めるため）。
 */
export function makeBatchClient(rpcUrl?: string): PublicClient {
  return createPublicClient({
    chain: base,
    transport: http(rpcUrl || undefined, { timeout: 15_000, retryCount: 1, batch: { batchSize: 200, wait: 0 } }),
  }) as PublicClient;
}

const price = () => process.env.TOKEN_CHECK_BATCH_PRICE || "$0.05";

export const baseTokenCheckBatch: Product = {
  slug: "base-token-check-batch",
  serviceName: "Base Token Check Batch",
  description:
    "Base Token Check for 2 to 10 ERC-20 tokens on Base in one payment: $0.05 per call, so 10 tokens cost $0.005 each, half the single price. Per token: who controls it (renounced, single key or Safe), upgradeable proxy, verified source, owner and deployer share, and mint, pause, blacklist, fee, trading-switch and wallet-limit functions. Each token is ok or failed with a reason. Bad input is not charged. Not an audit, not financial advice.",
  tags: ["erc20", "token-safety", "base", "batch", "rug-check"],
  price,

  bazaar: {
    inputExample: {
      addresses: "0x4200000000000000000000000000000000000006,0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    },
    inputSchema: {
      properties: {
        addresses: {
          type: "string",
          description:
            "2 to 10 ERC-20 token contracts on Base, separated by commas (0x-prefixed, 40 hex characters each). Duplicates are removed. POST may also send a JSON array of strings.",
        },
      },
      required: ["addresses"],
    },
    outputExample: {
      count: 2,
      succeeded: 2,
      failed: 0,
      pricing: { price: "$0.05", perToken: "$0.025" },
      results: [
        {
          address: "0x4200000000000000000000000000000000000006",
          ok: true,
          result: { token: { symbol: "WETH" }, control: { ownerKind: null }, capabilities: { canMint: false }, flags: [] },
        },
        { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", ok: false, error: "Upstream RPC failed for this token; it was not checked." },
      ],
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        addresses: {
          type: "string",
          description: "2 to 10 ERC-20 token contracts on Base, comma-separated.",
        },
      },
      required: ["addresses"],
    },
    outputs: {
      type: "object",
      properties: {
        chain: { type: "string" },
        checkedAt: { type: "string" },
        count: { type: "number" },
        succeeded: { type: "number" },
        failed: { type: "number" },
        pricing: { type: "object", description: "Price of the call and price per token." },
        results: {
          type: "array",
          description: "One entry per token: ok true with the Base Token Check result, or ok false with the reason.",
          items: { type: "object" },
        },
        disclaimer: { type: "string" },
      },
    },
  },

  async run(input) {
    const { addresses, bad } = parseAddresses(input.addresses);
    if (bad.length) {
      return {
        status: 400,
        body: { error: `Not a 0x-prefixed 40-hex address: ${bad.slice(0, 3).join(", ")}. You were not charged.` },
      };
    }
    if (addresses.length < BATCH_MIN) {
      return {
        status: 400,
        body: {
          error: `addresses needs ${BATCH_MIN} to ${BATCH_MAX} different token contracts, comma-separated. For one token use /api/base-token-check ($0.01). You were not charged.`,
        },
      };
    }
    if (addresses.length > BATCH_MAX) {
      return { status: 400, body: { error: `At most ${BATCH_MAX} tokens per call (got ${addresses.length}). You were not charged.` } };
    }
    const body = await runBatch(addresses, makeBatchClient(process.env.BASE_RPC_URL), { price: price() });
    // 1件も読めなかったときは課金しない
    if (body.succeeded === 0) return { status: 502, body: { error: "Upstream RPC failed for every token. You were not charged." } };
    return { status: 200, body };
  },
};
