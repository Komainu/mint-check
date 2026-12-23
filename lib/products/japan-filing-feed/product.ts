/**
 * 15号商品: Japan Filing Feed（日本の上場会社の新着開示の一覧）
 * 企画: 2026-12-23 Tarou「新着開示フィード」（15号の案出しで推した案）。
 *   Bazaar で日本の店のうち客が最も多いのは、有価証券報告書だけの提出カレンダー（他店、30日で7人）。米国の新着開示の店も7人。
 *   この商品は EDINET の全種類（有報・半期・臨時報告書・大量保有・公開買付け・自社株買い・届出書など）を1つの流れで返し、
 *   since で「前回より後」だけを取れる（何もなければ 404 で課金しない）ので、毎日・毎時の見回りに使える。
 * データ: EDINET（金融庁、PDL1.0）の書類一覧。GitHub Actions（.github/workflows/filing-data.yml）が1時間ごとに読み、
 *   枝 filing-data の meta.json・days/<日付>.json・c/<EDINETコード>.json・companies.json に書く。この商品はそれを読むだけ（Workers の CPU 制限のため）。
 * 書類の名前・種類・提出者などの事実だけを返す。良い悪いは言わない（投資助言にしない）。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import { DOC_TYPES, expand, TYPE_NAMES, type CompanyRow, type FilingMeta, type StoredFiling } from "./feed";

const BASE = "https://raw.githubusercontent.com/Komainu/mint-check/filing-data";
export const FILING_META_URL = `${BASE}/meta.json`;
const STALE_MS = 6 * 3600_000;
const NOT_CHARGED = "You were not charged.";
const MAX_MARKET_DAYS = 7;
const MAX_COMPANY_DAYS = 31;
const DISCLAIMER =
  "List of documents filed on EDINET by or about Japanese listed companies (title, type, filer, subject company, period, time). Fund filings are excluded. Facts as listed by EDINET; nothing here rates a filing. Not investment advice.";
const price = () => process.env.FILING_FEED_PRICE || "$0.005";

type Loader = {
  meta: () => Promise<FilingMeta>;
  companies: () => Promise<Record<string, CompanyRow>>;
  day: (date: string) => Promise<StoredFiling[] | null>;
  company: (edinetCode: string) => Promise<StoredFiling[] | null>;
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
    const m = await getJson<FilingMeta>("meta.json", 2 * 60_000);
    if (!m) throw new Error("no meta");
    return m;
  },
  async companies() {
    return (await getJson<Record<string, CompanyRow>>("companies.json", 30 * 60_000)) ?? {};
  },
  async day(date) {
    return (await getJson<{ filings: StoredFiling[] }>(`days/${date}.json`, 2 * 60_000))?.filings ?? null;
  },
  async company(e) {
    return (await getJson<{ filings: StoredFiling[] }>(`c/${e}.json`, 2 * 60_000))?.filings ?? null;
  },
};
let loader: Loader = defaultLoader;
export function setFilingLoader(l: Loader | null) {
  loader = l ?? defaultLoader;
  memo.clear();
}

const norm = (t: string) => t.normalize("NFKC").toLowerCase().replace(/株式会社|\(株\)|\s|,|\.|co(rporation)?|ltd|inc/g, "");
const jstDay = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
const CODE = /^([0-9][0-9A-Z]{3}0?|E\d{5})$/;

/** since を EDINET の提出日時の形（日本時間 "YYYY-MM-DD HH:MM"）に直す。ISO（Z・+09:00 など）か "YYYY-MM-DD[ HH:MM]"（日本時間） */
export function parseSince(s: string): string | null {
  const t = s.trim();
  if (/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(t)) return t.length === 10 ? `${t} 00:00` : t;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(t)) {
    const ms = Date.parse(t);
    if (!Number.isFinite(ms)) return null;
    return new Date(ms + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
  }
  return null;
}

type Expanded = ReturnType<typeof expand>;

