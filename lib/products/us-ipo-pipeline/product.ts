/**
 * 17号商品: US IPO Pipeline（米国の新規上場の一覧）
 * 企画: 2026-12-24 Tarou「はい、17号を始めて」（Surf の調査をもとにこちらから推した案）。
 *   他店は、書類の一覧だけ（0.005〜0.05ドル）、段階と値決め後の条件（0.02ドル×窓口5つ）、表紙の仮条件つき（0.16ドル）。
 *   この商品は1社1行で、届出→仮条件とその改定→効力発生→値決め（仮条件のどこで決まったか）→取り下げまでを1回で返す。
 * データ: SEC EDGAR の公開書類（無料で再利用可）。GitHub Actions（.github/workflows/us-ipo-data.yml）が1時間ごとに読み、
 *   枝 us-ipo-data の meta.json・deals.json・c/<CIK>.json に書く。この商品はそれを読むだけ（Workers の CPU 制限のため）。
 * 届出に書いてある事実だけを返す。上場日の予想・良い悪いは言わない（投資助言にしない）。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import { EXCHANGES, SHOWN, STAGES, type Brief, type Deal, type Kind, type PipelineMeta, type Stage } from "./parse";

const BASE = "https://raw.githubusercontent.com/Komainu/mint-check/us-ipo-data";
export const US_IPO_META_URL = `${BASE}/meta.json`;
const STALE_MS = 8 * 3600_000;
const NOT_CHARGED = "You were not charged.";
const DEFAULT_DAYS = 30;
const DISCLAIMER =
  "Read from S-1 and F-1 registrations and final prospectuses on SEC EDGAR, one record per registration. Companies that already filed periodic reports before the registration, resales, follow-ons and funds are left out. A field that is not stated or could not be read with certainty is null. withdrawn means the company filed a request to withdraw (Form RW). EDGAR publishes no scheduled pricing dates. Not affiliated with the SEC. Not investment advice.";
const price = () => process.env.US_IPO_PRICE || "$0.02";

type Loader = {
  meta: () => Promise<PipelineMeta>;
  list: () => Promise<Brief[]>;
  company: (cik: string) => Promise<Deal[] | null>;
};
const memo = new Map<string, { at: number; data: unknown }>();
async function getJson<T>(path: string, ttl: number): Promise<T | null> {
  const hit = memo.get(path);
  if (hit && Date.now() - hit.at < ttl) return hit.data as T;
  const res = await fetch(`${BASE}/${path}`, { signal: AbortSignal.timeout(8_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as T;
  memo.set(path, { at: Date.now(), data });
  if (memo.size > 60) memo.delete(memo.keys().next().value!);
  return data;
}
const defaultLoader: Loader = {
  async meta() {
    const m = await getJson<PipelineMeta>("meta.json", 2 * 60_000);
    if (!m) throw new Error("no meta");
    return m;
  },
  async list() {
    const d = await getJson<{ deals: Brief[] }>("deals.json", 2 * 60_000);
    if (!d) throw new Error("no deals");
    return d.deals;
  },
  async company(cik) {
    return (await getJson<{ deals: Deal[] }>(`c/${cik}.json`, 2 * 60_000))?.deals ?? null;
  },
};
let loader: Loader = defaultLoader;
export function setUsIpoLoader(l: Loader | null) {
  loader = l ?? defaultLoader;
  memo.clear();
}

const bad = (error: string): ProductResult => ({ status: 400, body: { error: `${error} ${NOT_CHARGED}` } });
const norm = (t: string) => t.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, "");
const list = (s: string) => s.split(",").map(x => x.trim()).filter(Boolean);

/** since: ISO 8601（時刻つきは Z か +09:00 などが必要）か YYYY-MM-DD（UTC の0時） */
export function parseSince(s: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/.test(s)) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

async function fresh(now: number): Promise<{ ok: true; meta: PipelineMeta } | { ok: false; result: ProductResult }> {
  let meta: PipelineMeta;
  try {
    meta = await loader.meta();
  } catch {
    return { ok: false, result: { status: 502, body: { error: `IPO data could not be read. ${NOT_CHARGED}` } } };
  }
  if (!meta.generatedAt || now - Date.parse(meta.generatedAt) > STALE_MS) {
    return { ok: false, result: { status: 503, body: { error: `IPO data is out of date (last update ${meta.generatedAt || "unknown"}). ${NOT_CHARGED}` } } };
  }
  return { ok: true, meta };
}

