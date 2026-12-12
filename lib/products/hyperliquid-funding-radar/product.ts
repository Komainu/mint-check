/**
 * 4号商品: Hyperliquid Funding Radar（Hyperliquid 本体と HIP-3 の全市場の、極端なファンディングと新規上場）
 * 企画: アイデア会議室：x402（2026-12-13 の週）の「案C」。運営者の依頼で 2026-12-13 に先行して作成。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 *
 * データ: 呼ばれるたびに Hyperliquid の公開 API を直接読む（運営者の VPS には頼らない）。
 * 新規上場は店の定期実行（5分ごと）が KV に記録したものを使う。記録が止まっていたら 503（課金なし）。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import { fetchAllMarkets, type HlOptions } from "./hl";
import { buildRadar, buildSample, parseDex, parseLimit, stateHealth } from "./radar";
import { getRadarStore } from "./store";

const NOT_CHARGED = "You were not charged.";

export const hyperliquidFundingRadar: Product = {
  slug: "hyperliquid-funding-radar",
  serviceName: "Hyperliquid Funding Radar",
  description:
    "Which Hyperliquid perps have extreme funding right now, and what listed in the last 24h? Scans the main venue and every HIP-3 venue (stocks, indices, commodities): liquid markets ranked by absolute funding with 8h and annualized rate, who pays, basis, open interest and volume; plus each new listing with hourly funding, price and open interest since first seen. Filter by venue. Free sample (top 3) at /sample. Facts only, not investment advice.",
  tags: ["hyperliquid", "funding-rate", "perpetuals", "hip-3", "new-listings"],
  price: () => process.env.FUNDING_RADAR_PRICE || "$0.01",

  bazaar: {
    inputExample: { dex: "all", limit: 20 },
    inputSchema: {
      properties: {
        dex: {
          type: "string",
          description: "Venue filter: all (default), main (Hyperliquid itself) or a HIP-3 dex name such as xyz.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "How many ranked markets to return (default 20, max 100).",
        },
      },
    },
    outputExample: {
      checkedAt: "2026-12-13T00:00:00.000Z",
      universe: { markets: 580, venues: 11, liquidMarkets: 214, thinMarketsExcluded: 366 },
      extremeFunding: {
        aboveThreshold: 6,
        markets: [
          {
            coin: "xyz:NATGAS",
            dex: "xyz",
            hip3: true,
            funding8hPct: -0.1208,
            fundingAprPct: -132.3,
            payer: "shorts_pay_longs",
            basisPct: -0.412,
            openInterestUsd: 1840000,
            volume24hUsd: 5210000,
            maxLeverage: 10,
            aboveThreshold: true,
          },
        ],
      },
      newListings: {
        windowHours: 24,
        coverage: { watchingSince: "2026-12-10T00:00:00.000Z", lastScanAt: "2026-12-12T23:58:00.000Z", complete24h: true },
        markets: [
          {
            coin: "para:ANSEM",
            dex: "para",
            hip3: true,
            firstSeenAt: "2026-12-12T09:05:00.000Z",
            ageHours: 14.9,
            now: { funding8hPct: -0.0821, markPx: 0.0412, openInterestUsd: 320000 },
            hourly: [{ at: "2026-12-12T09:05:00.000Z", funding8hPct: 0.03, markPx: 0.05, openInterestUsd: 40000 }],
          },
        ],
      },
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        dex: { type: "string", description: "Venue filter: all (default), main, or a HIP-3 dex name." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Ranked markets to return (default 20)." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        checkedAt: { type: "string" },
        filter: { type: "object" },
        universe: { type: "object", description: "Market and venue counts, and how many thin markets were excluded." },
        extremeFunding: { type: "object", description: "Liquid markets ranked by absolute funding, with 8h/APR rate, payer, basis, OI, volume." },
        newListings: { type: "object", description: "Listings first seen in the last 24h with hourly snapshots, new venues, and watch coverage." },
        disclaimer: { type: "string" },
      },
    },
  },

  async run(input) {
    return runRadar(input);
  },
};

/** 有料の本体（テストで外部の読み先と時刻を差し替えられる） */
export async function runRadar(
  input: Record<string, string | null>,
  deps: HlOptions & { now?: () => number } = {},
): Promise<ProductResult> {
  const limit = parseLimit(input.limit);
  if (limit === null) return { status: 400, body: { error: `limit must be a whole number from 1 to 100. ${NOT_CHARGED}` } };

  const store = getRadarStore();
  if (!store) return { status: 503, body: { error: `The listing watch is not available on this host. ${NOT_CHARGED}` } };
  let state;
  try {
    state = await store.get();
  } catch {
    return { status: 503, body: { error: `The listing watch could not be read. ${NOT_CHARGED}` } };
  }
  const now = (deps.now ?? Date.now)();
  const health = stateHealth(state, now);
  if (!health.ok) return { status: 503, body: { error: `${health.reason} ${NOT_CHARGED}` } };

  let data;
  try {
    data = await fetchAllMarkets(deps);
  } catch {
    return { status: 502, body: { error: `Hyperliquid API could not be read. ${NOT_CHARGED}` } };
  }
  const dex = parseDex(input.dex, data.dexNames);
  if (!dex.ok) {
    const names = ["all", "main", ...data.dexNames.filter(Boolean)].join(", ");
    return { status: 400, body: { error: `Unknown dex. Use one of: ${names}. ${NOT_CHARGED}` } };
  }
  return { status: 200, body: buildRadar(data.dexNames, data.markets, state!, now, { dex: dex.dex, limit }) };
}

/** 無料の見本。記録が止まっていても、ファンディングの上位3件は返す（新規上場の件数は null） */
export async function runRadarSample(
  paidUrl: string,
  deps: HlOptions & { now?: () => number } = {},
): Promise<ProductResult> {
  const now = (deps.now ?? Date.now)();
  let state = null;
  try {
    const s = await getRadarStore()?.get();
    state = s && stateHealth(s, now).ok ? s : null;
  } catch {
    state = null;
  }
  try {
    const { dexNames, markets } = await fetchAllMarkets(deps);
    return { status: 200, body: buildSample(dexNames, markets, state, now, paidUrl) };
  } catch {
    return { status: 502, body: { error: "Hyperliquid API could not be read." } };
  }
}
