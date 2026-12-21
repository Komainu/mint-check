/**
 * 11号商品: Japan Company Financials（日本の上場会社の主要な経営指標、最大5期分）
 * 企画: 2026-12-20 Tarou「新商品をどんどん追加していって」。日本株の店の流れ（5〜10号）に、会社の基本の数字を足す。
 * データ: EDINET（金融庁、PDL1.0）の有価証券報告書・半期報告書。GitHub Actions（.github/workflows/fin-data.yml）が
 *   1時間ごとに読み、枝 fin-data の index.json と c/<EDINETコード>.json に書く。この商品はそれを読むだけ（Workers の CPU 制限のため）。
 * 割安・割高などの判断はしない（投資助言にしない）。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import type { CompanyFinancials } from "./parse";

const BASE = "https://raw.githubusercontent.com/Komainu/mint-check/fin-data";
export const FIN_INDEX_URL = `${BASE}/index.json`;
const STALE_MS = 12 * 3600_000;
const NOT_CHARGED = "You were not charged.";
const DISCLAIMER =
  "Key figures as filed in annual securities reports (yuho) and semi-annual reports on EDINET. Each period uses one basis (consolidated when filed, otherwise non-consolidated) and one accounting standard, shown as basis and standard; figures not filed on that basis are null. Dividend per share, payout ratio and shares issued are the parent company's figures. Ratios are percent as filed. Not investment advice.";
const price = () => process.env.FINANCIALS_PRICE || "$0.01";

/** 一覧の1行: [EDINETコード, 証券コード, 社名, 英語名] */
type IndexRow = readonly [string, string | null, string, string | null];
type FinIndex = { version: 1; generatedAt: string; source: string; count: number; companies: IndexRow[] };
type Loader = { index: () => Promise<FinIndex>; company: (edinetCode: string) => Promise<CompanyFinancials | null> };

