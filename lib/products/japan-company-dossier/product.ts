/**
 * 13号商品: Japan Company Dossier（日本の上場会社1社の「まとめ」）
 * 企画: 2026-12-22 Tarou「1で作る」（13号の案出しで推した「日本の会社まとめ」）。
 *   Bazaar で客がついている日本の店は「証券コードで1社を引く」形（他店で5人）だけで、出来事までまとめて返す店はなかった。
 *   店の日本の商品7つ（5号 大量保有・7号 IPO・8号 公開買付け・9号 自社株買い・10号 臨時報告書・11号 財務・12号 増資）を1回で返す。
 * データ: EDINET（金融庁、PDL1.0）。GitHub Actions（.github/workflows/dossier-data.yml）が1時間ごとに各商品のデータ用の枝を読み、
 *   各商品の本体を通して会社ごとにまとめ、枝 dossier-data の index.json と c/<EDINETコード>.json に書く。この商品はそれを読むだけ（Workers の CPU 制限のため）。
 * 届出に書かれた事実だけを返す。良い悪い・買う売るは言わない。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import type { Dossier, DossierIndexRow, DossierSection } from "./build";

const BASE = "https://raw.githubusercontent.com/Komainu/mint-check/dossier-data";
export const DOSSIER_INDEX_URL = `${BASE}/index.json`;
const STALE_MS = 12 * 3600_000;
const NOT_CHARGED = "You were not charged.";
const DISCLAIMER =
  "One-call summary of what Japanese listed companies filed on EDINET: key financials (annual and half-year reports), 5% large holding reports (30 days), share buyback progress, tender offers, share offerings and dilution (180 days), extraordinary reports (31 days) and IPO filings. Facts as filed; individuals among offering allottees are shown as \"individual\". Not investment advice.";
const price = () => process.env.DOSSIER_PRICE || "$0.03";

type DossierIndex = {
  version: 1;
  generatedAt: string;
  source: string;
  sources: Record<DossierSection, string | null>;
  count: number;
  companies: DossierIndexRow[];
};
type Loader = { index: () => Promise<DossierIndex>; company: (edinetCode: string) => Promise<Dossier | null> };

let cache: { at: number; data: DossierIndex } | null = null;
const defaultLoader: Loader = {
  async index() {
    if (cache && Date.now() - cache.at < 5 * 60_000) return cache.data;
    const res = await fetch(DOSSIER_INDEX_URL, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as DossierIndex;
    cache = { at: Date.now(), data };
    return data;
  },
  async company(e) {
    const res = await fetch(`${BASE}/c/${e}.json`, { signal: AbortSignal.timeout(8_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as Dossier;
  },
};
let loader: Loader = defaultLoader;
export function setDossierLoader(l: Loader | null) {
  loader = l ?? defaultLoader;
  cache = null;
}

const norm = (t: string) => t.normalize("NFKC").toLowerCase().replace(/株式会社|\(株\)|\s|,|\.|co(rporation)?|ltd|inc/g, "");

async function freshIndex(now: number): Promise<{ ok: true; data: DossierIndex } | { ok: false; result: ProductResult }> {
  let data: DossierIndex;
  try {
    data = await loader.index();
  } catch {
    return { ok: false, result: { status: 502, body: { error: `Company data could not be read. ${NOT_CHARGED}` } } };
  }
  if (!data.generatedAt || now - Date.parse(data.generatedAt) > STALE_MS) {
    return { ok: false, result: { status: 503, body: { error: `Company data is out of date (last update ${data.generatedAt || "unknown"}). ${NOT_CHARGED}` } } };
  }
  return { ok: true, data };
}

export async function runDossier(input: Record<string, string | null>, now = Date.now()): Promise<ProductResult> {
  const code = (input.code ?? "").trim().toUpperCase();
  const q = (input.q ?? "").trim();
  if (!code && !q) return { status: 400, body: { error: `Give code (4-character securities code, e.g. 7203, or EDINET code E12345) or q (company name). ${NOT_CHARGED}` } };
  if (code && !/^([0-9][0-9A-Z]{3}0?|E\d{5})$/.test(code)) {
    return { status: 400, body: { error: `code must be a 4-character securities code (e.g. 7203) or an EDINET code (E12345). ${NOT_CHARGED}` } };
  }
  if (!code && q.length < 2) return { status: 400, body: { error: `q must be at least 2 characters. ${NOT_CHARGED}` } };
  const f = await freshIndex(now);
  if (!f.ok) return f.result;
  const index = f.data;
  const meta = { updatedAt: index.generatedAt, sourcesUpdatedAt: index.sources, source: index.source, disclaimer: DISCLAIMER };
  if (code) {
    const c = code.startsWith("E") ? code.slice(0, 6) : code.slice(0, 4);
    const row = index.companies.find(r => r[0] === c || r[1] === c);
    if (!row) return { status: 404, body: { error: `No filings on record for ${input.code} (${index.count} companies covered). ${NOT_CHARGED}` } };
    let d: Dossier | null;
    try {
      d = await loader.company(row[0]);
    } catch {
      return { status: 502, body: { error: `Company data could not be read. ${NOT_CHARGED}` } };
    }
    if (!d) return { status: 404, body: { error: `No record for ${input.code}. ${NOT_CHARGED}` } };
    return { status: 200, body: { company: d.company, summary: d.summary, ...d.sections, unavailable: d.unavailable, ...meta } };
  }
  const nq = norm(q);
  const hits = index.companies.filter(r => norm(r[2]).includes(nq) || norm(r[3] ?? "").includes(nq)).slice(0, 20);
  if (!hits.length) return { status: 404, body: { error: `No company matching "${q}". ${NOT_CHARGED}` } };
  return {
    status: 200,
    body: {
      count: hits.length,
      companies: hits.map(r => ({ edinetCode: r[0], code: r[1], name: r[2], nameEn: r[3], sectionsWithFilings: r[4] })),
      hint: "Call again with ?code=<code> for the full dossier.",
      ...meta,
    },
  };
}

/** 無料の見本: 何社分あるかと、出来事の多い3社の件数だけ（中身は省く） */
export async function runDossierSample(paidUrl: string, now = Date.now()): Promise<ProductResult> {
  const f = await freshIndex(now);
  if (!f.ok) return { status: f.result.status, body: { error: String((f.result.body as { error: string }).error).replace(` ${NOT_CHARGED}`, "") } };
  const top = [...f.data.companies].sort((a, b) => b[4] - a[4] || a[0].localeCompare(b[0])).slice(0, 3);
  const examples = [];
  for (const r of top) {
    try {
      const d = await loader.company(r[0]);
      if (d) examples.push({ company: d.company, summary: d.summary });
    } catch {
      // 見本なので読めない会社は飛ばす
    }
  }
  return {
    status: 200,
    body: {
      sample: true,
      companies: f.data.count,
      withRecentFilings: f.data.companies.filter(r => r[4] > 0).length,
      mostActive: examples,
      fullData: {
        url: paidUrl,
        price: price(),
        what: "One Japanese listed company in one call: up to 5 years of key financials plus the latest half-year, 5% holder filings (30 days), share buyback programs and progress, tender offers, share offerings and dilution (180 days), extraordinary reports such as CEO changes and AGM votes (31 days) and IPO filings. By code or q.",
      },
      updatedAt: f.data.generatedAt,
      source: f.data.source,
    },
  };
}