async function fresh(now: number): Promise<{ ok: true; meta: FilingMeta } | { ok: false; result: ProductResult }> {
  let meta: FilingMeta;
  try {
    meta = await loader.meta();
  } catch {
    return { ok: false, result: { status: 502, body: { error: `Filing data could not be read. ${NOT_CHARGED}` } } };
  }
  if (!meta.generatedAt || now - Date.parse(meta.generatedAt) > STALE_MS) {
    return { ok: false, result: { status: 503, body: { error: `Filing data is out of date (last update ${meta.generatedAt || "unknown"}). ${NOT_CHARGED}` } } };
  }
  return { ok: true, meta };
}

export async function runFilingFeed(input: Record<string, string | null>, now = Date.now()): Promise<ProductResult> {
  const codesIn = (input.code ?? "").trim().toUpperCase();
  const q = (input.q ?? "").trim();
  const typesIn = (input.type ?? "").trim();
  const sinceIn = (input.since ?? "").trim();
  const daysIn = (input.days ?? "").trim();
  const limitIn = (input.limit ?? "").trim();
  const codes = codesIn ? codesIn.split(",").map(c => c.trim()).filter(Boolean) : [];
  if (codes.length > 10) return { status: 400, body: { error: `code takes at most 10 codes. ${NOT_CHARGED}` } };
  if (codes.some(c => !CODE.test(c))) return { status: 400, body: { error: `code must be 4-character securities codes (e.g. 7203) or EDINET codes (E12345), comma-separated. ${NOT_CHARGED}` } };
  if (q && q.length < 2) return { status: 400, body: { error: `q must be at least 2 characters. ${NOT_CHARGED}` } };
  const types = typesIn ? typesIn.split(",").map(t => t.trim()).filter(Boolean) : [];
  const badType = types.find(t => !TYPE_NAMES.includes(t));
  if (badType) return { status: 400, body: { error: `Unknown type "${badType}". Use one of: ${TYPE_NAMES.join(", ")}. ${NOT_CHARGED}` } };
  const since = sinceIn ? parseSince(sinceIn) : null;
  if (sinceIn && !since) return { status: 400, body: { error: `since must be ISO 8601 (e.g. 2026-12-22T06:00:00Z) or "YYYY-MM-DD HH:MM" in Japan time. ${NOT_CHARGED}` } };
  const byCompany = codes.length > 0 || q.length > 0;
  const maxDays = byCompany ? MAX_COMPANY_DAYS : MAX_MARKET_DAYS;
  if (daysIn && !/^\d{1,2}$/.test(daysIn)) return { status: 400, body: { error: `days must be 1-${maxDays}. ${NOT_CHARGED}` } };
  if (limitIn && !/^\d{1,3}$/.test(limitIn)) return { status: 400, body: { error: `limit must be 1-500. ${NOT_CHARGED}` } };
  const limit = limitIn ? Math.min(500, Math.max(1, +limitIn)) : 100;

  const f = await fresh(now);
  if (!f.ok) return f.result;
  const { meta } = f;
  let companies: Record<string, CompanyRow>;
  try {
    companies = await loader.companies();
  } catch {
    return { status: 502, body: { error: `Filing data could not be read. ${NOT_CHARGED}` } };
  }

  // 何日さかのぼるか: 指定 > since の日まで > 既定（会社なら31日、全体なら今日と昨日）
  const today = jstDay(now);
  const sinceDays = since ? Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${since.slice(0, 10)}T00:00:00Z`)) / 86_400_000) + 1 : 0;
  const days = Math.min(maxDays, Math.max(1, daysIn ? +daysIn : since ? sinceDays : byCompany ? MAX_COMPANY_DAYS : 2));
  const from = jstDay(now - (days - 1) * 86_400_000);
  const lower = since && since > `${from} 00:00` ? since : `${from} 00:00`;

  let stored: StoredFiling[] = [];
  let matched: { edinetCode: string; secCode: string | null; name: string }[] | undefined;
  try {
    if (byCompany) {
      const want = new Set<string>();
      const bySec = new Map<string, string>();
      for (const [e, c] of Object.entries(companies)) if (c[0]) bySec.set(c[0], e);
      const missing: string[] = [];
      for (const c of codes) {
        const e = c.startsWith("E") ? c.slice(0, 6) : bySec.get(c.slice(0, 4));
        if (e) want.add(e);
        else missing.push(c);
      }
      if (q) {
        const nq = norm(q);
        const hits = Object.entries(companies).filter(([, c]) => norm(c[1]).includes(nq) || norm(c[2] ?? "").includes(nq));
        if (hits.length > 10) {
          return {
            status: 400,
            body: { error: `q "${q}" matches ${hits.length} companies; narrow it or use code. First matches: ${hits.slice(0, 10).map(([e, c]) => `${c[1]} (${c[0] ?? e})`).join(", ")}. ${NOT_CHARGED}` },
          };
        }
        for (const [e] of hits) want.add(e);
      }
      if (!want.size) return { status: 404, body: { error: `No listed company matches ${[...codes, q].filter(Boolean).join(", ")}. ${NOT_CHARGED}` } };
      matched = [...want].map(e => ({ edinetCode: e, secCode: companies[e]?.[0] ?? null, name: companies[e]?.[1] ?? "" }));
      const seen = new Set<string>();
      for (const e of want) for (const x of (await loader.company(e)) ?? []) {
          if (seen.has(x.id)) continue;
          seen.add(x.id);
          stored.push(x);
        }
      if (missing.length) matched.push(...missing.map(m => ({ edinetCode: "", secCode: m, name: "(not found)" })));
    } else {
      for (let i = 0; i < days; i++) {
        const d = jstDay(now - i * 86_400_000);
        if (!meta.days[d]) continue;
        stored.push(...((await loader.day(d)) ?? []));
      }
    }
  } catch {
    return { status: 502, body: { error: `Filing data could not be read. ${NOT_CHARGED}` } };
  }

  stored = stored.filter(x => x.at >= lower).filter(x => !types.length || types.includes(DOC_TYPES[x.dt]?.[0] ?? "other"));
  stored.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  if (!stored.length) {
    const what = byCompany ? `for ${matched!.map(m => m.name || m.secCode).join(", ")}` : "";
    return { status: 404, body: { error: `No filings ${what} ${since ? `at or after ${since} (Japan time)` : `in the last ${days} day(s)`}${types.length ? ` of type ${types.join(",")}` : ""}. ${NOT_CHARGED}`.replace(/\s+/g, " ") } };
  }
  const counts: Record<string, number> = {};
  for (const x of stored) {
    const t = DOC_TYPES[x.dt]?.[0] ?? "other";
    counts[t] = (counts[t] ?? 0) + 1;
  }
  const out: Expanded[] = stored.slice(0, limit).map(x => expand(x, companies));
  return {
    status: 200,
    body: {
      count: out.length,
      total: stored.length,
      truncated: stored.length > limit,
      window: { from: lower, timezone: "Asia/Tokyo" },
      ...(matched ? { companies: matched } : {}),
      counts,
      filings: out,
      cursor: stored[0].at,
      hint: "Poll with since=<cursor> (inclusive, Japan time); dedupe by docId. No new filings returns 404 and is not charged.",
      updatedAt: meta.generatedAt,
      latestOnEdinet: meta.latestFiledAt,
      source: meta.source,
      disclaimer: DISCLAIMER,
    },
  };
}

/** 無料の見本: 日ごとの件数、今日と昨日の種類ごとの件数、新しい5件（題名と会社だけ） */
export async function runFilingSample(paidUrl: string, now = Date.now()): Promise<ProductResult> {
  const r = await runFilingFeed({ limit: "5" }, now);
  const f = await fresh(now);
  if (!f.ok) return { status: f.result.status, body: { error: String((f.result.body as { error: string }).error).replace(` ${NOT_CHARGED}`, "") } };
  const b = r.status === 200 ? (r.body as { counts: Record<string, number>; filings: Expanded[] }) : { counts: {}, filings: [] };
  return {
    status: 200,
    body: {
      sample: true,
      filingsPerDay: f.meta.days,
      last2DaysByType: b.counts,
      latest: b.filings.map(x => ({ filedAt: x.filedAt, type: x.type, title: x.title, filer: x.filer.name, subject: x.subject?.name ?? null })),
      fullData: {
        url: paidUrl,
        price: price(),
        what: "Every EDINET filing by or about Japanese listed companies (annual, half-year and extraordinary reports, 5% holder reports, tender offers, buyback reports, registration statements and more), newest first, with filer, subject company, period and link. Filter by code (up to 10), q, type, since or days. since returns only new filings; nothing new is 404 and not charged.",
      },
      updatedAt: f.meta.generatedAt,
      source: f.meta.source,
    },
  };
}

export const japanFilingFeed: Product = {
  slug: "japan-filing-feed",
  serviceName: "Japan Filing Feed",
  description:
    "New EDINET filings by or about Japanese listed companies, all types in one feed: annual, half-year and extraordinary reports, 5% holder reports, tender offers, buyback reports, registration statements and more, newest first with English type, filer, subject company, period and link. ?since= returns only new ones (nothing new: 404, not charged); ?code= (up to 10), ?q=, ?type=, ?days=. Facts as listed, not investment advice. Source: EDINET (FSA), PDL1.0.",
  tags: ["japan", "edinet", "filings", "disclosure-monitoring", "equities"],
  price,

  bazaar: {
    inputExample: { type: "extraordinary_report,large_holding_report", since: "2026-12-22T06:00:00Z" },
    inputSchema: {
      properties: {
        since: { type: "string", description: "Optional. Only filings at or after this time: ISO 8601 (e.g. 2026-12-22T06:00:00Z) or \"YYYY-MM-DD HH:MM\" in Japan time. Use the previous answer's cursor to poll." },
        type: { type: "string", description: `Optional. Comma-separated filing types: ${TYPE_NAMES.join(", ")}.` },
        code: {
          type: "string",
          description: "Optional. Up to 10 securities codes (e.g. 7203) or EDINET codes (E12345), comma-separated. Window becomes 31 days.",
          pattern: "^([0-9][0-9A-Za-z]{3}0?|[Ee][0-9]{5})(,([0-9][0-9A-Za-z]{3}0?|[Ee][0-9]{5})){0,9}$",
        },
        q: { type: "string", description: "Optional. Company name search (Japanese or English), up to 10 matches." },
        days: { type: "string", description: "Optional. Days to look back in Japan time, counting today: 1-7 for the whole market (default 2), 1-31 with code or q (default 31)." },
        limit: { type: "string", description: "Optional. Most filings to return, 1-500 (default 100)." },
      },
    },
    outputExample: {
      count: 1,
      total: 1,
      truncated: false,
      window: { from: "2026-12-22 15:00", timezone: "Asia/Tokyo" },
      counts: { large_holding_report: 1 },
      filings: [
        {
          docId: "S100ZQ00",
          filedAt: "2026-12-22 15:30",
          type: "large_holding_report",
          typeJa: "大量保有報告書・変更報告書",
          docTypeCode: "350",
          title: "変更報告書",
          amendment: false,
          parentDocId: null,
          withdrawn: false,
          filer: { edinetCode: "E00000", secCode: null, name: "Example Asset Management", nameEn: null },
          subject: { edinetCode: "E00001", secCode: "0000", name: "Example Co., Ltd.", nameEn: "EXAMPLE CO.,LTD." },
          period: null,
          xbrl: true,
          english: false,
          url: "https://disclosure2.edinet-fsa.go.jp/WZEK0040.aspx?S100ZQ00,,",
        },
      ],
      cursor: "2026-12-22 15:30",
      updatedAt: "2026-12-22T07:00:00.000Z",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        since: { type: "string", description: "Optional. Only filings at or after this time (ISO 8601, or YYYY-MM-DD HH:MM Japan time)." },
        type: { type: "string", description: "Optional comma-separated filing types, e.g. annual_report, extraordinary_report, large_holding_report, tender_offer." },
        code: { type: "string", description: "Optional securities or EDINET codes, up to 10, comma-separated." },
        q: { type: "string", description: "Optional company name search." },
        days: { type: "string", description: "Optional days to look back (1-7 market-wide, 1-31 with code or q)." },
        limit: { type: "string", description: "Optional most filings to return (1-500)." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        filings: { type: "array", items: { type: "object" }, description: "Filings newest first: docId, filedAt (Japan time), type, title, filer, subject company, period, amendment flag, parent document and EDINET link." },
        counts: { type: "object", description: "Number of filings per type in the window." },
        cursor: { type: "string", description: "Newest filedAt; pass as since to get only newer filings." },
        updatedAt: { type: "string" },
        source: { type: "string" },
      },
    },
  },

  async run(input) {
    return runFilingFeed(input);
  },
};
