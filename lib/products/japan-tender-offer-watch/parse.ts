/**
 * 8号商品 Japan Tender Offer Watch の読み取り部分（外に接続しない純粋な関数）。
 * EDINET の公開買付届出書（とその訂正）、意見表明報告書、公開買付報告書の XBRL→CSV から、事実だけを取り出す。
 * 「応募すべきか」などの判断はしない（投資助言にしない）。
 */
import { normalize, textOf, type XbrlRow } from "../japan-ipo-facts/parse";

export type { XbrlRow };

export interface TenderTerms {
  offeror: string | null;
  target: string | null;
  /** 公開買付けの目的（例: 完全子会社化、非公開化、連結子会社化） */
  purpose: string | null;
  /** 届出書が MBO（経営陣による買収）と書いているか */
  mbo: boolean;
  period: { from: string | null; to: string | null; businessDays: number | null };
  /** 普通株式1株あたりの買付価格（円） */
  priceYen: number | null;
  shares: { planned: number | null; minimum: number | null; maximum: number | null };
  /** 買付予定の議決権が総議決権に占める割合 % */
  plannedVotingPct: number | null;
  /** 買付け後の所有割合（上限まで買えた場合）% */
  ownershipAfterPct: number | null;
  purchaseAmountYen: number | null;
  settlementDate: string | null;
  /** 概要欄に書かれた対象者の意見（原文の要約） */
  targetOpinionText: string | null;
  premium: Premium | null;
}

export interface Premium {
  /** 基準日（公表日の前営業日） */
  baseDate: string;
  closeYen: number;
  pct: number;
  avg1mPct: number | null;
  avg3mPct: number | null;
  avg6mPct: number | null;
}

export type Opinion = "support_and_recommend" | "support_leave_to_holders" | "neutral" | "oppose" | "reserved" | "unknown";

export interface TenderResult {
  /** completed = 自社株の公開買付けの決済（成立・不成立の条件がない） */
  outcome: "succeeded" | "failed" | "completed" | "unknown";
  tenderedShares: number | null;
  acquiredShares: number | null;
  ownershipAfterPct: number | null;
}