export const japanCompanyDossier: Product = {
  slug: "japan-company-dossier",
  serviceName: "Japan Company Dossier",
  description:
    "Everything a Japanese listed company recently filed on EDINET, in one call: up to 5 years of key financials and the latest half-year, 5% holder filings (30 days), share buybacks and progress, tender offers, new shares/warrants and dilution % (180 days), extraordinary reports such as CEO changes, impairments and AGM votes (31 days), and IPO facts. ?code= (e.g. 7203) or ?q=name. English-keyed JSON, facts as filed, not investment advice. Source: EDINET (FSA), PDL1.0.",
  tags: ["japan", "equities", "edinet", "company-research", "due-diligence"],
  price,

  bazaar: {
    inputExample: { code: "7203" },
    inputSchema: {
      properties: {
        code: {
          type: "string",
          description: "4-character securities code (e.g. 7203) or EDINET code (E12345).",
          pattern: "^([0-9][0-9A-Za-z]{3}0?|[Ee][0-9]{5})$",
        },
        q: { type: "string", description: "Company name search (Japanese or English); returns matching codes." },
      },
    },
    outputExample: {
      company: { edinetCode: "E00000", secCode: "0000", name: "Example Co., Ltd.", nameEn: "EXAMPLE CO.,LTD." },
      summary: {
        latestAnnualPeriodEnd: "2026-03-31",
        largeHoldingFilings30d: 2,
        activeBuybackPrograms: 1,
        tenderOffers100d: 0,
        equityOfferings180d: 0,
        extraordinaryReports31d: 1,
        ipoFiling: false,
      },
      financials: { accountingStandard: "IFRS", annual: [{ periodEnd: "2026-03-31", values: { revenue: 50684952000000, netIncome: 3848098000000, roe: 10.1 } }] },
      largeHoldings: { summary: { filings: 2, increases: 1, decreases: 1 }, filings: [{ filer: { name: "Example Asset Management" }, totalRatioPct: 6.02, changePct: 1.01 }] },
      shareBuybacks: { programs: [{ status: "active", period: { from: "2026-11-06", to: "2027-04-30" }, progressPct: { amount: 34.5 } }] },
      tenderOffers: null,
      equityOfferings: null,
      corporateEvents: { count: 1, events: [{ type: "shareholder_meeting_result", filedAt: "2026-12-15 15:30" }] },
      ipo: null,
      unavailable: {},
      updatedAt: "2026-12-22T00:00:00.000Z",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        code: { type: "string", description: "Securities code (e.g. 7203) or EDINET code." },
        q: { type: "string", description: "Company name search; returns matching codes." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        company: { type: "object" },
        summary: { type: "object", description: "Counts of recent filings by kind and the latest fiscal year end." },
        financials: { type: ["object", "null"], description: "Up to 5 fiscal years of key figures and the latest half-year." },
        largeHoldings: { type: ["object", "null"], description: "5% rule filings in the last 30 days." },
        shareBuybacks: { type: ["object", "null"], description: "Buyback programs, progress and treasury shares." },
        tenderOffers: { type: ["object", "null"], description: "Tender offers for or by the company." },
        equityOfferings: { type: ["object", "null"], description: "New shares, treasury-share disposals and warrants with stated dilution % (180 days)." },
        corporateEvents: { type: ["object", "null"], description: "Extraordinary reports in the last 31 days." },
        ipo: { type: ["object", "null"], description: "IPO filing facts, if any." },
        unavailable: { type: "object", description: "Sections that could not be read at the last update, with the reason." },
        updatedAt: { type: "string" },
        source: { type: "string" },
      },
    },
  },

  async run(input) {
    return runDossier(input);
  },
};
