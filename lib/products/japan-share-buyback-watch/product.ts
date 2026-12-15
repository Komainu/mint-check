/**
 * 9号商品: Japan Share Buyback Watch（日本の自社株買いの進み具合）
 * 企画: 2026-12-15 Tarou「次の商品の作成に取り掛かって」。日本株の店の4つ目（5号 大量保有・7号 IPO・8号 TOB に続く）。
 *   Bazaar に日本の自社株買いを扱う店はなく（米国 SEC 版だけ）、日本株で客がいるのは EDINET 系のデータ。
 * データ: EDINET（金融庁、PDL1.0）の自己株券買付状況報告書（毎月）。GitHub Actions（.github/workflows/buyback-data.yml）が
 *   1時間ごとに読み、枝 buyback-data の index.json と c/<EDINETコード>.json に書く。この商品はそれを読むだけ（Workers の CPU 制限のため）。
 * 「買うべきか」などの判断はしない（投資助言にしない）。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import { companyDetail, programView, rowPrograms, type BuybackIndex, type IndexRow, type ProgramStatus } from "./data";
import type { CompanyRecord } from "./data";

const BASE = "https://raw.githubusercontent.com/Komainu/mint-check/buyback-data";
export const BUYBACK_INDEX_URL = `${BASE}/index.json`;
const STALE_MS = 12 * 3600_000;
const NOT_CHARGED = "You were not charged.";
const DISCLAIMER =
  "Facts read from the monthly share buyback status reports companies file with the FSA. Figures are as filed (trade-date or settlement-date basis per the filer). Not investment advice.";

type Loader = { index: () => Promise<BuybackIndex>; company: (edinetCode: string) => Promise<CompanyRecord | null> };

let cache: { at: number; data: BuybackIndex } | null = null;
const defaultLoader: Loader = {
  async index() {
    if (cache && Date.now() - cache.at < 5 * 60_000) return cache.data;
    const res = await fetch(BUYBACK_INDEX_URL, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as BuybackIndex;
    cache = { at: Date.now(), data };
    return data;
  },
  async company(e) {
    const res = await fetch(`${BASE}/c/${e}.json`, { signal: AbortSignal.timeout(8_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as CompanyRecord;
  },
};
let loader: Loader = defaultLoader;
export function setBuybackLoader(l: Loader | null) {
  loader = l ?? defaultLoader;
  cache = null;
}

const jstToday = (now: number) => new Date(now + 9 * 3600_000).toISOString().slice(0, 10);

const SORTS = ["last_month", "size", "ending_soon", "progress"];
const STATUSES: (ProgramStatus | "all")[] = ["active", "upcoming", "completed", "ended", "all"];

/** 一覧の1件（短い形）: 会社1社の決議1つ */
function brief(row: IndexRow, today: string) {
  return rowPrograms(row).map(p => {
    const v = programView(p, today);
    return {
      code: row.s,
      edinetCode: row.e,
      name: row.n,
      nameEn: row.ne,
      asOf: row.a,
      status: v.status,
      period: v.period,
      daysLeft: v.daysLeft,
      limit: v.limit,
      acquiredToDate: v.acquiredToDate,
      acquiredInReportMonth: v.acquiredInReportMonth,
      progressPct: v.progressPct,
    };
  });
}
type Brief = ReturnType<typeof brief>[number];

const sorters: Record<string, (a: Brief, b: Brief) => number> = {
  last_month: (a, b) => (b.acquiredInReportMonth.amountYen ?? -1) - (a.acquiredInReportMonth.amountYen ?? -1),
  size: (a, b) => (b.limit.amountYen ?? -1) - (a.limit.amountYen ?? -1),
  ending_soon: (a, b) => (a.period.to ?? "9999").localeCompare(b.period.to ?? "9999"),
  progress: (a, b) => (a.progressPct.amount ?? a.progressPct.shares ?? 101) - (b.progressPct.amount ?? b.progressPct.shares ?? 101),
};

