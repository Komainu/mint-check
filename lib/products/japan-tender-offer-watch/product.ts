/**
 * 8号商品: Japan Tender Offer Watch（日本の公開買付＝TOB の事実）
 * 企画: 2026-12-15、運営者の「次の商品の作成に取り掛かって」（週2本以上の方針）を受けて作成。
 * Bazaar では日本の開示データの店に実際の客がいるが、公開買付だけを整理して返す店はなかった。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 *
 * データ: 金融庁 EDINET API v2（PDL1.0。出典と加工の表示を返事に入れる）。
 * GitHub Actions（.github/workflows/tob-data.yml、1時間ごと、Secrets の EDINET_API_KEY）が書類を読み、
 * 枝 tob-data の tob.json に書く。この商品はその JSON を読むだけ（Workers の CPU 制限のため。5号・7号と同じ作り）。
 * 記録が読めない・止まっているときは 502/503、見つからないときは 404（いずれも課金なし）。
 * 評価や「応募すべきか」は返さない。書類に書かれた事実だけ。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import { daysLeft, statusOf, todayJst, type TobCase, type TobStatus } from "./cases";
import { loadTobData, type TobData } from "./data";

const NOT_CHARGED = "You were not charged.";
const STALE_MS = 6 * 3600_000;
const price = () => process.env.TOB_WATCH_PRICE || "$0.01";
const DISCLAIMER =
  "Facts read from public tender offer filings. No rating and no advice on whether to tender; check the linked filings before acting. Status is computed in Japan time from the offer period and filed reports.";

type Query = { code: string | null; q: string | null; status: "open" | "recent" | "all"; kind: "all" | "third-party" | "issuer"; days: number; limit: number };

function intIn(v: string | null | undefined, min: number, max: number, def: number): number | null {
  if (v == null || v.trim() === "") return def;
  if (!/^\d+$/.test(v.trim())) return null;
  const n = Number(v);
  return n >= min && n <= max ? n : null;
}

export function parseTobQuery(input: Record<string, string | null>): Query | { error: string } {
  const code = (input.code ?? "").trim().toUpperCase() || null;
  if (code && !/^([0-9][0-9A-Z]{3}0?|E\d{5})$/.test(code)) return { error: "code must be a 4-character securities code (e.g. 9632 or 130A) or an EDINET code (E12345)." };
  const q = (input.q ?? "").trim() || null;
  if (q && q.length > 60) return { error: "q must be 60 characters or fewer." };
  const st = (input.status ?? "").trim().toLowerCase() || (code || q ? "all" : "open");
  if (!["open", "recent", "all"].includes(st)) return { error: "status must be open, recent or all." };
  const kind = (input.kind ?? "").trim().toLowerCase() || "all";
  if (!["all", "third-party", "issuer"].includes(kind)) return { error: "kind must be all, third-party or issuer." };
  const days = intIn(input.days, 1, 90, 30);
  if (days == null) return { error: "days must be a whole number from 1 to 90." };
  const limit = intIn(input.limit, 1, 50, 20);
  if (limit == null) return { error: "limit must be a whole number from 1 to 50." };
  return { code: code ? code.slice(0, code.startsWith("E") ? 6 : 4) : null, q, status: st as Query["status"], kind: kind as Query["kind"], days, limit };
}

const normName = (t: string) => t.normalize("NFKC").toLowerCase().replace(/株式会社|合同会社|有限会社|inc\.?|co\.,?\s*ltd\.?|corporation|[\s・.,]/g, "");

function matches(c: TobCase, q: Query): boolean {
  if (q.kind !== "all" && c.kind !== q.kind) return false;
  if (q.code) {
    const ids = [c.target.code, c.target.edinetCode, c.bidder.edinetCode].map(x => (x ?? "").toUpperCase());
    if (!ids.includes(q.code)) return false;
  }
  if (q.q) {
    const k = normName(q.q);
    const names = [c.target.name, c.target.nameEn, c.bidder.name, c.bidder.nameEn].filter(Boolean).map(n => normName(n!));
    if (!names.some(n => n.includes(k))) return false;
  }
  return true;
}

/** 返事の1件。記録に、問い合わせ時点の状況と残り日数を足す */
function present(c: TobCase, today: string) {
  const status = statusOf(c, today);
  return { status, daysLeftInPeriod: status === "open" ? daysLeft(c, today) : null, ...c };
}

