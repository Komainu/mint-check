/**
 * CDP の Bazaar（x402 の公開カタログ）に、点検した窓口が載っているかを調べる（2026-11-25 追加、v0.17）。
 * 売り手の困りごとの過半は「支払いは成功するのにカタログに出ない・消えた・古いまま」（GitHub の issue 調べ）。
 * 公開の検索 API（認証なし）を使う。payTo での絞り込みは効かないので、URL とホスト名で検索して完全一致を探す。
 */

export type CatalogAccept = { network?: string; amount?: string; maxAmountRequired?: string; payTo?: string; asset?: string };
export type CatalogItem = {
  resource: string;
  accepts?: CatalogAccept[];
  lastUpdated?: string;
  quality?: { l30DaysTotalCalls?: number; l30DaysUniquePayers?: number; lastCalledAt?: string };
};
/** 検索語を受け取って、見つかった掲載の一覧を返す（失敗したら例外） */
export type CatalogLookup = (query: string) => Promise<CatalogItem[]>;

export const CDP_DISCOVERY_SEARCH = "https://api.cdp.coinbase.com/platform/v2/x402/discovery/search";

export function cdpCatalogLookup(fetcher: typeof fetch = fetch, timeoutMs = 5000): CatalogLookup {
  return async query => {
    const u = `${CDP_DISCOVERY_SEARCH}?${new URLSearchParams({ query, limit: "20" })}`;
    const res = await fetcher(u, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`catalog search ${res.status}`);
    const j = (await res.json()) as { resources?: unknown };
    return Array.isArray(j.resources) ? (j.resources.filter(r => r && typeof (r as CatalogItem).resource === "string") as CatalogItem[]) : [];
  };
}

/** 比べるための形（ホストは小文字、末尾の / とクエリは無視） */
export function normalizeResource(u: string): string | null {
  try {
    const x = new URL(u);
    const path = x.pathname.length > 1 ? x.pathname.replace(/\/+$/, "") : x.pathname;
    return `${x.protocol}//${x.host.toLowerCase()}${path}`;
  } catch {
    return null;
  }
}

/** まず URL で、見つからなければホスト名で検索し、完全一致の掲載を返す */
export async function findListing(lookup: CatalogLookup, url: string): Promise<{ item: CatalogItem | null; sameHost: number }> {
  const target = normalizeResource(url);
  if (!target) return { item: null, sameHost: 0 };
  const host = new URL(url).host.toLowerCase();
  let sameHost = 0;
  for (const q of [target, host]) {
    const items = await lookup(q);
    const onHost = items.filter(i => normalizeResource(i.resource)?.startsWith(`https://${host}/`) || normalizeResource(i.resource) === `https://${host}/`);
    sameHost = Math.max(sameHost, new Set(onHost.map(i => normalizeResource(i.resource))).size);
    const hit = items.find(i => normalizeResource(i.resource) === target);
    if (hit) return { item: hit, sameHost };
  }
  return { item: null, sameHost };
}