async function freshIndex(now: number): Promise<{ ok: true; data: BuybackIndex } | { ok: false; result: ProductResult }> {
  let data: BuybackIndex;
  try {
    data = await loader.index();
  } catch {
    return { ok: false, result: { status: 502, body: { error: `Buyback data could not be read. ${NOT_CHARGED}` } } };
  }
  if (!data.generatedAt || now - Date.parse(data.generatedAt) > STALE_MS) {
    return { ok: false, result: { status: 503, body: { error: `Buyback data is out of date (last update ${data.generatedAt || "unknown"}). ${NOT_CHARGED}` } } };
  }
  return { ok: true, data };
}

export async function runBuybackWatch(input: Record<string, string | null>, now = Date.now()): Promise<ProductResult> {
  const code = (input.code ?? "").trim().toUpperCase();
  const q = (input.q ?? "").trim();
  const status = (input.status ?? "").trim() || "active";
  const sort = (input.sort ?? "").trim() || "last_month";
  if (code && !/^([0-9][0-9A-Z]{3}0?|E\d{5})$/.test(code)) {
    return { status: 400, body: { error: `code must be a 4-character securities code (e.g. 7203) or an EDINET code (E12345). ${NOT_CHARGED}` } };
  }
  if (!STATUSES.includes(status as ProgramStatus)) return { status: 400, body: { error: `status must be one of ${STATUSES.join(", ")}. ${NOT_CHARGED}` } };
  if (!SORTS.includes(sort)) return { status: 400, body: { error: `sort must be one of ${SORTS.join(", ")}. ${NOT_CHARGED}` } };
  const f = await freshIndex(now);
  if (!f.ok) return f.result;
  const today = jstToday(now);
  const meta = { updatedAt: f.data.generatedAt, source: f.data.source, disclaimer: DISCLAIMER };

  if (code) {
    const c = code.startsWith("E") ? code : code.slice(0, 4);
    const row = f.data.companies.find(r => r.e === c || r.s === c);
    if (!row) return { status: 404, body: { error: `No share buyback status report for ${code} in the last ~12 months. ${NOT_CHARGED}` } };
    let rec: CompanyRecord | null;
    try {
      rec = await loader.company(row.e);
    } catch {
      return { status: 502, body: { error: `Buyback data could not be read. ${NOT_CHARGED}` } };
    }
    if (!rec || !Object.keys(rec.reports).length) return { status: 404, body: { error: `No share buyback status report for ${code}. ${NOT_CHARGED}` } };
    return { status: 200, body: { ...companyDetail(rec, today), ...meta } };
  }

  const norm = (t: string) => t.normalize("NFKC").toLowerCase().replace(/株式会社|\s/g, "");
  let list = f.data.companies.flatMap(r => brief(r, today));
  if (q) list = list.filter(b => norm(b.name).includes(norm(q)) || norm(b.nameEn ?? "").includes(norm(q)));
  if (status !== "all") list = list.filter(b => b.status === status);
  list.sort(sorters[sort]);
  const total = list.length;
  return {
    status: 200,
    body: {
      count: total,
      returned: Math.min(total, 50),
      programs: list.slice(0, 50),
      hint: "Call again with ?code=<securities code> for one company's full record: every program, monthly history and treasury shares.",
      ...meta,
    },
  };
}

/** 無料の見本: 期間中の決議の数、報告月の取得額の合計、取得額の大きい3社（短い形）。支払いは不要 */
export async function runBuybackSample(paidUrl: string, now = Date.now()): Promise<ProductResult> {
  const f = await freshIndex(now);
  if (!f.ok) return { status: f.result.status, body: { error: String((f.result.body as { error: string }).error).replace(` ${NOT_CHARGED}`, "") } };
  const today = jstToday(now);
  const all = f.data.companies.flatMap(r => brief(r, today));
  const active = all.filter(b => b.status === "active");
  // 報告の多い月を「直近の報告月」とする（月の初めは前の月の報告がまだ少ないため、単に一番新しい月にはしない）
  const months = new Map<string, number>();
  for (const r of f.data.companies) months.set(r.a.slice(0, 7), (months.get(r.a.slice(0, 7)) ?? 0) + 1);
  const latestMonth = [...months].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0] ?? "";
  const inLatest = all.filter(b => b.asOf.slice(0, 7) === latestMonth);
  return {
    status: 200,
    body: {
      sample: true,
      companies: f.data.companies.length,
      activePrograms: active.length,
      latestReportMonth: latestMonth,
      acquiredInLatestMonthYen: inLatest.reduce((s, b) => s + (b.acquiredInReportMonth.amountYen ?? 0), 0),
      topBuyersLatestMonth: inLatest
        .sort(sorters.last_month)
        .slice(0, 3)
        .map(b => ({ code: b.code, name: b.name, nameEn: b.nameEn, acquiredInReportMonth: b.acquiredInReportMonth, progressPct: b.progressPct })),
      fullData: { url: paidUrl, price: price(), what: "Every company's buyback programs with limits, period, acquired to date, progress %, last month's buying and treasury shares; filter by code, q, status, sort." },
      updatedAt: f.data.generatedAt,
      source: f.data.source,
      disclaimer: DISCLAIMER,
    },
  };
}