const NUM = String.raw`\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?`;
const toNum = (s: string | undefined | null): number | null => {
  if (s == null) return null;
  const n = Number(String(s).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};
const jpDate = (s: string | undefined | null): string | null => {
  if (!s) return null;
  const m = /(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/.exec(s);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
};
/** 割合の要素は 0.4725 のような小数。% にして小数2桁 */
const ratioPct = (s: string | null): number | null => {
  const n = toNum(s);
  return n == null ? null : Math.round(n * 10000) / 100;
};
/** 「株数(株)」の並びから数字を読む。「―」「－」「-」は null */
function cells(text: string, after: RegExp, count: number): (number | null)[] {
  const m = after.exec(text);
  if (!m) return Array(count).fill(null);
  const rest = text.slice(m.index + m[0].length);
  const re = new RegExp(`\\s*(?:(${NUM})|[―－\\-—])\\s*(?:\\(株\\))?`, "y");
  const out: (number | null)[] = [];
  let pos = 0;
  for (let i = 0; i < count; i++) {
    re.lastIndex = pos;
    const x = re.exec(rest);
    if (!x) break;
    out.push(x[1] ? toNum(x[1]) : null);
    pos = re.lastIndex;
  }
  while (out.length < count) out.push(null);
  return out;
}

/** 本文から、最終の買付価格についての「公表日の前営業日」基準のプレミアムを読む */
export function findPremium(text: string, priceYen: number | null): Premium | null {
  if (!text || priceYen == null) return null;
  const priceStr = priceYen.toLocaleString("en-US") + "円";
  const re = new RegExp(String.raw`公表日の前営業日である(\d{4}年\s*\d{1,2}月\s*\d{1,2}日)[^。]{0,160}?終値\s*(${NUM})円に対して[、,]?\s*(${NUM})%`, "g");
  let best: RegExpExecArray | null = null;
  for (let m: RegExpExecArray | null; (m = re.exec(text)); ) {
    const before = text.slice(Math.max(0, m.index - 700), m.index);
    if (before.includes(priceStr)) best = m;
  }
  if (!best) return null;
  const tail = text.slice(best.index + best[0].length, best.index + best[0].length + 700).split(/。|届出日の前営業日|提出日の前営業日/)[0];
  const avg = (mo: number) => {
    const m = new RegExp(String.raw`(?:過去|直近)${mo}[ヶかカケヵ箇]月間?の終値[^。]{0,12}?(${NUM})円に対して[、,]?\s*(${NUM})%`).exec(tail);
    return m ? toNum(m[2]) : null;
  };
  return { baseDate: jpDate(best[1])!, closeYen: toNum(best[2])!, pct: toNum(best[3])!, avg1mPct: avg(1), avg3mPct: avg(3), avg6mPct: avg(6) };
}

const pct = (s: string) => s.replace(/％/g, "%");

/** 1株（投資法人は1口）あたりの価格。最初に出てくるもの（普通株式・投資口） */
const PRICE = /(?:普通株式|投資口)?\s*1(?:株|口)につき[、,]?\s*金?\s*(\d{1,3}(?:,\d{3})*|\d+)\s*円/;

/** 公開買付届出書（または訂正届出書に添付された最新の届出書）を読む。issuer = 自社株の公開買付け（府令050、CSV は jptoi） */
export function parseTerms(rows: XbrlRow[], issuer = false): TenderTerms {
  const t = (n: string) => {
    const v = textOf(rows, n);
    return v == null ? null : pct(v);
  };
  const overview = t("OverviewOfPurchaseEtcTextBlock") ?? "";
  const periodText = t("PeriodOfPurchaseEtcTextBlock") ?? overview;
  const priceText = t("PriceOfPurchaseEtcTextBlock") ?? overview;
  const sharesText = t("NumberOfShareCertificatesEtcIntendedToPurchaseTextBlock") ?? t("NumberOfListedShareCertificatesEtcIntendedToPurchaseTextBlock") ?? "";
  const fundText = t("FundEtcForPurchaseEtcTextBlock") ?? t("FundForPurchaseEtcTextBlock") ?? "";
  const purposes = t("PurposesOfPurchaseEtcTextBlock") ?? "";

  const purpose = issuer ? "自己株式の取得" : (/公開買付けの目的\s*(.+?)\s*買付け等の期間/.exec(overview)?.[1]?.trim() ?? null);
  const period = /(\d{4}年\s*\d{1,2}月\s*\d{1,2}日)[^0-9]{0,12}?から\s*(\d{4}年\s*\d{1,2}月\s*\d{1,2}日)[^0-9]{0,12}?まで\s*\((\d+)営業日\)/.exec(periodText);
  const price = PRICE.exec(priceText) ?? PRICE.exec(overview);
  const priceYen = toNum(price?.[1]);
  // 他社の公開買付けは「買付予定数・下限・上限」、自社株は「買付予定数・超過予定数・計」の表（自社株は予定数が上限）
  const [planned, second, third] = cells(sharesText, /普通株式|投資口/, 3);
  const minimum = issuer ? null : second;
  const maximum = issuer ? planned : third;
  const amount = new RegExp(`買付代金\\s*\\(円\\)\\s*\\(a\\)\\s*(${NUM})`, "i").exec(fundText.replace(/[ａ]/g, "a"));
  const opinion = /対象者の意見\s*(.+?)(?:\s*\(注\d*\)|$)/.exec(overview)?.[1]?.trim() ?? null;
  const settle = t("DateOfCommencementOfSettlementTextBlock");
  const target = (t("NameOfSubjectCompanyTextBlock") ?? "").replace(/^\d*【対象者名】|^\(\d\)【対象者名】/, "").trim() || null;

  return {
    offeror: t("FullNameOrNameOfFilerOfNotificationCoverPage"),
    target,
    purpose,
    mbo: !issuer && /マネジメント・バイアウト|MBO|ＭＢＯ/.test(overview + " " + purposes.slice(0, 3000)),
    period: { from: jpDate(period?.[1]), to: jpDate(period?.[2]), businessDays: toNum(period?.[3]) },
    priceYen,
    shares: { planned, minimum, maximum },
    plannedVotingPct: ratioPct(textOf(rows, "RatioOfNumberOfVotingRightsRepresentedByShareCertificatesEtcToBePurchasedAmongNumberOfVotingRightsOwnedByAllShareholdersEtcOfSubjectCompany")),
    ownershipAfterPct: ratioPct(textOf(rows, "HoldingRatioOfShareCertificatesEtcAfterPurchaseEtc")),
    purchaseAmountYen: toNum(amount?.[1]),
    settlementDate: jpDate(settle),
    targetOpinionText: opinion ? opinion.slice(0, 200) : null,
    premium: issuer ? null : findPremium(purposes, priceYen),
  };
}

/** 意見の文から種類を決める（意見表明報告書の「意見の内容」か、届出書の概要欄） */
export function classifyOpinion(text: string | null): Opinion {
  if (!text) return "unknown";
  const s = normalize(text).split(/\(2\)【意見の根拠/)[0].slice(0, 600);
  if (/反対/.test(s) && !/賛同/.test(s)) return "oppose";
  if (/賛同/.test(s)) {
    if (/応募(?:すること)?を推奨|応募推奨|応募することを推奨/.test(s)) return "support_and_recommend";
    if (/委ね/.test(s)) return "support_leave_to_holders";
    return "support_and_recommend";
  }
  if (/中立/.test(s)) return "neutral";
  if (/留保/.test(s)) return "reserved";
  return "unknown";
}

/** 意見表明報告書から「意見の内容」の段落を取り出す */
export function opinionOf(rows: XbrlRow[]): string | null {
  const v = textOf(rows, "OpinionRegardingSaidTenderOfferAndBasisAndReasonsEtcTextBlock");
  if (!v) return null;
  const m = /【意見の内容】\s*(.+?)(?:\(2\)【|$)/.exec(v);
  return (m ? m[1] : v).trim().slice(0, 400);
}

/** 公開買付報告書を読む */
export function parseResult(rows: XbrlRow[], issuer = false): TenderResult {
  if (issuer) {
    const m = new RegExp(`応募数\\s*\\(株\\)\\s*(${NUM})\\s*買付数\\s*\\(株\\)\\s*(${NUM})`).exec(textOf(rows, "NumberOfListedShareCertificatesEtcAcquiredByPurchaseEtcTextBlock") ?? "");
    return { outcome: "completed", tenderedShares: toNum(m?.[1]), acquiredShares: toNum(m?.[2]), ownershipAfterPct: null };
  }
  const s = pct(textOf(rows, "SuccessOrFailureOfTenderOfferTextBlock") ?? "");
  let outcome: TenderResult["outcome"] = "unknown";
  if (/全部の買付け等を行います|買付け等を行います/.test(s) && !/全部の買付け等を行いません。?\s*$/.test(s)) outcome = "succeeded";
  if (/満たなかった(?:ため|ので)|満たないため|全部の買付け等を行いません。?\s*$|不成立/.test(s)) outcome = "failed";
  const acq = textOf(rows, "NumberOfShareCertificatesEtcAcquiredByPurchaseEtcTextBlock") ?? "";
  const row = new RegExp(`(?:株券|投資証券)\\s*(${NUM})\\s*\\((?:株|口)\\)\\s*(${NUM})\\s*\\((?:株|口)\\)`).exec(acq);
  const after = /所有割合[^%]{0,80}?\(%\)\s*(\d+(?:\.\d+)?)/.exec(pct(textOf(rows, "HoldingRatioOfShareCertificatesEtcAfterPurchaseEtcTextBlock") ?? ""));
  const ratio = ratioPct(textOf(rows, "HoldingRatioOfShareCertificatesEtcAfterPurchaseEtc"));
  return { outcome, tenderedShares: toNum(row?.[1]), acquiredShares: toNum(row?.[2]), ownershipAfterPct: ratio ?? toNum(after?.[1]) };
}

/** 店が返す1件の公開買付け */
export interface TenderOffer {
  /** 最初の公開買付届出書の書類番号（なければ最初に見た書類） */
  id: string;
  /** third-party = 他社の株の公開買付け、issuer = 自社株の公開買付け（自社株買い。買付者と対象者が同じ） */
  kind: "third-party" | "issuer";
  offeror: { name: string; edinetCode: string };
  target: { name: string; nameEn: string | null; edinetCode: string; secCode: string | null };
  status: "open" | "closed_awaiting_result" | "succeeded" | "failed" | "completed" | "withdrawn" | "unknown";
  purpose: string | null;
  mbo: boolean;
  period: { from: string | null; to: string | null; businessDays: number | null };
  priceYen: number | null;
  /** 最初の届出書の価格。訂正で引き上げられたときに違う */
  originalPriceYen: number | null;
  /** 訂正で価格が上がったか。最初の届出書が見る範囲（約100日）より前で読めないときは null */
  priceRaised: boolean | null;
  /** 最初の届出書から期間が延びたか */
  periodExtended: boolean;
  amendments: number;
  shares: TenderTerms["shares"];
  plannedVotingPct: number | null;
  ownershipAfterPct: number | null;
  purchaseAmountYen: number | null;
  settlementDate: string | null;
  premium: Premium | null;
  targetOpinion: { stance: Opinion; text: string | null; from: "opinion_report" | "tender_filing" | null };
  result: TenderResult | null;
  documents: { docId: string; docType: string; submittedAt: string }[];
  /** 読んだ書類（同じ書類は読み直さない） */
  parsed: { terms: string | null; original: string | null; opinion: string | null; result: string | null; originalTo: string | null };
}

export const DOC_TYPES: Record<string, string> = {
  "240": "tender_offer_registration",
  "250": "amended_registration",
  "260": "withdrawal",
  "270": "tender_offer_report",
  "280": "amended_report",
  "290": "target_opinion_report",
  "300": "amended_opinion_report",
};

/** 書類の並びと読み取り結果から、状態を決める */
export function statusOf(t: Pick<TenderOffer, "documents" | "result" | "period">, today: string): TenderOffer["status"] {
  if (t.documents.some(d => d.docType === "withdrawal")) return "withdrawn";
  if (t.result && t.result.outcome !== "unknown") return t.result.outcome;
  if (t.period.to) return t.period.to >= today ? "open" : "closed_awaiting_result";
  return "unknown";
}
