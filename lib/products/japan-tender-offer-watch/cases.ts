/**
 * 8号 Japan Tender Offer Watch: 読んだ書類（DocFacts）を「1件の公開買付」ごとにまとめる。
 * 元の公開買付届出書（240）を1件の芯にして、訂正（250）・撤回（260）・報告書（270/280）・意見表明（290/300）をつなぐ。
 * 条件は一番新しい届出書か訂正届出書のもの（期間延長・価格引き上げは訂正で出る）。
 * 状況（open など）はここでは決めない。店が問い合わせのたびに日本時間の今日で決める（データが古くても状況はずれない）。
 */
import type { DocFacts, Opinion, Stance } from "./parse";

export type CompanyInfo = { secCode: string | null; name: string; nameEn?: string | null };

export interface TobCase {
  id: string;
  kind: "third-party" | "issuer";
  target: { name: string | null; nameEn: string | null; code: string | null; edinetCode: string | null };
  bidder: { name: string; nameEn: string | null; edinetCode: string | null };
  purpose: string;
  purposeJa: string | null;
  mbo: boolean;
  offer: {
    pricePerShareYen: number | null;
    originalPriceYen: number | null;
    priceRaised: boolean;
    period: { from: string | null; to: string | null; businessDays: number | null };
    periodExtended: boolean;
    minShares: number | null;
    maxShares: number | null;
    plannedShares: number | null;
    totalPurchaseYen: number | null;
    settlementDate: string | null;
    tenderAgent: string | null;
  };
  premium: { baseDate: string; baseCloseYen: number; premiumPct: number } | null;
  ownership: { beforePct: number | null; afterIfFullPct: number | null };
  targetOpinion: { supports: boolean | null; stance: Stance; source: "target-filing" | "offer-document"; filedAt: string | null } | null;
  result: { outcome: "succeeded" | "failed" | "completed"; tenderedShares: number | null; purchasedShares: number | null; ownershipAfterPct: number | null; reportedAt: string } | null;
  withdrawn: { at: string } | null;
  delistingExpected: boolean | null;
  filings: { docID: string; type: string; submittedAt: string; url: string }[];
  updatedAt: string;
}

const TYPE_NAME: Record<string, string> = {
  "240": "tender-offer-notice",
  "250": "amended-notice",
  "260": "withdrawal",
  "270": "tender-offer-report",
  "280": "amended-report",
  "290": "target-opinion",
  "300": "amended-target-opinion",
  "310": "answer-to-questions",
  "320": "amended-answer",
};

/** EDINET の書類の閲覧ページ（誰でも開ける公式ページ） */
export function docUrl(docID: string): string {
  return `https://disclosure2.edinet-fsa.go.jp/WZEK0040.aspx?${docID},,`;
}

/** 書類 → 元の届出書（240）の docID。たどれなければ一番上の親 */
export function rootOf(doc: DocFacts, byId: Map<string, DocFacts>): string {
  let cur = doc;
  for (let i = 0; i < 5; i++) {
    if (cur.kind === "notice" || !cur.parentDocID) return cur.docID;
    const p = byId.get(cur.parentDocID);
    if (!p) return cur.parentDocID;
    cur = p;
  }
  return cur.docID;
}

const byTime = (a: DocFacts, b: DocFacts) => a.submittedAt.localeCompare(b.submittedAt) || a.docID.localeCompare(b.docID);

