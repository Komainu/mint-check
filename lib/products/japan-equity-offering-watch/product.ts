/**
 * 12号商品: Japan Equity Offering Watch（日本の上場会社の増資・新株予約権・自己株式の処分＝希薄化の見張り）
 * 企画: 2026-12-20 Tarou「進めて下さい（新商品をどんどん）」。日本株の店の流れ（5号・7〜11号）の続き。
 *   10号（臨時報告書）・11号（決算の数字）に無い「株が増える話」を、有価証券届出書から返す。
 * データ: EDINET（金融庁、PDL1.0）。GitHub Actions（.github/workflows/offer-data.yml）が1時間ごとに有価証券届出書と訂正を読み、
 *   枝 offer-data の offers.json に書く。この商品はその JSON を読むだけ（Workers の CPU 制限のため）。
 * 届出書に書かれた事実（方法・株数・潜在株式・払込額・手取・割当先・希薄化率）だけを返す。良い悪い・買う売るは言わない。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import type { OfferingFiling } from "./parse";

export const OFFER_DATA_URL = "https://raw.githubusercontent.com/Komainu/mint-check/offer-data/offers.json";
const STALE_MS = 12 * 3600_000;
const NOT_CHARGED = "You were not charged.";
const price = () => process.env.OFFER_WATCH_PRICE || "$0.01";
const METHODS = ["third_party_allotment", "public_offering", "rights_offering"];

type OfferData = { version: 1; generatedAt: string; source: string; filings: Record<string, OfferingFiling> };
type Loader = () => Promise<OfferData>;

let cache: { at: number; data: OfferData } | null = null;
const defaultLoader: Loader = async () => {
  if (cache && Date.now() - cache.at < 5 * 60_000) return cache.data;
  const res = await fetch(OFFER_DATA_URL, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as OfferData;
  cache = { at: Date.now(), data };
  return data;
};
let loader: Loader = defaultLoader;
export function setOfferLoader(l: Loader | null) {
  loader = l ?? defaultLoader;
  cache = null;
}

async function load(now: number): Promise<{ data: OfferData } | { error: ProductResult }> {
  let data: OfferData;
  try {
    data = await loader();
  } catch {
    return { error: { status: 502, body: { error: `Offering data could not be read. ${NOT_CHARGED}` } } };
  }
  if (!data.generatedAt || now - Date.parse(data.generatedAt) > STALE_MS) {
    return { error: { status: 503, body: { error: `Offering data is out of date (last update ${data.generatedAt || "unknown"}). ${NOT_CHARGED}` } } };
  }
  return { data };
}

/** 返す形（記録用の readFrom は外す） */
function view(f: OfferingFiling) {
  const { readFrom: _r, ...rest } = f;
  return rest;
}

export async function runOfferWatch(input: Record<string, string | null>, now = Date.now()): Promise<ProductResult> {
  const code = (input.code ?? "").trim().toUpperCase();
  const q = (input.q ?? "").trim();
  const method = (input.method ?? "").trim();
  const daysIn = (input.days ?? "").trim();
  const minIn = (input.minDilution ?? "").trim();
  const comp = (input.compensation ?? "").trim().toLowerCase();
  if (code && !/^([0-9][0-9A-Z]{3}0?|E\d{5})$/.test(code)) {
    return { status: 400, body: { error: `code must be a 4-character securities code (e.g. 3121) or an EDINET code (E12345). ${NOT_CHARGED}` } };
  }
  if (method && !METHODS.includes(method)) return { status: 400, body: { error: `method must be one of ${METHODS.join(", ")}. ${NOT_CHARGED}` } };
  if (daysIn && !/^\d{1,3}$/.test(daysIn)) return { status: 400, body: { error: `days must be 1-180. ${NOT_CHARGED}` } };
  if (minIn && !/^\d{1,4}(\.\d+)?$/.test(minIn)) return { status: 400, body: { error: `minDilution must be a number (percent), e.g. 25. ${NOT_CHARGED}` } };
  if (comp && comp !== "include" && comp !== "exclude") return { status: 400, body: { error: `compensation must be include or exclude. ${NOT_CHARGED}` } };
  const days = daysIn ? Math.min(180, Math.max(1, +daysIn)) : code || q ? 180 : 30;
  const minDilution = minIn ? +minIn : null;
  const loaded = await load(now);
  if ("error" in loaded) return loaded.error;
  const { data } = loaded;
  const since = new Date(now + 9 * 3600_000 - days * 86_400_000).toISOString().slice(0, 10);
  const norm = (t: string) => t.normalize("NFKC").toLowerCase().replace(/株式会社|\s/g, "");
  const c = code.startsWith("E") ? code.slice(0, 6) : code.slice(0, 4);
  const list = Object.values(data.filings)
    .filter(f => f.filedAt.slice(0, 10) >= since)
    .filter(f => !code || f.company.edinetCode === c || f.company.secCode === c)
    .filter(f => !q || norm(f.company.name).includes(norm(q)) || norm(f.company.nameEn ?? "").includes(norm(q)))
    .filter(f => !method || f.method === method)
    .filter(f => minDilution == null || (f.dilutionPct ?? -1) >= minDilution)
    .filter(f => comp !== "exclude" || !f.equityCompensation)
    .sort((a, b) => b.filedAt.localeCompare(a.filedAt));
  if ((code || q) && !list.length) {
    return { status: 404, body: { error: `No share offering filing for ${input.code ?? input.q} in the last ${days} days. ${NOT_CHARGED}` } };
  }
  return {
    status: 200,
    body: {
      count: list.length,
      days,
      largeAllotments: list.filter(f => f.largeAllotment).length,
      offerings: list.slice(0, 100).map(view),
      truncated: list.length > 100,
      updatedAt: data.generatedAt,
      source: data.source,
      disclaimer:
        "Facts as filed in securities registration statements (yuka shoken todokedesho) on EDINET: method, shares, potential shares from warrants, proceeds, allottees and the dilution % the issuer states. Individuals among allottees are shown as \"individual\". Not investment advice.",
    },
  };
}