const price = () => process.env.BUYBACK_WATCH_PRICE || "$0.01";

export const japanShareBuybackWatch: Product = {
  slug: "japan-share-buyback-watch",
  serviceName: "Japan Share Buyback Watch",
  description:
    "Japanese share buybacks from the monthly status reports filed with the FSA (EDINET), in English-keyed JSON: each program's board resolution date, buying period and days left, limit in shares and yen, acquired to date, progress %, last month's buying, average price, treasury shares vs issued, and monthly history. No input = active programs by last month's buying; filter by code, q, status, sort. Free sample at /sample. Facts only, not advice. Source: EDINET (FSA), PDL1.0.",
  tags: ["japan", "buyback", "equities", "edinet", "treasury-shares"],
  price,

  bazaar: {
    inputExample: { code: "7203" },
    inputSchema: {
      properties: {
        code: {
          type: "string",
          description: "Optional. 4-character securities code (e.g. 7203) or EDINET code (E12345) for one company's full record.",
          pattern: "^([0-9][0-9A-Za-z]{3}0?|[Ee][0-9]{5})$",
        },
        q: { type: "string", description: "Optional. Company name search (Japanese or English)." },
        status: { type: "string", enum: STATUSES, description: "Optional list filter. Default active." },
        sort: { type: "string", enum: SORTS, description: "Optional list order. Default last_month (yen bought in the latest report month)." },
      },
    },
    outputExample: {
      company: { name: "東海旅客鉄道株式会社", nameEn: "Central Japan Railway Company", edinetCode: "E04149", secCode: "9022" },
      latestReport: { docId: "S100ZNGU", docType: "status_report", submittedAt: "2026-12-15 09:00", reportingPeriod: { from: "2026-11-01", to: "2026-11-30" }, asOf: "2026-11-30" },
      programs: [
        {
          status: "completed",
          resolvedBy: "board_of_directors",
          resolvedOn: "2026-10-28",
          period: { from: "2026-11-02", to: "2026-11-30" },
          daysLeft: null,
          limit: { shares: 3600000, amountYen: 10000000000 },
          acquiredToDate: { shares: 2319000, amountYen: 9999923200 },
          acquiredInReportMonth: { shares: 2319000, amountYen: 9999923200 },
          progressPct: { shares: 64.42, amount: 100 },
          avgPriceYen: 4312,
        },
      ],
      treasury: { asOf: "2026-11-30", issuedShares: 995385200, treasuryShares: 47228793, treasuryPct: 4.74, disposedInReportMonth: 0 },
      updatedAt: "2026-12-15T12:00:00.000Z",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        code: { type: "string", description: "Optional securities code or EDINET code." },
        q: { type: "string", description: "Optional company name search." },
        status: { type: "string", description: "Optional: active, upcoming, completed, ended or all." },
        sort: { type: "string", description: "Optional: last_month, size, ending_soon or progress." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        programs: { type: "array", items: { type: "object" }, description: "Buyback programs with period, limit, acquired to date, progress and last month's buying." },
        treasury: { type: "object", description: "Issued shares and treasury shares (code lookups)." },
        updatedAt: { type: "string" },
        source: { type: "string" },
      },
    },
  },

  async run(input) {
    return runBuybackWatch(input);
  },
};