let cache: { at: number; data: FinIndex } | null = null;
const defaultLoader: Loader = {
  async index() {
    if (cache && Date.now() - cache.at < 5 * 60_000) return cache.data;
    const res = await fetch(FIN_INDEX_URL, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as FinIndex;
    cache = { at: Date.now(), data };
    return data;
  },
  async company(e) {
    const res = await fetch(`${BASE}/c/${e}.json`, { signal: AbortSignal.timeout(8_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as CompanyFinancials;
  },
};
let loader: Loader = defaultLoader;
export function setFinLoader(l: Loader | null) {
  loader = l ?? defaultLoader;
  cache = null;
}

const norm = (t: string) => t.normalize("NFKC").toLowerCase().replace(/株式会社|\(株\)|\s|,|\.|co(rporation)?|ltd|inc/g, "");

export async function runFinancials(input: Record<string, string | null>, now = Date.now()): Promise<ProductResult> {
  const code = (input.code ?? "").trim().toUpperCase();
  const q = (input.q ?? "").trim();
  if (!code && !q) return { status: 400, body: { error: `Give code (4-character securities code, e.g. 7203, or EDINET code E12345) or q (company name). ${NOT_CHARGED}` } };
  if (code && !/^([0-9][0-9A-Z]{3}0?|E\d{5})$/.test(code)) {
    return { status: 400, body: { error: `code must be a 4-character securities code (e.g. 7203) or an EDINET code (E12345). ${NOT_CHARGED}` } };
  }
  if (q && q.length < 2) return { status: 400, body: { error: `q must be at least 2 characters. ${NOT_CHARGED}` } };
  let index: FinIndex;
  try {
    index = await loader.index();
  } catch {
    return { status: 502, body: { error: `Financial data could not be read. ${NOT_CHARGED}` } };
  }
  if (!index.generatedAt || now - Date.parse(index.generatedAt) > STALE_MS) {
    return { status: 503, body: { error: `Financial data is out of date (last update ${index.generatedAt || "unknown"}). ${NOT_CHARGED}` } };
  }
  const meta = { updatedAt: index.generatedAt, coverage: index.count, source: index.source, disclaimer: DISCLAIMER };
  if (code) {
    const c = code.startsWith("E") ? code.slice(0, 6) : code.slice(0, 4);
    const row = index.companies.find(r => r[0] === c || r[1] === c);
    if (!row) return { status: 404, body: { error: `No annual or semi-annual report on record for ${input.code}. Coverage is still growing (${index.count} companies). ${NOT_CHARGED}` } };
    let rec: CompanyFinancials | null;
    try {
      rec = await loader.company(row[0]);
    } catch {
      return { status: 502, body: { error: `Financial data could not be read. ${NOT_CHARGED}` } };
    }
    if (!rec) return { status: 404, body: { error: `No record for ${input.code}. ${NOT_CHARGED}` } };
    return { status: 200, body: { ...rec, ...meta } };
  }
  const nq = norm(q);
  const hits = index.companies.filter(r => norm(r[2]).includes(nq) || norm(r[3] ?? "").includes(nq)).slice(0, 20);
  if (!hits.length) return { status: 404, body: { error: `No company matching "${q}". ${NOT_CHARGED}` } };
  return {
    status: 200,
    body: {
      count: hits.length,
      companies: hits.map(r => ({ edinetCode: r[0], code: r[1], name: r[2], nameEn: r[3] })),
      hint: "Call again with ?code=<code> for the 5-year figures.",
      ...meta,
    },
  };
}

/** 無料の見本: 何社分あるかと、1社の直近期の数字だけ */
export async function runFinancialsSample(paidUrl: string, now = Date.now()): Promise<ProductResult> {
  let index: FinIndex;
  try {
    index = await loader.index();
  } catch {
    return { status: 503, body: { error: "Financial data could not be read." } };
  }
  if (!index.generatedAt || now - Date.parse(index.generatedAt) > STALE_MS) return { status: 503, body: { error: `Financial data is out of date (last update ${index.generatedAt || "unknown"}).` } };
  const row = index.companies.find(r => r[1] === "7203") ?? index.companies[0];
  let latest: unknown = null;
  if (row) {
    try {
      const rec = await loader.company(row[0]);
      const y = rec?.annual.at(-1);
      if (rec && y) latest = { name: rec.name, code: rec.secCode, periodEnd: y.periodEnd, revenue: y.values.revenue, netIncome: y.values.netIncome, roe: y.values.roe };
    } catch {
      latest = null;
    }
  }
  return {
    status: 200,
    body: {
      sample: true,
      coverage: index.count,
      example: latest,
      fullData: { url: paidUrl, price: price(), what: "Up to 5 fiscal years of revenue, operating/ordinary income, net income, equity, total assets, equity ratio, ROE, EPS, BPS, dividend, payout, cash flows, cash, employees, plus the latest half-year. By code or q." },
      updatedAt: index.generatedAt,
      source: index.source,
    },
  };
}

export const japanCompanyFinancials: Product = {
  slug: "japan-company-financials",
  serviceName: "Japan Company Financials",
  description:
    "Key financials of Japanese listed companies from annual and half-year reports on EDINET, English-keyed JSON: up to 5 fiscal years of revenue, operating and ordinary income, net income, equity, total assets, equity ratio, ROE, EPS, BPS, dividend per share, payout ratio, operating/investing/financing cash flows, cash and employees, plus the latest half-year vs the prior-year half. ?code= (e.g. 7203) or ?q=name. Facts as filed, not investment advice. Source: EDINET (FSA), PDL1.0.",
  tags: ["japan", "financials", "equities", "edinet", "fundamentals"],
  price,

  bazaar: {
    inputExample: { code: "9699" },
    inputSchema: {
      properties: {
        code: { type: "string", description: "4-character securities code (e.g. 7203) or EDINET code (E12345).", pattern: "^([0-9][0-9A-Za-z]{3}0?|[Ee][0-9]{5})$" },
        q: { type: "string", description: "Company name search (Japanese or English), returns matching codes." },
      },
    },
    outputExample: {
      edinetCode: "E04848",
      secCode: "9699",
      name: "ニシオホールディングス株式会社",
      accountingStandard: "Japan GAAP",
      annual: [
        { periodEnd: "2025-09-30", basis: "consolidated", values: { revenue: 214954000000, ordinaryIncome: 18827000000, netIncome: 12109000000, roe: 8.9, eps: 436.19, dividendPerShare: 131, employees: 4842 } },
        { periodEnd: "2026-09-30", basis: "consolidated", values: { revenue: 215328000000, ordinaryIncome: 18560000000, netIncome: 12532000000, roe: 8.8, eps: 452.02, dividendPerShare: 136, employees: 5015 } },
      ],
      growth: { revenuePct: 0.2, netIncomePct: 3.5 },
      updatedAt: "2026-12-20T00:00:00.000Z",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        code: { type: "string", description: "Securities code or EDINET code." },
        q: { type: "string", description: "Company name search." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        annual: { type: "array", items: { type: "object" }, description: "Up to 5 fiscal years of key figures, oldest first." },
        interim: { type: "object", description: "Latest half-year and the prior-year half." },
        growth: { type: "object", description: "Year-on-year change of revenue and net income (%)." },
        companies: { type: "array", items: { type: "object" }, description: "Name search results." },
        updatedAt: { type: "string" },
        source: { type: "string" },
      },
    },
  },

  async run(input) {
    return runFinancials(input);
  },
};
