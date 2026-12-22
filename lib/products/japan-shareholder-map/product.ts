/**
 * 14号商品: Japan Shareholder Map（日本の上場会社の大株主・所有者別状況・政策保有株式と、その会社を政策保有している会社）
 * 企画: 2026-12-22 Tarou「14号はそのまま進めて」。
 *   12/19 の初の外部客（Base Token Check を約4秒で5銘柄）の考察から、1回で複数の会社を照会できるようにした（?code=7203,6758 … 最大10社）。
 * データ: EDINET（金融庁、PDL1.0）の有価証券報告書。GitHub Actions（.github/workflows/holder-data.yml）が1時間ごとに読み、
 *   枝 holder-data の index.json と c/<EDINETコード>.json に書く。この商品はそれを読むだけ（Workers の CPU 制限のため）。
 * 届出された事実だけを返す。大株主の個人は "individual"。良い悪い・買う売るは言わない。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import type { CompanyHolders } from "./parse";

const BASE = "https://raw.githubusercontent.com/Komainu/mint-check/holder-data";
export const HOLDER_INDEX_URL = `${BASE}/index.json`;
const STALE_MS = 12 * 3600_000;
const MAX_CODES = 10;
/** heldBy は計上額の大きい順に先頭だけ返す（大手銀行は数百社に持たれていて、返事が大きくなりすぎるため）。件数は heldByCount */
const HELD_BY_SHOWN = 30;
const NOT_CHARGED = "You were not charged.";
const DISCLAIMER =
  "As filed in the latest annual securities report (yuho) on EDINET: top-10 shareholders (individuals shown as \"individual\"), ownership by holder type (share units), treasury shares, and strategic (cross-) shareholdings with the holder's own mutual-holding flag. heldBy (top 30 by book value; heldByCount is the total) is matched by company name across reports read so far. Not investment advice.";
const price = () => process.env.SHAREHOLDER_MAP_PRICE || "$0.01";

type IndexRow = readonly [string, string | null, string, string | null];
type HolderIndex = { version: 1; generatedAt: string; source: string; count: number; companies: IndexRow[] };
type Loader = { index: () => Promise<HolderIndex>; company: (edinetCode: string) => Promise<CompanyHolders | null> };