/** 無料の見本: 直近30日の件数と、希薄化の大きい順の3件（割当先と使途は省く） */
export async function runOfferSample(paidUrl: string, now = Date.now()): Promise<ProductResult> {
  const r = await runOfferWatch({}, now);
  if (r.status !== 200) return { status: 503, body: { error: String((r.body as { error?: string }).error ?? "unavailable").replace(` ${NOT_CHARGED}`, "") } };
  const b = r.body as { count: number; largeAllotments: number; offerings: ReturnType<typeof view>[]; updatedAt: string; source: string };
  const top = [...b.offerings].sort((x, y) => (y.dilutionPct ?? -1) - (x.dilutionPct ?? -1)).slice(0, 3);
  return {
    status: 200,
    body: {
      sample: true,
      last30Days: { filings: b.count, largeAllotments: b.largeAllotments },
      highestDilution: top.map(o => ({ company: o.company, filedAt: o.filedAt, instruments: o.instruments, method: o.method, dilutionPct: o.dilutionPct })),
      fullData: {
        url: paidUrl,
        price: price(),
        what: "Every share issue, treasury-share disposal and warrant issue by listed Japanese companies in the last 180 days: shares, potential shares, price, gross/net proceeds, allottees, use of proceeds and stated dilution %. Filter by code, q, method, minDilution, days.",
      },
      updatedAt: b.updatedAt,
      source: b.source,
    },
  };
}

export const japanEquityOfferingWatch: Product = {
  slug: "japan-equity-offering-watch",
  serviceName: "Japan Equity Offering Watch",
  description:
    "Dilution watch for Japanese listed companies from securities registration statements on EDINET: new shares, treasury-share disposals and warrants (MSCB-style third-party allotments), with shares, potential shares, issue price, gross/net proceeds, allottees, use of proceeds and the dilution % the issuer states. Default: last 30 days; ?code=, ?q=, ?method=, ?minDilution=, ?days= (max 180). Facts only, not investment advice. Source: EDINET (FSA), PDL1.0.",
  tags: ["japan", "equities", "dilution", "edinet", "capital-raising"],
  price,

  bazaar: {
    inputExample: { minDilution: "25" },
    inputSchema: {
      properties: {
        code: {
          type: "string",
          description: "Optional. 4-character securities code (e.g. 3121) or EDINET code (E12345). Default window becomes 180 days.",
          pattern: "^([0-9][0-9A-Za-z]{3}0?|[Ee][0-9]{5})$",
        },
        q: { type: "string", description: "Optional. Company name search (Japanese or English)." },
        method: { type: "string", enum: METHODS, description: "Optional. Offering method filter." },
        minDilution: { type: "string", description: "Optional. Only filings whose stated dilution is at least this percent (e.g. 25)." },
        compensation: { type: "string", enum: ["include", "exclude"], description: "Optional. exclude drops stock-compensation and employee-plan disposals." },
        days: { type: "string", description: "Optional. Look-back window in days, 1-180 (default 30, or 180 with code/q)." },
      },
    },
    outputExample: {
      count: 1,
      largeAllotments: 1,
      offerings: [
        {
          docId: "S100ZMUQ",
          filedAt: "2026-12-10 15:00",
          company: { name: "Example Co., Ltd.", nameEn: "EXAMPLE CO.,LTD.", edinetCode: "E00000", secCode: "0000" },
          form: "組込方式",
          instruments: ["warrants"],
          method: "third_party_allotment",
          equityCompensation: false,
          shares: null,
          issuePriceYen: null,
          warrants: 150000,
          potentialShares: 15000000,
          grossProceedsYen: 3333000000,
          feesYen: 120140000,
          netProceedsYen: 3212860000,
          inKind: false,
          dilutionPct: 45.72,
          largeAllotment: true,
          allottees: ["Example Partners LLC"],
          useOfProceeds: "AIデータセンターの開発 2,500百万円 …",
          secondaryOffering: false,
          amended: false,
          lastAmendedAt: null,
        },
      ],
      updatedAt: "2026-12-20T00:00:00.000Z",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        code: { type: "string", description: "Optional securities code or EDINET code." },
        q: { type: "string", description: "Optional company name search." },
        method: { type: "string", description: "Optional: third_party_allotment, public_offering or rights_offering." },
        minDilution: { type: "string", description: "Optional minimum stated dilution percent." },
        compensation: { type: "string", description: "Optional: include or exclude stock-compensation disposals." },
        days: { type: "string", description: "Optional look-back window in days (1-180)." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        offerings: { type: "array", items: { type: "object" }, description: "Filings with method, shares, potential shares, proceeds, allottees, use of proceeds and stated dilution %." },
        count: { type: "number" },
        largeAllotments: { type: "number", description: "Filings stated as large third-party allotments (dilution 25%+ or change of controlling shareholder)." },
        updatedAt: { type: "string" },
        source: { type: "string" },
      },
    },
  },

  async run(input) {
    return runOfferWatch(input);
  },
};
