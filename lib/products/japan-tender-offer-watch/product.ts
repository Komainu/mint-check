/**
 * 8号商品: Japan Tender Offer Watch（日本の公開買付け＝TOB の事実）
 * 企画: 2026-12-15 Tarou「新しい商品の作成に取り掛かって」。日本株の店の3つ目（5号 大量保有・7号 IPO に続く）。
 * データ: EDINET（金融庁、PDL1.0）。GitHub Actions（.github/workflows/tob-data.yml）が1時間ごとに公開買付けの書類を読み、
 *   枝 tob-data の tob.json に書く。この商品はその JSON を読むだけ（Workers の CPU 制限のため）。
 * 「応募すべきか」などの判断はしない（投資助言にしない）。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import type { TenderOffer } from "./parse";

export const TOB_DATA_URL = "https://raw.githubusercontent.com/Komainu/mint-check/tob-data/tob.json";
const STALE_MS = 12 * 3600_000;
const NOT_CHARGED = "You were not charged.";

type TobData = { version: 1; generatedAt: string; source: string; tenders: Record<string, TenderOffer> };
type Loader = () => Promise<TobData>;

let cache: { at: number; data: TobData } | null = null;
const defaultLoader: Loader = async () => {
  if (cache && Date.now() - cache.at < 5 * 60_000) return cache.data;
  const res = await fetch(TOB_DATA_URL, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as TobData;
  cache = { at: Date.now(), data };
  return data;
};
let loader: Loader = defaultLoader;
export function setTobLoader(l: Loader | null) {
  loader = l ?? defaultLoader;
  cache = null;
}

/** 買い手に返す形（内部の記録 parsed は外す） */
function publicView(t: TenderOffer) {
  const { parsed: _parsed, ...rest } = t;
  return rest;
}
function brief(t: TenderOffer) {
  return {
    id: t.id,
    kind: t.kind,
    target: t.target,
    offeror: t.offeror.name,
    status: t.status,
    purpose: t.purpose,
    mbo: t.mbo,
    period: t.period,
    priceYen: t.priceYen,
    priceRaised: t.priceRaised,
    premiumPct: t.premium?.pct ?? null,
    targetOpinion: t.targetOpinion.stance,
    outcome: t.result?.outcome ?? null,
  };
}

const STATUSES = ["open", "closed_awaiting_result", "succeeded", "failed", "completed", "withdrawn"];
const KINDS = ["third-party", "issuer"];
const DISCLAIMER =
  "Facts read from public tender offer filings (third-party bids and issuer buybacks). Not investment advice; nothing here says whether to tender.";

export async function runTenderWatch(input: Record<string, string | null>, now = Date.now()) {
  const code = (input.code ?? "").trim();
  const q = (input.q ?? "").trim();
  const status = (input.status ?? "").trim();
  const kind = (input.kind ?? "").trim();
  if (code && !/^([0-9][0-9A-Z]{3}0?|E\d{5})$/i.test(code)) {
    return { status: 400, body: { error: `code must be the target's 4-character securities code (e.g. 7203) or an EDINET code (E12345). ${NOT_CHARGED}` } };
  }
  if (status && !STATUSES.includes(status)) {
    return { status: 400, body: { error: `status must be one of ${STATUSES.join(", ")}. ${NOT_CHARGED}` } };
  }
  if (kind && !KINDS.includes(kind)) {
    return { status: 400, body: { error: `kind must be third-party or issuer. ${NOT_CHARGED}` } };
  }
  let data: TobData;
  try {
    data = await loader();
  } catch {
    return { status: 502, body: { error: `Tender offer data could not be read. ${NOT_CHARGED}` } };
  }
  if (!data.generatedAt || now - Date.parse(data.generatedAt) > STALE_MS) {
    return { status: 503, body: { error: `Tender offer data is out of date (last update ${data.generatedAt || "unknown"}). ${NOT_CHARGED}` } };
  }
  const all = Object.values(data.tenders).filter(t => !kind || t.kind === kind);
  const meta = {
    updatedAt: data.generatedAt,
    source: data.source,
    disclaimer: DISCLAIMER,
  };
  if (code) {
    const c = code.toUpperCase().slice(0, code.toUpperCase().startsWith("E") ? 6 : 4);
    const hits = all.filter(t => t.target.edinetCode.toUpperCase() === c || (t.target.secCode ?? "").toUpperCase() === c || t.offeror.edinetCode.toUpperCase() === c);
    if (!hits.length) return { status: 404, body: { error: `No tender offer filing for ${code} in the last ~100 days. ${NOT_CHARGED}` } };
    return { status: 200, body: { count: hits.length, tenderOffers: hits.map(publicView), ...meta } };
  }
  const norm = (t: string) => t.normalize("NFKC").toLowerCase().replace(/株式会社|\s/g, "");
  const recent = new Date(now - 14 * 86_400_000).toISOString().slice(0, 10);
  const list = all
    .filter(t => {
      if (q) return norm(t.target.name).includes(norm(q)) || norm(t.offeror.name).includes(norm(q)) || norm(t.target.nameEn ?? "").includes(norm(q));
      if (status) return t.status === status;
      return t.status === "open" || t.status === "closed_awaiting_result" || (t.period.to ?? "") >= recent;
    })
    .sort((a, b) => (a.period.to ?? "9999").localeCompare(b.period.to ?? "9999"))
    .map(brief);
  return { status: 200, body: { count: list.length, tenderOffers: list, hint: "Call again with ?code=<target securities code> for the full record.", ...meta } };
}

