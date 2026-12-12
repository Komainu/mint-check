/**
 * Hyperliquid の公開 info API を読むだけの部品（注文・署名・送金の機能はない）。
 * hl-event-watch（運営者の VPS の監視、2026-12-12）の src/hl.mjs を TypeScript に移したもの。
 * 参照: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals
 */

export const HL_INFO_URL = "https://api.hyperliquid.xyz/info";

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type HlMarket = {
  /** "" は Hyperliquid 本体、それ以外は HIP-3 の取引所名 */
  dex: string;
  /** 銘柄名。HIP-3 は "dex:COIN" */
  coin: string;
  isDelisted: boolean;
  maxLeverage: number | null;
  /** 1時間あたりのファンディング率（小数。0.0001 = 0.01%） */
  funding: number | null;
  premium: number | null;
  markPx: number | null;
  oraclePx: number | null;
  oiUsd: number | null;
  dayNtlVlm: number | null;
};

export type HlOptions = { fetchImpl?: FetchLike; apiUrl?: string; timeoutMs?: number };

async function postInfo(body: Record<string, unknown>, opts: HlOptions): Promise<unknown> {
  const f = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10_000);
  try {
    const res = await f(opts.apiUrl ?? HL_INFO_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`Hyperliquid HTTP ${res.status} (${String(body.type)})`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

const toNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** 取引所名の一覧（先頭 = 本体は ""） */
export async function fetchDexNames(opts: HlOptions = {}): Promise<string[]> {
  const arr = await postInfo({ type: "perpDexs" }, opts);
  if (!Array.isArray(arr)) throw new Error("perpDexs: unexpected shape");
  return arr.map(d => (d && typeof (d as { name?: unknown }).name === "string" ? (d as { name: string }).name : ""));
}

/** metaAndAssetCtxs の [meta, ctxs] を市場の配列に直す */
export function normalizeDex(dexName: string, pair: unknown): HlMarket[] {
  if (!Array.isArray(pair) || pair.length < 2) return [];
  const [meta, ctxs] = pair as [{ universe?: unknown[] } | null, unknown[] | null];
  const uni = meta && Array.isArray(meta.universe) ? meta.universe : [];
  const out: HlMarket[] = [];
  for (let i = 0; i < uni.length; i++) {
    const u = (uni[i] ?? {}) as { name?: unknown; isDelisted?: unknown; maxLeverage?: unknown };
    const c = ((Array.isArray(ctxs) ? ctxs[i] : null) ?? {}) as Record<string, unknown>;
    if (typeof u.name !== "string") continue;
    const coin = dexName && !u.name.includes(":") ? `${dexName}:${u.name}` : u.name;
    const markPx = toNum(c.markPx);
    const oi = toNum(c.openInterest);
    out.push({
      dex: u.name.includes(":") ? u.name.split(":")[0] : dexName,
      coin,
      isDelisted: !!u.isDelisted,
      maxLeverage: toNum(u.maxLeverage),
      funding: toNum(c.funding),
      premium: toNum(c.premium),
      markPx,
      oraclePx: toNum(c.oraclePx),
      oiUsd: oi !== null && markPx !== null ? oi * markPx : null,
      dayNtlVlm: toNum(c.dayNtlVlm),
    });
  }
  return out;
}

/** 本体と全 HIP-3 取引所の市場を取る（取引所ごとに metaAndAssetCtxs を1回ずつ、同時に） */
export async function fetchAllMarkets(opts: HlOptions = {}): Promise<{ dexNames: string[]; markets: HlMarket[] }> {
  const dexNames = await fetchDexNames(opts);
  const pairs = await Promise.all(
    dexNames.map(name => postInfo(name ? { type: "metaAndAssetCtxs", dex: name } : { type: "metaAndAssetCtxs" }, opts)),
  );
  const markets = pairs.flatMap((pair, i) => normalizeDex(dexNames[i], pair));
  if (!markets.length) throw new Error("Hyperliquid returned no markets");
  return { dexNames, markets };
}