let cache: { at: number; data: HolderIndex } | null = null;
const defaultLoader: Loader = {
  async index() {
    if (cache && Date.now() - cache.at < 5 * 60_000) return cache.data;
    const res = await fetch(HOLDER_INDEX_URL, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as HolderIndex;
    cache = { at: Date.now(), data };
    return data;
  },
  async company(e) {
    const res = await fetch(`${BASE}/c/${e}.json`, { signal: AbortSignal.timeout(8_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as CompanyHolders;
  },
};
let loader: Loader = defaultLoader;
export function setHolderLoader(l: Loader | null) {
  loader = l ?? defaultLoader;
  cache = null;
}

const norm = (t: string) => t.normalize("NFKC").toLowerCase().replace(/株式会社|\(株\)|\s|,|\.|co(rporation)?|ltd|inc/g, "");
const CODE = /^([0-9][0-9A-Z]{3}0?|E\d{5})$/;

async function loadIndex(now: number): Promise<{ index: HolderIndex } | { error: ProductResult }> {
  let index: HolderIndex;
  try {
    index = await loader.index();
  } catch {
    return { error: { status: 502, body: { error: `Shareholder data could not be read. ${NOT_CHARGED}` } } };
  }
  if (!index.generatedAt || now - Date.parse(index.generatedAt) > STALE_MS) {
    return { error: { status: 503, body: { error: `Shareholder data is out of date (last update ${index.generatedAt || "unknown"}). ${NOT_CHARGED}` } } };
  }
  return { index };
}

export async function runShareholderMap(input: Record<string, string | null>, now = Date.now()): Promise<ProductResult> {
  const codes = (input.code ?? "")
    .toUpperCase()
    .split(/[,\s]+/)
    .filter(Boolean);
  const q = (input.q ?? "").trim();
  if (!codes.length && !q) return { status: 400, body: { error: `Give code (securities code such as 7203, or EDINET code E12345; up to ${MAX_CODES} separated by commas) or q (company name). ${NOT_CHARGED}` } };
  if (codes.length > MAX_CODES) return { status: 400, body: { error: `At most ${MAX_CODES} codes per call. ${NOT_CHARGED}` } };
  const bad = codes.find(c => !CODE.test(c));
  if (bad) return { status: 400, body: { error: `"${bad}" is not a 4-character securities code (e.g. 7203) or an EDINET code (E12345). ${NOT_CHARGED}` } };
  if (!codes.length && q.length < 2) return { status: 400, body: { error: `q must be at least 2 characters. ${NOT_CHARGED}` } };
  const loaded = await loadIndex(now);
  if ("error" in loaded) return loaded.error;
  const { index } = loaded;
  const meta = { updatedAt: index.generatedAt, coverage: index.count, source: index.source, disclaimer: DISCLAIMER };

  if (!codes.length) {
    const nq = norm(q);
    const hits = index.companies.filter(r => norm(r[2]).includes(nq) || norm(r[3] ?? "").includes(nq)).slice(0, 20);
    if (!hits.length) return { status: 404, body: { error: `No company matching "${q}". ${NOT_CHARGED}` } };
    return { status: 200, body: { count: hits.length, companies: hits.map(r => ({ edinetCode: r[0], code: r[1], name: r[2], nameEn: r[3] })), hint: "Call again with ?code=<code> (up to 10, comma-separated).", ...meta } };
  }

  const rows = codes.map(code => {
    const c = code.startsWith("E") ? code.slice(0, 6) : code.slice(0, 4);
    return { code, row: index.companies.find(r => r[0] === c || r[1] === c) ?? null };
  });
  if (!rows.some(r => r.row)) {
    return { status: 404, body: { error: `No annual report on record for ${codes.join(", ")}. Coverage is still growing (${index.count} companies). ${NOT_CHARGED}` } };
  }
  const companies: CompanyHolders[] = [];
  const full: CompanyHolders[] = [];
  const notFound: string[] = [];
  try {
    for (const r of rows) {
      const rec = r.row ? await loader.company(r.row[0]) : null;
      if (rec) full.push(rec);
      if (rec) companies.push({ ...rec, heldByCount: rec.heldBy.length, heldBy: rec.heldBy.slice(0, HELD_BY_SHOWN) } as CompanyHolders);
      else notFound.push(r.code);
    }
  } catch {
    return { status: 502, body: { error: `Shareholder data could not be read. ${NOT_CHARGED}` } };
  }
  // 照会した会社どうしの持ち合い（片方の政策保有株式にもう片方が載っている）
  const links = full.flatMap(a =>
    a.heldBy.filter(h => full.some(b => b.edinetCode === h.edinetCode)).map(h => ({ holder: h.edinetCode, held: a.edinetCode, shares: h.shares, bookValueYen: h.bookValueYen, via: h.via })),
  );
  return { status: 200, body: { count: companies.length, companies, notFound, ...(companies.length > 1 ? { linksAmongRequested: links } : {}), ...meta } };
}

/** 無料の見本: 何社分あるかと、1社の上位3株主と政策保有株式の数だけ */
export async function runShareholderMapSample(paidUrl: string, now = Date.now()): Promise<ProductResult> {
  const loaded = await loadIndex(now);
  if ("error" in loaded) return { status: 503, body: { error: String((loaded.error.body as { error: string }).error).replace(` ${NOT_CHARGED}`, "") } };
  const { index } = loaded;
  const row = index.companies.find(r => r[1] === "7203") ?? index.companies[0];
  let example: unknown = null;
  if (row) {
    try {
      const rec = await loader.company(row[0]);
      if (rec)
        example = {
          name: rec.name,
          code: rec.secCode,
          asOf: rec.asOf,
          top3Shareholders: rec.majorShareholders.slice(0, 3).map(s => ({ name: s.name, pct: s.pct })),
          crossHoldings: rec.crossHoldings.length + rec.largestSubsidiaryCrossHoldings.length,
          heldByCompanies: rec.heldBy.length,
        };
    } catch {
      example = null;
    }
  }
  return {
    status: 200,
    body: {
      sample: true,
      coverage: index.count,
      example,
      fullData: {
        url: paidUrl,
        price: price(),
        what: "Top-10 shareholders, ownership by holder type, treasury shares, every strategic (cross-) shareholding with shares, book value, change vs prior year and mutual flag, and which listed companies hold this company as a strategic holding. Up to 10 companies per call (?code=7203,6758).",
      },
      updatedAt: index.generatedAt,
      source: index.source,
    },
  };
}

export const japanShareholderMap: Product = {
  slug: "japan-shareholder-map",
  serviceName: "Japan Shareholder Map",
  description:
    "Who owns a Japanese listed company, from its latest annual report on EDINET: top-10 shareholders, ownership by holder type, treasury shares, its strategic cross-shareholdings (shares, book value, change, mutual flag), and which listed companies hold it. Up to 10 companies per call: ?code=7203,6758 (securities or EDINET codes), or ?q= to find codes. Facts only, not investment advice. Source: EDINET (FSA), PDL1.0.",
  tags: ["japan", "equities", "shareholders", "edinet", "cross-shareholdings"],
  price,

  bazaar: {
    inputExample: { code: "7203,8306" },
    inputSchema: {
      properties: {
        code: {
          type: "string",
          description: "Securities code (e.g. 7203) or EDINET code (E12345); up to 10, comma-separated.",
          pattern: "^([0-9][0-9A-Za-z]{3}0?|[Ee][0-9]{5})(,([0-9][0-9A-Za-z]{3}0?|[Ee][0-9]{5})){0,9}$",
        },
        q: { type: "string", description: "Company name search (Japanese or English) to find codes." },
      },
    },
    outputExample: {
      count: 1,
      companies: [
        {
          edinetCode: "E02144",
          secCode: "7203",
          name: "トヨタ自動車株式会社",
          nameEn: "TOYOTA MOTOR CORPORATION",
          asOf: "2026-03-31",
          majorShareholders: [{ rank: 1, name: "日本マスタートラスト信託銀行(株)", shares: 1716000000, pct: 12.8 }],
          top10Pct: 51.07,
          treasury: { shares: 2785928500, pct: 17.64 },
          ownershipByType: { financialInstitutions: 27, securitiesFirms: 1.47, otherCorporations: 20.29, foreign: 22.8, individuals: 28.42, government: 0 },
          crossHoldings: [{ name: "KDDI(株)", type: "specified", shares: 363365900, bookValueYen: 989627000000, priorShares: 203294600, priorBookValueYen: 959347000000, change: "increased", mutual: true, purpose: "自動車関連(情報)取引の維持・発展…" }],
          largestSubsidiaryCrossHoldings: [],
          heldBy: [{ edinetCode: "E03606", secCode: "8306", name: "株式会社三菱ＵＦＪフィナンシャル・グループ", via: "subsidiary", type: "specified", shares: 156830000, bookValueYen: 400000000000, change: "unchanged", mutual: true, asOf: "2026-03-31" }],
        },
      ],
      notFound: [],
      updatedAt: "2026-12-22T00:00:00.000Z",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        code: { type: "string", description: "Securities or EDINET codes, up to 10, comma-separated." },
        q: { type: "string", description: "Company name search to find codes." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        companies: { type: "array", items: { type: "object" }, description: "Per company: top-10 shareholders, ownership by type, treasury shares, cross-shareholdings, and heldBy (listed companies holding it)." },
        notFound: { type: "array", items: { type: "string" } },
        linksAmongRequested: { type: "array", items: { type: "object" }, description: "Cross-holdings among the requested companies." },
        updatedAt: { type: "string" },
        source: { type: "string" },
      },
    },
  },

  async run(input) {
    return runShareholderMap(input);
  },
};
