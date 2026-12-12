/**
 * Hyperliquid Funding Radar の判定と出力（純粋関数。外部に繋がない）。
 *
 * - 極端なファンディング: 本体と HIP-3 の全市場から、建玉・24時間出来高が下限以上の市場を
 *   ファンディングの絶対値の大きい順に並べる（基準は hl-event-watch と同じ: 8時間換算 ±0.05%、各5万ドル）。
 * - 新規上場: 店の定期実行（Cloudflare の cron、5分ごと）が銘柄の一覧を覚えておき、
 *   知らない銘柄が出たら「初めて見た時刻」と、その後24時間の1時間ごとの値を残す。
 *   Hyperliquid の API は上場時刻を返さないので、時刻は「店が初めて見た時刻」（最大5分遅れ）。
 */
import type { HlMarket } from "./hl";

const H = 3600_000;

/** 8時間換算でこの絶対値以上を「基準超え」とする（0.0005 = 0.05%） */
export const HIGH_FUNDING_8H = 0.0005;
/** 薄い板の雑音を除く下限（米ドル） */
export const MIN_OI_USD = 50_000;
export const MIN_VLM_USD = 50_000;
/** 新規上場を返す期間 */
export const LISTING_WINDOW_H = 24;
/** 記録を残す期間（返すのは24時間まで） */
const LISTING_KEEP_H = 48;
/** 定期実行の記録がこれより古ければ、有料窓口は課金せずに断る */
export const MAX_STATE_AGE_MS = 20 * 60_000;
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

export const DISCLAIMER =
  "Data from Hyperliquid's public API, as read at checkedAt. Funding changes every hour. Listing times are when this service first saw the market (scanned every 5 minutes), not an official listing time. Facts only. Not investment advice.";

export type Point = {
  t: number;
  funding: number | null;
  markPx: number | null;
  oraclePx: number | null;
  oiUsd: number | null;
  dayNtlVlm: number | null;
};

export type Listing = { coin: string; dex: string; firstSeen: number; maxLeverage: number | null; points: Point[] };

export type RadarState = {
  version: 1;
  /** 定期実行が初めて銘柄を登録した時刻。ここから24時間は新規上場の記録が欠けている */
  watchingSince: number;
  /** 定期実行が最後に成功した時刻 */
  updatedAt: number;
  known: Record<string, number>;
  knownDexes: string[];
  newDexes: { dex: string; firstSeen: number }[];
  listings: Record<string, Listing>;
};

const point = (m: HlMarket, t: number): Point => ({
  t,
  funding: m.funding,
  markPx: m.markPx,
  oraclePx: m.oraclePx,
  oiUsd: m.oiUsd,
  dayNtlVlm: m.dayNtlVlm,
});

/** 定期実行で呼ぶ。初回は登録だけで新規上場にしない。新しい状態を返す（引数は変えない） */
export function updateState(prev: RadarState | null, dexNames: string[], markets: HlMarket[], now: number): RadarState {
  const first = !prev;
  const s: RadarState = prev
    ? structuredClone(prev)
    : { version: 1, watchingSince: now, updatedAt: now, known: {}, knownDexes: [], newDexes: [], listings: {} };

  for (const name of dexNames) {
    if (!name || s.knownDexes.includes(name)) continue;
    s.knownDexes.push(name);
    if (!first) s.newDexes.push({ dex: name, firstSeen: now });
  }
  for (const m of markets) {
    if (s.known[m.coin] !== undefined) continue;
    s.known[m.coin] = now;
    if (first || m.isDelisted) continue;
    s.listings[m.coin] = { coin: m.coin, dex: m.dex, firstSeen: now, maxLeverage: m.maxLeverage, points: [point(m, now)] };
  }

  const byCoin = new Map(markets.map(m => [m.coin, m]));
  const hour = Math.floor(now / H);
  for (const [coin, l] of Object.entries(s.listings)) {
    if (now - l.firstSeen > LISTING_KEEP_H * H) {
      delete s.listings[coin];
      continue;
    }
    if (now - l.firstSeen > LISTING_WINDOW_H * H) continue;
    const last = l.points[l.points.length - 1];
    const m = byCoin.get(coin);
    if (m && (!last || Math.floor(last.t / H) < hour)) l.points.push(point(m, now));
  }
  s.newDexes = s.newDexes.filter(d => now - d.firstSeen <= LISTING_KEEP_H * H);
  s.updatedAt = now;
  return s;
}

