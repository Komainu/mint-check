/**
 * 13号 Japan Company Dossier のデータ作り（GitHub Actions の scripts/dossier-sync.ts から使う。店では使わない）。
 * 店の日本の商品7つ（5・7〜12号）の有料の本体を、そのまま証券コードごとに呼んで1社分にまとめる。
 * 中身の読み方・個人名の扱い・期間は各商品と同じになる（同じ関数を通すため）。
 */
import type { ProductResult } from "@/lib/shop/types";
import { runFinancials } from "@/lib/products/japan-company-financials/product";
import { runStakeWatch } from "@/lib/products/japan-large-holding-watch/product";
import { runBuybackWatch } from "@/lib/products/japan-share-buyback-watch/product";
import { runTenderWatch } from "@/lib/products/japan-tender-offer-watch/product";
import { runEventWatch } from "@/lib/products/japan-corporate-event-watch/product";
import { runOfferWatch } from "@/lib/products/japan-equity-offering-watch/product";
import { runIpoFacts } from "@/lib/products/japan-ipo-facts/product";

export const DOSSIER_SECTIONS = ["financials", "largeHoldings", "shareBuybacks", "tenderOffers", "equityOfferings", "corporateEvents", "ipo"] as const;
export type DossierSection = (typeof DOSSIER_SECTIONS)[number];

export type CompanyId = { edinetCode: string; secCode: string | null; name: string; nameEn: string | null };

/** 1つの区分の結果: 中身（null は「該当なし」）、または読めなかった理由 */
export type SectionResult = { ok: true; data: Record<string, unknown> | null; updatedAt: string | null } | { ok: false; error: string };

export type Dossier = {
  version: 1;
  generatedAt: string;
  company: CompanyId;
  summary: Record<string, string | number | boolean | null>;
  sections: Record<DossierSection, Record<string, unknown> | null>;
  unavailable: Partial<Record<DossierSection, string>>;
};

/** 商品の返事から、まとめに要らない共通の項目を外す */
const DROP = new Set(["updatedAt", "source", "disclaimer", "attribution", "checkedAt", "coverage", "hint", "filter"]);
function strip(body: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries((body ?? {}) as Record<string, unknown>)) if (!DROP.has(k)) out[k] = v;
  return out;
}

function toSection(r: ProductResult): SectionResult {
  const b = r.body as Record<string, unknown>;
  if (r.status === 200) return { ok: true, data: strip(b), updatedAt: typeof b.updatedAt === "string" ? b.updatedAt : typeof b.checkedAt === "string" ? b.checkedAt : null };
  if (r.status === 404) return { ok: true, data: null, updatedAt: null };
  return { ok: false, error: String(b?.error ?? `status ${r.status}`).replace(" You were not charged.", "") };
}

/**
 * 1社分の各区分を作る（code は EDINET コード。5号は証券コードでしか引けないので secCode を使う）。
 * 日付が変わった直後は今日の大量保有の一覧がまだ無いので、昨日までの30日で作る（untilLastListed）。
 */
export async function buildSections(c: CompanyId, now: number): Promise<Record<DossierSection, SectionResult>> {
  const e = c.edinetCode;
  const none: SectionResult = { ok: true, data: null, updatedAt: null };
  const [financials, largeHoldings, shareBuybacks, tenderOffers, equityOfferings, corporateEvents, ipo] = await Promise.all([
    runFinancials({ code: e }, now).then(toSection),
    c.secCode ? runStakeWatch({ code: c.secCode, days: "30", limit: "50" }, { now: () => now, untilLastListed: true }).then(toSection) : Promise.resolve(none),
    runBuybackWatch({ code: e }, now).then(toSection),
    runTenderWatch({ code: e }, now).then(toSection),
    runOfferWatch({ code: e }, now).then(toSection),
    runEventWatch({ code: e }, now).then(toSection),
    runIpoFacts({ code: e }, now).then(toSection),
  ]);
  // 5号は該当0件でも 200（件数0）を返すので、0件は「該当なし」にそろえる
  if (largeHoldings.ok && largeHoldings.data && ((largeHoldings.data.summary as { filings?: number } | undefined)?.filings ?? 0) === 0) {
    largeHoldings.data = null;
  }
  return { financials, largeHoldings, shareBuybacks, tenderOffers, equityOfferings, corporateEvents, ipo };
}

const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);

/** 区分の結果から1社分のまとめを作る */
export function assemble(c: CompanyId, s: Record<DossierSection, SectionResult>, generatedAt: string): Dossier {
  const sections = {} as Record<DossierSection, Record<string, unknown> | null>;
  const unavailable: Partial<Record<DossierSection, string>> = {};
  for (const k of DOSSIER_SECTIONS) {
    const r = s[k];
    if (r.ok) sections[k] = r.data;
    else {
      sections[k] = null;
      unavailable[k] = r.error;
    }
  }
  const fin = sections.financials as { annual?: { periodEnd?: string }[] } | null;
  const stake = sections.largeHoldings as { summary?: { filings?: number } } | null;
  const bb = sections.shareBuybacks as { programs?: { status?: string }[] } | null;
  const summary = {
    latestAnnualPeriodEnd: fin?.annual?.length ? (fin.annual[fin.annual.length - 1].periodEnd ?? null) : null,
    largeHoldingFilings30d: stake?.summary?.filings ?? 0,
    activeBuybackPrograms: (bb?.programs ?? []).filter(p => p.status === "active").length,
    tenderOffers100d: len(sections.tenderOffers?.tenderOffers),
    equityOfferings180d: len(sections.equityOfferings?.offerings),
    extraordinaryReports31d: len(sections.corporateEvents?.events),
    ipoFiling: sections.ipo != null,
  };
  return { version: 1, generatedAt, company: c, summary, sections, unavailable };
}

/** 一覧の1行: [EDINETコード, 証券コード, 社名, 英語名, 出来事のある区分の数] */
export type DossierIndexRow = [string, string | null, string, string | null, number];

export function indexRow(d: Dossier): DossierIndexRow {
  const events = DOSSIER_SECTIONS.filter(k => k !== "financials" && d.sections[k] != null).length;
  return [d.company.edinetCode, d.company.secCode, d.company.name, d.company.nameEn, events];
}