const tail = (meta: PipelineMeta) => ({
  updatedAt: meta.generatedAt,
  coverage: { windowDays: meta.windowDays, companiesStillToRead: meta.pending },
  source: meta.source,
  disclaimer: DISCLAIMER,
});

export async function runUsIpo(input: Record<string, string | null>, now = Date.now()): Promise<ProductResult> {
  const g = (k: string) => (input[k] ?? "").trim();
  const cikIn = g("cik"), symbol = g("symbol").toUpperCase(), q = g("q");
  if (cikIn && !/^\d{1,10}$/.test(cikIn)) return bad("cik must be a number of up to 10 digits (e.g. 2110105).");
  if (symbol && !/^[A-Z]{1,5}([./-][A-Z]{1,2})?$/.test(symbol)) return bad("symbol must be a US ticker (e.g. QNT).");
  if (q && norm(q).length < 2) return bad("q must be at least 2 letters or digits.");
  const stages = list(g("stage").toLowerCase());
  const badStage = stages.find(s => !(STAGES as string[]).includes(s));
  if (badStage) return bad(`Unknown stage "${badStage}". Use one or more of: ${STAGES.join(", ")}.`);
  const kindsIn = list(g("kind").toLowerCase());
  const badKind = kindsIn.find(k => k !== "all" && !(SHOWN as string[]).includes(k));
  if (badKind) return bad(`Unknown kind "${badKind}". Use one or more of: ${SHOWN.join(", ")}, all.`);
  const exIn = g("exchange");
  const exchange = exIn ? EXCHANGES.find(e => norm(e) === norm(exIn)) : undefined;
  if (exIn && !exchange) return bad(`Unknown exchange "${exIn}". Use one of: ${EXCHANGES.join(", ")}.`);
  const since = g("since") ? parseSince(g("since")) : null;
  if (g("since") && !since) return bad("since must be YYYY-MM-DD or ISO 8601 with a time zone (e.g. 2026-12-24T06:00:00Z).");
  if (g("days") && !/^\d{1,3}$/.test(g("days"))) return bad("days must be 1-180.");
  if (g("limit") && !/^\d{1,3}$/.test(g("limit"))) return bad("limit must be 1-200.");
  const limit = g("limit") ? Math.min(200, Math.max(1, +g("limit"))) : 50;

  const f = await fresh(now);
  if (!f.ok) return f.result;
  const { meta } = f;
  const unread: ProductResult = { status: 502, body: { error: `IPO data could not be read. ${NOT_CHARGED}` } };

  try {
    const all = await loader.list();
    if (cikIn || symbol || q) {
      // 1社: 書類から読んだ全部
      const hits = all.filter(d =>
        cikIn ? d.cik === cikIn.padStart(10, "0") : symbol ? d.symbol === symbol.replace(/[/-]/, ".") : norm(d.company).includes(norm(q)),
      );
      const ciks = [...new Set(hits.map(d => d.cik))];
      if (!ciks.length) return { status: 404, body: { error: `No IPO registration for ${cikIn || symbol || q} with activity in the last ${meta.windowDays} days. ${NOT_CHARGED}` } };
      if (ciks.length > 5) {
        return bad(`q "${q}" matches ${ciks.length} companies; narrow it or use cik. First matches: ${ciks.slice(0, 10).map(c => { const d = hits.find(h => h.cik === c)!; return `${d.company} (${+d.cik})`; }).join(", ")}.`);
      }
      const deals: Deal[] = [];
      for (const c of ciks) deals.push(...((await loader.company(c)) ?? []));
      if (!deals.length) return unread;
      return { status: 200, body: { count: deals.length, deals, ...tail(meta) } };
    }

    const kinds = new Set<Kind>(kindsIn.includes("all") ? SHOWN : kindsIn.length ? (kindsIn as Kind[]) : ["ipo", "direct_listing"]);
    const days = g("days") ? Math.min(meta.windowDays, Math.max(1, +g("days"))) : since ? meta.windowDays : DEFAULT_DAYS;
    const from = new Date(now - days * 86_400_000).toISOString();
    const pool = all.filter(d => kinds.has(d.kind) && (!exchange || d.exchange === exchange) && (!stages.length || stages.includes(d.stage)));
    const hits = pool.filter(d => (since ? d.changedAt > since : d.lastFilingAt >= from));
    if (!hits.length) {
      return { status: 404, body: { error: `No ${[...kinds].join("/")} registration${stages.length ? ` at stage ${stages.join("/")}` : ""}${exchange ? ` on ${exchange}` : ""} ${since ? `changed after ${since}` : `with a filing in the last ${days} days`}. ${NOT_CHARGED}` } };
    }
    // since のときは古い順（limit で切れても、cursor から続きが取れる）。それ以外は最後の書類が新しい順
    hits.sort(since ? (a, b) => a.changedAt.localeCompare(b.changedAt) || a.id.localeCompare(b.id) : (a, b) => b.lastFilingAt.localeCompare(a.lastFilingAt) || a.id.localeCompare(b.id));
    let page = hits.slice(0, limit);
    // 同じ時刻に変わったものを途中で切ると、次の since で残りが落ちる。同じ時刻の分は全部入れる
    if (since && hits.length > page.length) {
      const edge = page.at(-1)!.changedAt;
      page = hits.filter((d, i) => i < limit || d.changedAt === edge);
    }
    const stagesCount = Object.fromEntries(STAGES.map(s => [s, hits.filter(d => d.stage === s).length]));
    return {
      status: 200,
      body: {
        count: page.length,
        total: hits.length,
        truncated: page.length < hits.length,
        window: since ? { changedAfter: since } : { lastFilingFrom: from.slice(0, 10), days },
        stages: stagesCount,
        deals: page,
        cursor: since ? page.at(-1)!.changedAt : all.reduce((m, d) => (d.changedAt > m ? d.changedAt : m), ""),
        hint: "Call again with cik= or symbol= for the full record (price range history, lock-up, underwriters, every filing). Poll with since=<cursor>: only deals that changed after it, oldest first; nothing new returns 404 and is not charged.",
        ...tail(meta),
      },
    };
  } catch {
    return unread;
  }
}