/** 有料窓口が使ってよい状態か */
export function stateHealth(s: RadarState | null, now: number): { ok: true } | { ok: false; reason: string } {
  if (!s) return { ok: false, reason: "The listing watch has not started yet." };
  if (now - s.updatedAt > MAX_STATE_AGE_MS) return { ok: false, reason: "The listing watch is behind (last scan too old)." };
  return { ok: true };
}

// ---- 出力 ----

const dexLabel = (dex: string) => (dex ? dex : "main");
const round = (x: number | null, d: number) => (x === null ? null : Number(x.toFixed(d)));

export const f8h = (m: Pick<HlMarket, "funding">) => (m.funding === null ? null : m.funding * 8);
export const isLiquid = (m: HlMarket) =>
  !m.isDelisted && m.funding !== null && (m.oiUsd ?? 0) >= MIN_OI_USD && (m.dayNtlVlm ?? 0) >= MIN_VLM_USD;

export function marketView(m: HlMarket) {
  const basis = m.markPx !== null && m.oraclePx ? (m.markPx - m.oraclePx) / m.oraclePx : null;
  return {
    coin: m.coin,
    dex: dexLabel(m.dex),
    hip3: m.dex !== "",
    funding1hPct: round(m.funding === null ? null : m.funding * 100, 5),
    funding8hPct: round(m.funding === null ? null : m.funding * 800, 4),
    fundingAprPct: round(m.funding === null ? null : m.funding * 24 * 365 * 100, 1),
    payer: m.funding === null || m.funding === 0 ? "none" : m.funding > 0 ? "longs_pay_shorts" : "shorts_pay_longs",
    basisPct: round(basis === null ? null : basis * 100, 3),
    markPx: m.markPx,
    oraclePx: m.oraclePx,
    openInterestUsd: round(m.oiUsd, 0),
    volume24hUsd: round(m.dayNtlVlm, 0),
    maxLeverage: m.maxLeverage,
  };
}

/** 入力の dex を読む。null は全部、"main" は本体。知らない名前はエラー */
export function parseDex(raw: string | null, dexNames: string[]): { ok: true; dex: string | null } | { ok: false } {
  const v = (raw ?? "").trim();
  if (!v || v.toLowerCase() === "all") return { ok: true, dex: null };
  if (v.toLowerCase() === "main" || v.toLowerCase() === "hyperliquid") return { ok: true, dex: "" };
  const hit = dexNames.find(n => n && n.toLowerCase() === v.toLowerCase());
  return hit ? { ok: true, dex: hit } : { ok: false };
}

export function parseLimit(raw: string | null): number | null {
  const v = (raw ?? "").trim();
  if (!v) return DEFAULT_LIMIT;
  if (!/^\d+$/.test(v)) return null;
  const n = Number(v);
  return n >= 1 && n <= MAX_LIMIT ? n : null;
}

function rankExtremes(markets: HlMarket[], dex: string | null) {
  const live = markets.filter(m => !m.isDelisted && (dex === null || m.dex === dex));
  const liquid = live.filter(isLiquid).sort((a, b) => Math.abs(f8h(b)!) - Math.abs(f8h(a)!));
  return { live, liquid };
}

function listingView(l: Listing, current: HlMarket | undefined, now: number) {
  const first = l.points[0];
  const changePct = (a: number | null | undefined, b: number | null | undefined) =>
    a && b !== null && b !== undefined ? round(((b - a) / a) * 100, 2) : null;
  return {
    coin: l.coin,
    dex: dexLabel(l.dex),
    hip3: l.dex !== "",
    firstSeenAt: new Date(l.firstSeen).toISOString(),
    ageHours: round((now - l.firstSeen) / H, 1),
    maxLeverage: l.maxLeverage,
    now: current ? marketView(current) : null,
    sinceFirstSeen: {
      markPxChangePct: changePct(first?.markPx, current?.markPx),
      openInterestUsdAtFirstSeen: round(first?.oiUsd ?? null, 0),
    },
    hourly: l.points.map(p => ({
      at: new Date(p.t).toISOString(),
      funding8hPct: round(p.funding === null ? null : p.funding * 800, 4),
      markPx: p.markPx,
      openInterestUsd: round(p.oiUsd, 0),
      volume24hUsd: round(p.dayNtlVlm, 0),
    })),
  };
}

