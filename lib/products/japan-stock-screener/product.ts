/**
 * 16号商品: Japan Stock Screener（日本の上場会社を財務の条件で絞る）
 * 企画: 2026-12-24 Tarou「日本株の検索」（16号の案出しで推した案）。
 *   Bazaar で日本の店のうち客がいるのは会社の数字の店（他店のスナップショット30日5人、スクリーナー3人）。
 *   他店のスクリーナーは0.02ドルで、配当・PER・成長率・連続増配では絞れない。この商品はそれを0.01ドルで返す。
 * データ: 11号の枝 fin-data（EDINET の有価証券報告書・半期報告書、PDL1.0）を GitHub Actions（.github/workflows/screen-data.yml）が
 *   1時間ごとに全社1ファイルにまとめ、枝 screen-data の screen.json・screen.bin・screen.tsv に書く。この商品はそれを読むだけ。
 *   数字は大きな JSON にせず Float64 の並び（screen.bin）で持つ（Workers の無料プランの CPU 10ms に大きな JSON の読み込みが収まらないため）。
 * 数字は届出どおり。良い悪い・割安割高は言わない（投資助言にしない）。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import { decode, NUMBER_FIELDS, normStandard, parseWhere, screen, toRecord, type NumberField, type ScreenMeta, type Table } from "./screen";

const BASE = "https://raw.githubusercontent.com/Komainu/mint-check/screen-data";
export const SCREEN_META_URL = `${BASE}/screen.json`;
const STALE_MS = 12 * 3600_000;
const NOT_CHARGED = "You were not charged.";
const DISCLAIMER =
  "Latest fiscal year of each Japanese listed company as filed in its annual securities report on EDINET, one basis per company (consolidated when filed, otherwise non-consolidated). Dividend per share and payout ratio are the parent company's figures and are not adjusted for stock splits; per is as filed at fiscal year-end, not today's price. Growth is vs the prior fiscal year on the same basis. Ratios are percent. Not investment advice.";
const price = () => process.env.SCREENER_PRICE || "$0.01";

type Loader = () => Promise<Table>;
let cache: { at: number; data: Table } | null = null;
const get = async (path: string) => {
  const res = await fetch(`${BASE}/${path}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
};
const defaultLoader: Loader = async () => {
  if (cache && Date.now() - cache.at < 10 * 60_000) return cache.data;
  const meta = (await (await get("screen.json")).json()) as ScreenMeta;
  // 3つのファイルが同じ回のものかは件数と大きさで確かめる（decode）。食い違えば読み直しを待つ（502、課金なし）
  const [bin, tsv] = await Promise.all([get("screen.bin").then(r => r.arrayBuffer()), get("screen.tsv").then(r => r.text())]);
  const data = decode(meta, bin, tsv);
  cache = { at: Date.now(), data };
  return data;
};
let loader: Loader = defaultLoader;
export function setScreenLoader(l: Loader | null) {
  loader = l ?? defaultLoader;
  cache = null;
}

async function load(now: number): Promise<{ ok: true; t: Table } | { ok: false; result: ProductResult }> {
  let t: Table;
  try {
    t = await loader();
  } catch {
    return { ok: false, result: { status: 502, body: { error: `Screener data could not be read. ${NOT_CHARGED}` } } };
  }
  const at = t.meta.generatedAt;
  if (!at || now - Date.parse(at) > STALE_MS) {
    return { ok: false, result: { status: 503, body: { error: `Screener data is out of date (last update ${at || "unknown"}). ${NOT_CHARGED}` } } };
  }
  return { ok: true, t };
}

export async function runScreener(input: Record<string, string | null>, now = Date.now()): Promise<ProductResult> {
  const where = (input.where ?? "").trim();
  const sector = (input.sector ?? "").trim();
  const standardIn = (input.standard ?? "").trim();
  const q = (input.q ?? "").trim();
  const sortIn = (input.sort ?? "").trim() || "revenue";
  const orderIn = (input.order ?? "").trim().toLowerCase() || "desc";
  const limitIn = (input.limit ?? "").trim();
  const offsetIn = (input.offset ?? "").trim();

  const parsed = parseWhere(where);
  if (!parsed.ok) return { status: 400, body: { error: `${parsed.error} ${NOT_CHARGED}` } };
  if (!(NUMBER_FIELDS as readonly string[]).includes(sortIn))
    return { status: 400, body: { error: `sort must be one of: ${NUMBER_FIELDS.join(", ")}. ${NOT_CHARGED}` } };
  if (orderIn !== "asc" && orderIn !== "desc") return { status: 400, body: { error: `order must be asc or desc. ${NOT_CHARGED}` } };
  const standard = standardIn ? normStandard(standardIn) : undefined;
  if (standardIn && !standard) return { status: 400, body: { error: `standard must be JGAAP, IFRS, USGAAP or JMIS. ${NOT_CHARGED}` } };
  if (sector && sector.length < 2) return { status: 400, body: { error: `sector must be at least 2 characters. ${NOT_CHARGED}` } };
  if (q && q.length < 2) return { status: 400, body: { error: `q must be at least 2 characters. ${NOT_CHARGED}` } };
  if (limitIn && !/^\d{1,3}$/.test(limitIn)) return { status: 400, body: { error: `limit must be 1-200. ${NOT_CHARGED}` } };
  if (offsetIn && !/^\d{1,5}$/.test(offsetIn)) return { status: 400, body: { error: `offset must be a whole number. ${NOT_CHARGED}` } };
  const limit = limitIn ? Math.min(200, Math.max(1, +limitIn)) : 50;
  const offset = offsetIn ? +offsetIn : 0;

  const f = await load(now);
  if (!f.ok) return f.result;
  const { t } = f;
  const hits = screen(t, {
    conds: parsed.conds,
    sector: sector || undefined,
    standard: standard ?? undefined,
    q: q || undefined,
    sort: sortIn as NumberField,
    order: orderIn,
  });
  if (!hits.length || offset >= hits.length) {
    return {
      status: 404,
      body: {
        error: `No company matches${where ? ` ${where}` : ""}${sector ? ` in sector ${sector}` : ""}${q ? ` named ${q}` : ""}${offset ? ` at offset ${offset}` : ""}. ${NOT_CHARGED}`,
      },
    };
  }
  const page = hits.slice(offset, offset + limit);
  return {
    status: 200,
    body: {
      count: page.length,
      total: hits.length,
      offset,
      truncated: offset + page.length < hits.length,
      query: { where: where || null, sector: sector || null, standard: standard ?? null, q: q || null, sort: sortIn, order: orderIn },
      companies: page.map(i => toRecord(t, i)),
      coverage: t.n,
      updatedAt: t.meta.generatedAt,
      financialsUpdatedAt: t.meta.finUpdatedAt,
      source: t.meta.source,
      disclaimer: DISCLAIMER,
    },
  };
}

/** 無料の見本: 何社分あるか、使える項目、業種ごとの社数、ROE 上位3社の名前と ROE だけ */
export async function runScreenerSample(paidUrl: string, now = Date.now()): Promise<ProductResult> {
  const f = await load(now);
  if (!f.ok) return { status: f.result.status, body: { error: String((f.result.body as { error: string }).error).replace(` ${NOT_CHARGED}`, "") } };
  const { t } = f;
  const bySector: Record<string, number> = {};
  for (let i = 0; i < t.n; i++) {
    const v = t.col.sector[i];
    const s = Number.isFinite(v) ? t.meta.sectors[v] : "unknown";
    bySector[s] = (bySector[s] ?? 0) + 1;
  }
  const top = screen(t, { conds: [{ field: "revenue", op: ">=", value: 100_000_000_000 }], sort: "roe", order: "desc" })
    .slice(0, 3)
    .map(i => toRecord(t, i))
    .map(r => ({ code: r.secCode, name: r.name, periodEnd: r.periodEnd, roe: r.roe }));
  return {
    status: 200,
    body: {
      sample: true,
      coverage: t.n,
      numberFields: NUMBER_FIELDS,
      companiesBySector: bySector,
      example: { query: "where=revenue>=100000000000&sort=roe", top3: top },
      fullData: {
        url: paidUrl,
        price: price(),
        what: "Filter all Japanese listed companies on any of the number fields (where=roe>=10,equityRatio>=40,dividendIncreaseYears>=2), by sector, accounting standard or name, sorted by any field; up to 200 companies per call with every field. No match is 404 and not charged.",
      },
      updatedAt: t.meta.generatedAt,
      source: t.meta.source,
    },
  };
}