/** 無料の見本: 受付中で期限の近い3件（短い形）と、状態ごとの件数。支払いは不要 */
export async function runTenderSample(paidUrl: string, now = Date.now()): Promise<ProductResult> {
  let data: TobData;
  try {
    data = await loader();
  } catch {
    return { status: 503, body: { error: "Tender offer data could not be read." } };
  }
  if (!data.generatedAt || now - Date.parse(data.generatedAt) > STALE_MS) {
    return { status: 503, body: { error: `Tender offer data is out of date (last update ${data.generatedAt || "unknown"}).` } };
  }
  const all = Object.values(data.tenders);
  const counts: Record<string, number> = {};
  for (const t of all) counts[t.status] = (counts[t.status] ?? 0) + 1;
  const openSoonest = all
    .filter(t => t.status === "open")
    .sort((a, b) => (a.period.to ?? "9999").localeCompare(b.period.to ?? "9999"))
    .slice(0, 3)
    .map(brief);
  return {
    status: 200,
    body: {
      sample: true,
      counts,
      openEndingSoonest: openSoonest,
      fullData: { url: paidUrl, price: price(), what: "Every tender offer on record with price history, shares, premium, ownership, board stance, result and filings. Filter by code, q, status or kind." },
      updatedAt: data.generatedAt,
      source: data.source,
      disclaimer: DISCLAIMER,
    },
  };
}

const price = () => process.env.TOB_WATCH_PRICE || "$0.02";

export const japanTenderOfferWatch: Product = {
  slug: "japan-tender-offer-watch",
  serviceName: "Japan Tender Offer Watch",
  description:
    "Japanese tender offers (TOB) from the official EDINET filings, in English-keyed JSON: target and bidder, purpose (take-private, MBO, subsidiary, own-share buyback), period and extensions, offer price and whether it was raised, premium to the pre-announcement close, min/max shares, ownership after, the target board's stance, and the result. No input = open and recent bids; filter by code, q, status or kind. Free sample at /sample. Facts only, not advice. Source: EDINET (FSA), PDL1.0.",
  tags: ["japan", "tender-offer", "m-and-a", "equities", "edinet"],
  price,

  bazaar: {
    inputExample: { code: "9603" },
    inputSchema: {
      properties: {
        code: {
          type: "string",
          description: "Optional. Target's 4-character securities code (e.g. 9603) or an EDINET code (E12345).",
          pattern: "^([0-9][0-9A-Za-z]{3}0?|[Ee][0-9]{5})$",
        },
        q: { type: "string", description: "Optional. Target or bidder name search (Japanese or English)." },
        status: { type: "string", enum: STATUSES, description: "Optional. Filter the list by status (completed = issuer buyback settled)." },
        kind: { type: "string", enum: KINDS, description: "Optional. third-party = bid for another company; issuer = company buying back its own shares." },
      },
    },
    outputExample: {
      id: "S100ZNBL",
      kind: "third-party",
      target: { name: "スバル興業株式会社", nameEn: "SUBARU ENTERPRISE CO.,LTD.", edinetCode: "E04599", secCode: "9632" },
      offeror: { name: "前田道路株式会社", edinetCode: "E00061" },
      status: "open",
      purpose: "完全子会社化",
      mbo: false,
      period: { from: "2026-12-11", to: "2027-02-02", businessDays: 33 },
      priceYen: 7824,
      priceRaised: false,
      premium: { baseDate: "2026-12-09", closeYen: 5890, pct: 32.84, avg1mPct: 38.36, avg3mPct: 56.54, avg6mPct: 82.68 },
      shares: { planned: 6097349, minimum: 1796000, maximum: null },
      ownershipAfterPct: 100,
      targetOpinion: { stance: "support_and_recommend", from: "opinion_report" },
      updatedAt: "2026-12-15T12:00:00.000Z",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        code: { type: "string", description: "Optional target securities code or EDINET code." },
        q: { type: "string", description: "Optional target or bidder name search." },
        status: { type: "string", description: "Optional status filter: open, closed_awaiting_result, succeeded, failed, completed, withdrawn." },
        kind: { type: "string", description: "Optional: third-party or issuer." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        tenderOffers: { type: "array", items: { type: "object" }, description: "Tender offers with target, bidder, period, price, premium, shares, board stance and result." },
        updatedAt: { type: "string" },
        source: { type: "string" },
      },
    },
  },

  async run(input) {
    return runTenderWatch(input);
  },
};