/** 無料の見本: 段階ごとの件数と、最近値決めした3社の名前・値段だけ */
export async function runUsIpoSample(paidUrl: string, now = Date.now()): Promise<ProductResult> {
  const f = await fresh(now);
  const strip = (r: ProductResult) => ({ status: r.status, body: { error: String((r.body as { error: string }).error).replace(` ${NOT_CHARGED}`, "") } });
  if (!f.ok) return strip(f.result);
  let all: Brief[];
  try {
    all = await loader.list();
  } catch {
    return { status: 502, body: { error: "IPO data could not be read." } };
  }
  const count = (kind: Kind) => Object.fromEntries(STAGES.map((s: Stage) => [s, all.filter(d => d.kind === kind && d.stage === s).length]));
  const priced = all
    .filter(d => d.kind === "ipo" && d.stage === "priced" && d.price.final !== null)
    .sort((a, b) => b.stageDate.localeCompare(a.stageDate))
    .slice(0, 3);
  return {
    status: 200,
    body: {
      sample: true,
      windowDays: f.meta.windowDays,
      ipo: count("ipo"),
      spac: count("spac"),
      latestPriced: priced.map(d => ({ company: d.company, symbol: d.symbol, exchange: d.exchange, pricedAt: d.stageDate, finalPrice: d.price.final })),
      fullData: {
        url: paidUrl,
        price: price(),
        what: "One record per US IPO registration: stage (filed, price_range, effective, priced, withdrawn), expected price range and its revisions, final price and where it landed in the range, shares, over-allotment, deal size, exchange, ticker, lock-up days, underwriters and every filing with its link. Filter by stage, kind, exchange, days; since returns only changes and nothing new is 404, not charged.",
      },
      updatedAt: f.meta.generatedAt,
      source: f.meta.source,
    },
  };
}