const FIELD_HELP =
  "revenue, operatingIncome, ordinaryIncome, netIncome, equity, totalAssets, cash, operatingCashFlow, freeCashFlow (yen); equityRatio, roe, payoutRatio, operatingMargin, netMargin (percent); eps, bps, dividendPerShare (yen per share); per (as filed at fiscal year-end); employees; revenueGrowth, operatingIncomeGrowth, netIncomeGrowth, dividendGrowth (percent vs prior year); dividendIncreaseYears (consecutive years of higher dividend, max 4); revenueCagr (percent a year); years (fiscal years on record); halfRevenueGrowth, halfNetIncomeGrowth (latest half-year vs a year earlier); periodEnd (date).";

export const japanStockScreener: Product = {
  slug: "japan-stock-screener",
  serviceName: "Japan Stock Screener",
  description:
    "Screen about 3,800 Japanese listed companies on their latest annual report on EDINET: filter any of 28 figures with where=roe>=10,equityRatio>=40,dividendIncreaseYears>=2 — revenue, profit, ROE, equity ratio, margins, EPS, BPS, dividend, payout, PER as filed, cash flow, growth vs prior year, half-year growth — plus sector, standard or name, sorted by any field. No match: 404, not charged. Facts as filed, not advice. Source: EDINET (FSA), PDL1.0.",
  tags: ["japan", "stock-screener", "equities", "edinet", "fundamentals"],
  price,

  bazaar: {
    inputExample: { where: "roe>=10,equityRatio>=40,dividendIncreaseYears>=2", sort: "roe", limit: "20" },
    inputSchema: {
      properties: {
        where: {
          type: "string",
          description: `Optional. Up to 12 conditions, comma-separated, each field then >=, <=, >, < or = then a number (e.g. roe>=10,per<=15,periodEnd>=2026-03-31). Fields: ${FIELD_HELP}`,
        },
        sector: { type: "string", description: "Optional. TSE 33 sector, Japanese or English, partial match (e.g. 輸送用機器, Banks, Retail)." },
        standard: { type: "string", description: "Optional. Accounting standard: JGAAP, IFRS, USGAAP or JMIS." },
        q: { type: "string", description: "Optional. Company name contains (Japanese or English)." },
        sort: { type: "string", description: "Optional. Number field to sort by (default revenue). Companies without the figure come last." },
        order: { type: "string", enum: ["desc", "asc"], description: "Optional. desc (default) or asc." },
        limit: { type: "string", description: "Optional. Companies per call, 1-200 (default 50)." },
        offset: { type: "string", description: "Optional. Skip this many matches, for paging." },
      },
    },
    outputExample: {
      count: 1,
      total: 1,
      offset: 0,
      truncated: false,
      query: { where: "roe>=10,equityRatio>=40,dividendIncreaseYears>=2", sector: null, standard: null, q: null, sort: "roe", order: "desc" },
      companies: [
        {
          edinetCode: "E00000",
          secCode: "0000",
          name: "Example Co., Ltd.",
          nameEn: "EXAMPLE CO.,LTD.",
          sector: "電気機器",
          sectorEn: "Electric Appliances",
          standard: "Japan GAAP",
          basis: "consolidated",
          periodEnd: "2026-03-31",
          halfPeriodEnd: "2026-09-30",
          revenue: 120000000000,
          operatingIncome: 15000000000,
          netIncome: 10500000000,
          equityRatio: 62.1,
          roe: 12.4,
          eps: 210.5,
          dividendPerShare: 84,
          payoutRatio: 39.9,
          per: 14.2,
          revenueGrowth: 6.3,
          dividendGrowth: 10.5,
          dividendIncreaseYears: 3,
          halfRevenueGrowth: 4.8,
        },
      ],
      updatedAt: "2026-12-24T00:00:00.000Z",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        where: { type: "string", description: "Optional comma-separated conditions such as roe>=10,equityRatio>=40,dividendIncreaseYears>=2." },
        sector: { type: "string", description: "Optional TSE 33 sector (Japanese or English, partial)." },
        standard: { type: "string", description: "Optional accounting standard: JGAAP, IFRS, USGAAP or JMIS." },
        q: { type: "string", description: "Optional company name search." },
        sort: { type: "string", description: "Optional number field to sort by (default revenue)." },
        order: { type: "string", description: "Optional desc (default) or asc." },
        limit: { type: "string", description: "Optional companies per call (1-200)." },
        offset: { type: "string", description: "Optional matches to skip." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        companies: {
          type: "array",
          items: { type: "object" },
          description: "Matching companies with code, name, sector, standard, latest fiscal year end and all 28 figures.",
        },
        total: { type: "number", description: "Number of matching companies." },
        updatedAt: { type: "string" },
        source: { type: "string" },
      },
    },
  },

  async run(input) {
    return runScreener(input);
  },
};