function checkData(data: TobData, now: number): ProductResult | null {
  if (!data.generatedAt || now - Date.parse(data.generatedAt) > STALE_MS) {
    return { status: 503, body: { error: `Tender offer data is out of date (last update ${data.generatedAt || "unknown"}). ${NOT_CHARGED}` } };
  }
  if (!Array.isArray(data.cases) || data.cases.length === 0) return { status: 503, body: { error: `Tender offer data is still being built. ${NOT_CHARGED}` } };
  return null;
}

export async function runTobWatch(input: Record<string, string | null>, now = Date.now()): Promise<ProductResult> {
  const q = parseTobQuery(input);
  if ("error" in q) return { status: 400, body: { error: `${q.error} ${NOT_CHARGED}` } };
  let data: TobData;
  try {
    data = await loadTobData();
  } catch {
    return { status: 502, body: { error: `Tender offer data could not be read. ${NOT_CHARGED}` } };
  }
  const bad = checkData(data, now);
  if (bad) return bad;

  const today = todayJst(now);
  const since = todayJst(now - q.days * 86_400_000);
  const hits = data.cases
    .filter(c => matches(c, q))
    .filter(c => {
      if (q.status === "open") return statusOf(c, today) === "open";
      if (q.status === "recent") return c.updatedAt.slice(0, 10) >= since;
      return true;
    });
  if (!hits.length && (q.code || q.q)) {
    return { status: 404, body: { error: `No tender offer found for ${q.code ?? q.q} (status=${q.status}) since ${data.coverageFrom ?? "the start of the record"}. ${NOT_CHARGED}` } };
  }
  if (q.status === "open") hits.sort((a, b) => (a.offer.period.to ?? "9999").localeCompare(b.offer.period.to ?? "9999"));
  const list = hits.slice(0, q.limit).map(c => present(c, today));
  return {
    status: 200,
    body: {
      checkedAt: new Date(now).toISOString(),
      today,
      filter: q,
      count: hits.length,
      returned: list.length,
      tenderOffers: list,
      updatedAt: data.generatedAt,
      coverageFrom: data.coverageFrom ?? null,
      source: data.source,
      disclaimer: DISCLAIMER,
    },
  };
}

/** 無料の見本: 受付中で期限の近い3件（短い形）と件数 */
export async function runTobSample(paidUrl: string, now = Date.now()): Promise<ProductResult> {
  let data: TobData;
  try {
    data = await loadTobData();
  } catch {
    return { status: 503, body: { error: "Tender offer data could not be read." } };
  }
  const bad = checkData(data, now);
  if (bad) return { status: bad.status, body: { error: (bad.body as { error: string }).error.replace(` ${NOT_CHARGED}`, "") } };
  const today = todayJst(now);
  const since = todayJst(now - 30 * 86_400_000);
  const counted: Record<TobStatus, number> = { open: 0, "ended-awaiting-result": 0, succeeded: 0, failed: 0, completed: 0, withdrawn: 0 };
  for (const c of data.cases) {
    const s = statusOf(c, today);
    if (s === "open" || s === "ended-awaiting-result" || c.updatedAt.slice(0, 10) >= since) counted[s]++;
  }
  const open = data.cases
    .filter(c => statusOf(c, today) === "open")
    .sort((a, b) => (a.offer.period.to ?? "9999").localeCompare(b.offer.period.to ?? "9999"))
    .slice(0, 3)
    .map(c => ({
      target: c.target,
      bidder: c.bidder.nameEn ?? c.bidder.name,
      kind: c.kind,
      purpose: c.purpose,
      pricePerShareYen: c.offer.pricePerShareYen,
      periodEnds: c.offer.period.to,
      daysLeftInPeriod: daysLeft(c, today),
      premiumPct: c.premium?.premiumPct ?? null,
      targetStance: c.targetOpinion?.stance ?? null,
    }));
  return {
    status: 200,
    body: {
      sample: true,
      today,
      counts: { openNow: counted.open, endedAwaitingResult: counted["ended-awaiting-result"], resultsLast30Days: { succeeded: counted.succeeded, failed: counted.failed, buybacksCompleted: counted.completed, withdrawn: counted.withdrawn } },
      openEndingSoonest: open,
      fullData: { url: paidUrl, price: price(), what: "Every case with offer terms, min/max shares, premium, ownership, target board opinion, result and filing links. Filter by code, q, status, kind, days." },
      updatedAt: data.generatedAt,
      source: data.source,
      disclaimer: DISCLAIMER,
    },
  };
}