export const usIpoPipeline: Product = {
  slug: "us-ipo-pipeline",
  serviceName: "US IPO Pipeline",
  description:
    "US IPOs from SEC EDGAR (S-1, F-1, 424B4, RW), one record per deal: stage (filed, price_range, effective, priced, withdrawn), expected price range and revisions, final price and where it landed in the range, shares, deal size, exchange, ticker, lock-up, underwriters. Resales, follow-ons and funds left out; SPACs via ?kind=spac. ?since= returns only changes (nothing new: 404, not charged); ?stage=, ?symbol=, ?cik=, ?q=. Facts as filed, not investment advice.",
  tags: ["ipo", "s-1", "sec-edgar", "new-listings", "us-stocks"],
  price,

  bazaar: {
    inputExample: { stage: "price_range,priced", days: "30" },
    inputSchema: {
      properties: {
        stage: { type: "string", description: `Optional. Comma-separated stages: ${STAGES.join(", ")}. price_range = the latest amendment states an expected price or range. Direct listings set no offering price, so their last stage is effective.` },
        kind: { type: "string", description: `Optional. Comma-separated: ${SHOWN.join(", ")}, all. Default ipo and direct_listing. unlisted = first public offering with no US exchange named.` },
        exchange: { type: "string", description: `Optional. ${EXCHANGES.join(", ")}.` },
        days: { type: "string", description: "Optional. Deals with a filing in the last 1-180 days (default 30)." },
        since: { type: "string", description: "Optional. Only deals whose stage, price or filings changed after this time: YYYY-MM-DD or ISO 8601 (e.g. 2026-12-24T06:00:00Z). Use the previous answer's cursor to poll." },
        symbol: { type: "string", description: "Optional. Proposed or final ticker, e.g. QNT. Returns the full record." },
        cik: { type: "string", description: "Optional. SEC CIK number, e.g. 2110105. Returns the full record." },
        q: { type: "string", description: "Optional. Company name search (up to 5 matches). Returns full records." },
        limit: { type: "string", description: "Optional. Most deals to return, 1-200 (default 50)." },
      },
    },
    outputExample: {
      count: 1,
      total: 1,
      truncated: false,
      stages: { filed: 0, price_range: 0, effective: 0, priced: 1, withdrawn: 0 },
      deals: [
        {
          id: "333-000000",
          cik: "0000000000",
          company: "Example Robotics Inc.",
          symbol: "EXMP",
          exchange: "Nasdaq",
          kind: "ipo",
          stage: "priced",
          stageDate: "2026-12-17",
          form: "S-1",
          filedAt: "2026-11-20",
          industry: "Services-Prepackaged Software",
          basedIn: "CA",
          price: { status: "final", low: 14, high: 16, expected: null, final: 17, vsRange: "above" },
          shares: 10000000,
          overallotment: 1500000,
          security: "common_shares",
          dealSizeUsd: 170000000,
          dealSizeBasis: "final_price",
          leadUnderwriter: "Example Securities",
          lastFilingAt: "2026-12-18T21:05:00.000Z",
          changedAt: "2026-12-18T21:41:00.000Z",
          url: "https://www.sec.gov/Archives/edgar/data/0/000000000000000000/0000000000-00-000000-index.htm",
        },
      ],
      cursor: "2026-12-18T21:41:00.000Z",
      updatedAt: "2026-12-18T21:41:00.000Z",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        stage: { type: "string", description: "Optional comma-separated stages: filed, price_range, effective, priced, withdrawn." },
        kind: { type: "string", description: "Optional comma-separated kinds: ipo, spac, direct_listing, unlisted, all (default ipo and direct_listing)." },
        exchange: { type: "string", description: "Optional exchange, e.g. Nasdaq, NYSE, NYSE American." },
        days: { type: "string", description: "Optional days to look back (1-180, default 30)." },
        since: { type: "string", description: "Optional. Only deals that changed after this time (ISO 8601)." },
        symbol: { type: "string", description: "Optional ticker; returns the full record." },
        cik: { type: "string", description: "Optional SEC CIK; returns the full record." },
        q: { type: "string", description: "Optional company name search; returns full records." },
        limit: { type: "string", description: "Optional most deals to return (1-200)." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        deals: { type: "array", items: { type: "object" }, description: "One record per registration: stage and date, price range, final price and its place in the range, shares, over-allotment, deal size, exchange, ticker, underwriter and link. With symbol, cik or q also range history, lock-up days, all underwriters and every filing." },
        stages: { type: "object", description: "Number of matching deals per stage." },
        cursor: { type: "string", description: "Pass as since to get only later changes." },
        updatedAt: { type: "string" },
        source: { type: "string" },
      },
    },
  },

  async run(input) {
    return runUsIpo(input);
  },
};