export function buildCases(docs: DocFacts[], companies: Record<string, CompanyInfo>): TobCase[] {
  const byId = new Map(docs.map(d => [d.docID, d]));
  const groups = new Map<string, DocFacts[]>();
  for (const d of docs) {
    const r = rootOf(d, byId);
    const g = groups.get(r) ?? [];
    g.push(d);
    groups.set(r, g);
  }

  const out: TobCase[] = [];
  for (const [rootId, list] of groups) {
    const notice = byId.get(rootId);
    // 元の届出書が手元にない件（読み始める前に出た古い件）は、条件がわからないので載せない
    if (!notice || notice.kind !== "notice" || !notice.terms) continue;
    list.sort(byTime);
    const issuer = notice.ordinanceCode === "050";
    const termDocs = list.filter(d => (d.kind === "notice" || d.kind === "amendment") && d.terms);
    const latest = termDocs[termDocs.length - 1].terms!;
    const first = notice.terms;

    const targetEdinet = issuer ? notice.edinetCode : notice.subjectEdinetCode;
    const opinionDocs = list.filter(d => d.opinion && (d.kind === "opinion" || d.kind === "opinion-amendment"));
    const lastOpinionDoc = opinionDocs[opinionDocs.length - 1];
    const co = targetEdinet ? companies[targetEdinet] : undefined;

    let targetOpinion: TobCase["targetOpinion"] = null;
    if (!issuer) {
      if (lastOpinionDoc) targetOpinion = { ...(lastOpinionDoc.opinion as Opinion), source: "target-filing", filedAt: lastOpinionDoc.submittedAt };
      else if (latest.opinion) targetOpinion = { ...latest.opinion, source: "offer-document", filedAt: null };
    }

    const resultDocs = list.filter(d => d.result);
    const res = resultDocs[resultDocs.length - 1];
    const wd = list.find(d => d.kind === "withdrawal");
    const premiumSrc = [...termDocs].reverse().find(d => d.terms?.premium)?.terms?.premium ?? null;

    out.push({
      id: rootId,
      kind: issuer ? "issuer" : "third-party",
      target: {
        name: latest.targetName ?? co?.name ?? (issuer ? notice.filerName : lastOpinionDoc?.filerName ?? null),
        nameEn: (issuer ? notice.filerNameEn : lastOpinionDoc?.filerNameEn) ?? co?.nameEn ?? null,
        code: (issuer ? notice.secCode : null) ?? lastOpinionDoc?.secCode ?? co?.secCode ?? null,
        edinetCode: targetEdinet,
      },
      bidder: { name: notice.filerName, nameEn: notice.filerNameEn, edinetCode: notice.edinetCode },
      purpose: latest.purpose,
      purposeJa: latest.purposeJa,
      mbo: latest.mbo || first.mbo,
      offer: {
        pricePerShareYen: latest.pricePerShareYen,
        originalPriceYen: first.pricePerShareYen,
        priceRaised: latest.pricePerShareYen != null && first.pricePerShareYen != null && latest.pricePerShareYen > first.pricePerShareYen,
        period: latest.period,
        periodExtended: !!(latest.period.to && first.period.to && latest.period.to > first.period.to),
        minShares: latest.minShares,
        maxShares: latest.maxShares,
        plannedShares: latest.plannedShares,
        totalPurchaseYen: latest.totalPurchaseYen,
        settlementDate: latest.settlementDate,
        tenderAgent: latest.tenderAgent,
      },
      premium: premiumSrc,
      ownership: { beforePct: latest.ownershipBeforePct, afterIfFullPct: latest.ownershipAfterIfFullPct },
      targetOpinion,
      result: res?.result ? { ...res.result, reportedAt: res.submittedAt } : null,
      withdrawn: wd ? { at: wd.submittedAt } : null,
      delistingExpected: latest.delistingExpected ?? first.delistingExpected,
      filings: list.map(d => ({ docID: d.docID, type: TYPE_NAME[d.docTypeCode] ?? d.docTypeCode, submittedAt: d.submittedAt, url: docUrl(d.docID) })),
      updatedAt: list[list.length - 1].submittedAt,
    });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export type TobStatus = "open" | "ended-awaiting-result" | "succeeded" | "failed" | "completed" | "withdrawn";

/** 状況は問い合わせのときの日本時間の日付で決める */
export function statusOf(c: TobCase, todayJst: string): TobStatus {
  if (c.withdrawn) return "withdrawn";
  if (c.result) return c.result.outcome;
  if (c.offer.period.to && c.offer.period.to >= todayJst) return "open";
  return "ended-awaiting-result";
}

export function todayJst(now = Date.now()): string {
  return new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
}

/** 期間の残り営業日ではなく暦日（土日祝の判定はしない。正確な営業日は書類の値を見る） */
export function daysLeft(c: TobCase, today: string): number | null {
  if (!c.offer.period.to) return null;
  return Math.round((Date.parse(c.offer.period.to) - Date.parse(today)) / 86_400_000);
}