export const japanTenderOfferWatch: Product = {
  slug: "japan-tender-offer-watch",
  serviceName: "Japan Tender Offer Watch",
  description:
    "Japanese tender offers (TOBs) from EDINET filings, in English-keyed JSON: target and securities code, bidder, purpose (take-private, MBO, subsidiary, buyback), price per share and any raise, offer period and extensions, min/max shares, premium over the pre-announcement close, the target board's opinion, result and filing links. Default: offers open now; filter by code, name, status or days. Free sample at /sample. Facts only, not advice. Source: EDINET (FSA), PDL1.0.",
  tags: ["japan", "tender-offer", "m-and-a", "edinet", "equities"],
  price,

  bazaar: {
    inputExample: { status: "open" },
    inputSchema: {
      properties: {
        code: {
          type: "string",
          description: "Optional. Target's 4-character securities code (e.g. 9632 or 130A), or an EDINET code (E12345) of the target or bidder.",
          pattern: "^([0-9][0-9A-Za-z]{3}0?|[Ee][0-9]{5})$",
        },
        q: { type: "string", description: "Optional. Part of the target or bidder name, in Japanese or English (e.g. スバル興業)." },
        status: { type: "string", enum: ["open", "recent", "all"], description: "open = offer period running now (default without code/q); recent = any filing in the last `days`; all = everything on record (default with code/q)." },
        kind: { type: "string", enum: ["all", "third-party", "issuer"], description: "third-party = bid for another company; issuer = company buying back its own shares (default all)." },
        days: { type: "integer", minimum: 1, maximum: 90, description: "Window for status=recent, in Japan time (default 30)." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "How many cases to return (default 20)." },
      },
    },
    outputExample: {
      checkedAt: "2026-12-15T12:00:00.000Z",
      today: "2026-12-15",
      count: 1,
      tenderOffers: [
        {
          status: "open",
          daysLeftInPeriod: 49,
          id: "S100XXXX",
          kind: "third-party",
          target: { name: "Example Kogyo Co., Ltd.", nameEn: null, code: "1234", edinetCode: "E00000" },
          bidder: { name: "Example Holdings Inc.", nameEn: null, edinetCode: "E11111" },
          purpose: "wholly-owned-subsidiary",
          mbo: false,
          offer: {
            pricePerShareYen: 7824,
            originalPriceYen: 7824,
            priceRaised: false,
            period: { from: "2026-12-11", to: "2027-02-02", businessDays: 33 },
            periodExtended: false,
            minShares: 1796000,
            maxShares: null,
            settlementDate: "2027-02-09",
          },
          premium: { baseDate: "2026-12-09", baseCloseYen: 5890, premiumPct: 32.84 },
          ownership: { beforePct: 53.02, afterIfFullPct: 100 },
          targetOpinion: { supports: true, stance: "recommend", source: "target-filing", filedAt: "2026-12-11 16:08" },
          result: null,
          withdrawn: null,
          filings: [{ docID: "S100XXXX", type: "tender-offer-notice", submittedAt: "2026-12-11 15:30", url: "https://disclosure2.edinet-fsa.go.jp/WZEK0040.aspx?S100XXXX,," }],
        },
      ],
      updatedAt: "2026-12-15T11:12:00.000Z",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        code: { type: "string", description: "Optional target securities code, or target/bidder EDINET code." },
        q: { type: "string", description: "Optional target or bidder name search." },
        status: { type: "string", description: "open (default), recent or all." },
        kind: { type: "string", description: "all (default), third-party or issuer." },
        days: { type: "integer", description: "Window for status=recent (1-90, default 30)." },
        limit: { type: "integer", description: "Max cases (1-50, default 20)." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        tenderOffers: { type: "array", items: { type: "object" }, description: "Cases with status, offer terms, premium, ownership, target opinion, result and filing links." },
        count: { type: "integer", description: "Matching cases before the limit." },
        updatedAt: { type: "string" },
        coverageFrom: { type: "string", description: "Earliest filing date on record." },
        source: { type: "string" },
        disclaimer: { type: "string" },
      },
    },
  },

  async run(input) {
    return runTobWatch(input);
  },
};