function coverage(s: RadarState, now: number) {
  return {
    watchingSince: new Date(s.watchingSince).toISOString(),
    lastScanAt: new Date(s.updatedAt).toISOString(),
    complete24h: now - s.watchingSince >= LISTING_WINDOW_H * H,
  };
}

/** 有料の全件 */
export function buildRadar(
  dexNames: string[],
  markets: HlMarket[],
  s: RadarState,
  now: number,
  opts: { dex: string | null; limit: number },
) {
  const { live, liquid } = rankExtremes(markets, opts.dex);
  const byDex = new Map<string, number>();
  for (const m of live) byDex.set(dexLabel(m.dex), (byDex.get(dexLabel(m.dex)) ?? 0) + 1);
  const byCoin = new Map(markets.map(m => [m.coin, m]));
  const listings = Object.values(s.listings)
    .filter(l => now - l.firstSeen <= LISTING_WINDOW_H * H && (opts.dex === null || l.dex === opts.dex))
    .sort((a, b) => b.firstSeen - a.firstSeen)
    .map(l => listingView(l, byCoin.get(l.coin), now));
  return {
    checkedAt: new Date(now).toISOString(),
    filter: { dex: opts.dex === null ? "all" : dexLabel(opts.dex), limit: opts.limit },
    universe: {
      markets: live.length,
      venues: dexNames.length,
      byDex: Object.fromEntries(byDex),
      liquidMarkets: liquid.length,
      thinMarketsExcluded: live.length - liquid.length,
    },
    extremeFunding: {
      rule: `Liquid markets only (open interest and 24h volume each >= $${MIN_OI_USD.toLocaleString("en-US")}), sorted by absolute funding. aboveThreshold = |8h funding| >= ${HIGH_FUNDING_8H * 100}%.`,
      aboveThreshold: liquid.filter(m => Math.abs(f8h(m)!) >= HIGH_FUNDING_8H).length,
      markets: liquid.slice(0, opts.limit).map(m => ({ ...marketView(m), aboveThreshold: Math.abs(f8h(m)!) >= HIGH_FUNDING_8H })),
    },
    newListings: {
      windowHours: LISTING_WINDOW_H,
      coverage: coverage(s, now),
      newVenues: s.newDexes
        .filter(d => now - d.firstSeen <= LISTING_WINDOW_H * H)
        .map(d => ({ dex: d.dex, firstSeenAt: new Date(d.firstSeen).toISOString() })),
      markets: listings,
    },
    disclaimer: DISCLAIMER,
  };
}

/** 無料の見本（上位3件と新規上場の件数だけ） */
export function buildSample(dexNames: string[], markets: HlMarket[], s: RadarState | null, now: number, paidUrl: string) {
  const { live, liquid } = rankExtremes(markets, null);
  const listings = s ? Object.values(s.listings).filter(l => now - l.firstSeen <= LISTING_WINDOW_H * H) : [];
  return {
    checkedAt: new Date(now).toISOString(),
    sample: true,
    universe: { markets: live.length, venues: dexNames.length, liquidMarkets: liquid.length },
    extremeFunding: {
      shown: Math.min(3, liquid.length),
      aboveThreshold: liquid.filter(m => Math.abs(f8h(m)!) >= HIGH_FUNDING_8H).length,
      markets: liquid.slice(0, 3).map(m => {
        const v = marketView(m);
        return { coin: v.coin, dex: v.dex, hip3: v.hip3, funding8hPct: v.funding8hPct, fundingAprPct: v.fundingAprPct, payer: v.payer };
      }),
    },
    newListings: {
      windowHours: LISTING_WINDOW_H,
      count: s ? listings.length : null,
      coverage: s ? coverage(s, now) : null,
    },
    full: {
      endpoint: paidUrl,
      price: "$0.01 USDC on Base via x402",
      includes:
        "Up to 100 ranked markets with basis, open interest, volume and leverage; every listing of the last 24h with hourly funding, price and open interest; filter by venue (dex=main or a HIP-3 dex).",
    },
    disclaimer: DISCLAIMER,
  };
}
