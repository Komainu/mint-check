/**
 * 7号商品: Japan IPO Facts（日本の新規上場の届出書から読んだ事実の数字）
 * 企画: 2026-12-14 Tarou「IPO の評価はあなたがして」→ 投資助言にならないよう、評価の印は付けず数字だけ返すと決定。
 * データ: EDINET（金融庁、PDL1.0）。GitHub Actions（.github/workflows/ipo-data.yml）が1時間ごとに届出書を読み、
 *   枝 ipo-data の ipo.json に書く。この商品はその JSON を読むだけ（Workers の CPU 制限のため）。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 */
import type { Product } from "@/lib/shop/types";
import type { IpoFacts } from "./parse";

export const IPO_DATA_URL = "https://raw.githubusercontent.com/Komainu/mint-check/ipo-data/ipo.json";
const STALE_MS = 6 * 3600_000;
const NOT_CHARGED = "You were not charged.";

type IpoData = { version: 1; generatedAt: string; source: string; companies: Record<string, IpoFacts> };
type Loader = () => Promise<IpoData>;

let cache: { at: number; data: IpoData } | null = null;
const defaultLoader: Loader = async () => {
  if (cache && Date.now() - cache.at < 5 * 60_000) return cache.data;
  const res = await fetch(IPO_DATA_URL, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as IpoData;
  cache = { at: Date.now(), data };
  return data;
};
let loader: Loader = defaultLoader;
export function setIpoLoader(l: Loader | null) {
  loader = l ?? defaultLoader;
  cache = null;
}

/** 一覧用に短くした形 */
function brief(f: IpoFacts) {
  return {
    company: f.company,
    secCode: f.secCode,
    edinetCode: f.edinetCode,
    listing: f.listing,
    priceStatus: f.price.status,
    offerPriceYen: f.price.offerPriceYen,
    rangeYen: f.price.rangeLowYen != null ? [f.price.rangeLowYen, f.price.rangeHighYen] : null,
    assumedPriceYen: f.price.assumedPriceYen,
    absorptionYen: f.amounts.absorptionYen,
    secondaryPct: f.shares.secondaryPct,
    lockupDays: f.lockup.days,
  };
}

export async function runIpoFacts(input: Record<string, string | null>, now = Date.now()) {
  const code = (input.code ?? "").trim();
  const q = (input.q ?? "").trim();
  if (code && !/^([0-9][0-9A-Z]{3}0?|E\d{5})$/i.test(code)) {
    return { status: 400, body: { error: `code must be a 4-character securities code (e.g. 249A) or an EDINET code (E12345). ${NOT_CHARGED}` } };
  }
  let data: IpoData;
  try {
    data = await loader();
  } catch {
    return { status: 502, body: { error: `IPO data could not be read. ${NOT_CHARGED}` } };
  }
  if (!data.generatedAt || now - Date.parse(data.generatedAt) > STALE_MS) {
    return { status: 503, body: { error: `IPO data is out of date (last update ${data.generatedAt || "unknown"}). ${NOT_CHARGED}` } };
  }
  const companies = Object.values(data.companies);
  const meta = {
    updatedAt: data.generatedAt,
    source: data.source,
    disclaimer: "Facts read from public securities registration statements. No rating, not investment advice; amounts in a first filing are estimates.",
  };
  if (code) {
    const c = code.toUpperCase().slice(0, code.toUpperCase().startsWith("E") ? 6 : 4);
    const hit = companies.find(f => f.edinetCode.toUpperCase() === c || (f.secCode ?? "").toUpperCase() === c);
    if (!hit) return { status: 404, body: { error: `No IPO filing for ${code} in the last ~120 days. ${NOT_CHARGED}` } };
    return { status: 200, body: { ...hit, ...meta } };
  }
  const today = new Date(now - 7 * 86_400_000).toISOString().slice(0, 10);
  const norm = (t: string) => t.normalize("NFKC").toLowerCase().replace(/株式会社|\s/g, "");
  const list = companies
    .filter(f => (q ? norm(f.company).includes(norm(q)) : !f.listing.date || f.listing.date >= today))
    .sort((a, b) => (a.listing.date ?? "9999").localeCompare(b.listing.date ?? "9999"))
    .map(brief);
  return { status: 200, body: { count: list.length, ipos: list, hint: "Call again with ?code=<edinetCode> for the full record.", ...meta } };
}

export const japanIpoFacts: Product = {
  slug: "japan-ipo-facts",
  serviceName: "Japan IPO Facts",
  description:
    "Upcoming and recent Japanese IPOs (TSE, Nagoya, Fukuoka, Sapporo) from the official EDINET filings, in English-keyed JSON: listing date and market, book-building dates, price range and final offer price, new vs secondary vs over-allotment shares, absorption amount, share sold by funds, lock-up days, use of proceeds, latest sales and profit. No input = list; ?code= or ?q=name for one company. Facts only, no rating, not investment advice. Source: EDINET (FSA), PDL1.0.",
  tags: ["japan", "ipo", "equities", "edinet", "stock-market"],
  price: () => process.env.IPO_FACTS_PRICE || "$0.02",

  bazaar: {
    inputExample: { code: "249A" },
    inputSchema: {
      properties: {
        code: {
          type: "string",
          description: "Optional. EDINET code (E12345) or 4-character securities code (e.g. 249A; often absent before listing). Omit to list upcoming and recent IPOs.",
          pattern: "^([0-9][0-9A-Za-z]{3}0?|[Ee][0-9]{5})$",
        },
        q: { type: "string", description: "Optional. Company name search (Japanese or romaji as filed), e.g. コスモルート." },
      },
    },
    outputExample: {
      company: "Example Inc.",
      secCode: "249A",
      listing: { market: "東京証券取引所グロース市場", date: "2026-12-18" },
      bookBuilding: { from: "2026-12-11", to: "2026-12-16" },
      price: { status: "decided", offerPriceYen: 1890, rangeLowYen: 1800, rangeHighYen: 1890, positionInRange: "top" },
      shares: { newIssue: 580000, secondary: 610700, overallotment: 178600, secondaryPct: 51.3, secondaryByFunds: 294100 },
      amounts: { absorptionYen: 2379177000, estimated: false, netProceedsYen: 962504000 },
      lockup: { days: [90, 180] },
      updatedAt: "2026-12-14T10:00:00.000Z",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        code: { type: "string", description: "Optional EDINET code or securities code; omit to list IPOs." },
        q: { type: "string", description: "Optional company name search." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        ipos: { type: "array", items: { type: "object" }, description: "List mode: upcoming and recent IPOs." },
        listing: { type: "object", description: "Listing date and market." },
        price: { type: "object", description: "Price range, final offer price or assumed price." },
        shares: { type: "object", description: "New, secondary and over-allotment shares; share sold by funds." },
        amounts: { type: "object", description: "Offering, secondary, over-allotment and absorption amounts in yen." },
        lockup: { type: "object", description: "Lock-up periods found in the filing." },
        financials: { type: "object", description: "Latest net sales, ordinary income and net income." },
        updatedAt: { type: "string" },
        source: { type: "string" },
      },
    },
  },

  async run(input) {
    return runIpoFacts(input);
  },
};
