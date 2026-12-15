/**
 * 8号 Japan Tender Offer Watch の読み取り部分（EDINET の公開買付の書類 → 事実の値）。
 * GitHub Actions（scripts/tob-sync.ts）で動く。店（Workers）はできあがった JSON を読むだけ。
 *
 * 書類の種類（docTypeCode）: 240 公開買付届出書 / 250 訂正届出書 / 260 撤回届出書 / 270 公開買付報告書 / 280 訂正報告書 /
 *   290 意見表明報告書 / 300 訂正意見表明報告書 / 310 対質問回答報告書 / 320 訂正対質問回答報告書。
 * 府令（ordinanceCode）: 040 = 発行者以外による公開買付（CSV は jptoo-ton / tor / pst）、050 = 発行者（自社株）による公開買付（jptoi）。
 * 書類一覧の subjectEdinetCode は相手方（届出書なら対象会社、意見表明なら買付者）。parentDocID は元の書類を指す（300 は 290 を指す）。
 * 2026-12-15 に EDINET API で取った実物（scripts/fixtures/tob/）で確かめた読み方。数字が読めないときは null にする（推測で埋めない）。
 */

export type XbrlRow = { element: string; context: string; value: string };

export type DocKind = "notice" | "amendment" | "withdrawal" | "result" | "result-amendment" | "opinion" | "opinion-amendment" | "answer" | "other";

export const DOC_KIND: Record<string, DocKind> = {
  "240": "notice",
  "250": "amendment",
  "260": "withdrawal",
  "270": "result",
  "280": "result-amendment",
  "290": "opinion",
  "300": "opinion-amendment",
  "310": "answer",
  "320": "answer",
};

export type Stance = "recommend" | "shareholders-decide" | "oppose" | "reserved" | "unknown";

export interface Opinion {
  /** 対象会社が買付けに賛同しているか（書類から読めなければ null） */
  supports: boolean | null;
  /** 株主に応募を勧めているか: recommend 推奨 / shareholders-decide 株主の判断に委ねる（中立） / oppose 反対 / reserved 留保 */
  stance: Stance;
}

/** 届出書（240）・訂正届出書（250）から読む条件 */
export interface Terms {
  targetName: string | null;
  purpose: string;
  purposeJa: string | null;
  mbo: boolean;
  pricePerShareYen: number | null;
  period: { from: string | null; to: string | null; businessDays: number | null };
  minShares: number | null;
  maxShares: number | null;
  plannedShares: number | null;
  ownershipBeforePct: number | null;
  ownershipAfterIfFullPct: number | null;
  totalPurchaseYen: number | null;
  settlementDate: string | null;
  tenderAgent: string | null;
  premium: { baseDate: string; baseCloseYen: number; premiumPct: number } | null;
  delistingExpected: boolean | null;
  /** 届出書に書かれた対象会社の意見（意見表明報告書が出るまでの手がかり） */
  opinion: Opinion | null;
}

export interface Result {
  outcome: "succeeded" | "failed" | "completed";
  tenderedShares: number | null;
  purchasedShares: number | null;
  ownershipAfterPct: number | null;
}

/** 1通の書類を読んだもの */
export interface DocFacts {
  docID: string;
  docTypeCode: string;
  kind: DocKind;
  ordinanceCode: string;
  submittedAt: string;
  filerName: string;
  filerNameEn: string | null;
  edinetCode: string | null;
  secCode: string | null;
  subjectEdinetCode: string | null;
  parentDocID: string | null;
  terms?: Terms;
  result?: Result;
  opinion?: Opinion;
}

/** 書類一覧（documents.json）の1行 */
export type DocMeta = {
  docID: string;
  submitDateTime: string;
  filerName: string;
  edinetCode: string | null;
  secCode: string | null;
  subjectEdinetCode: string | null;
  docTypeCode: string;
  ordinanceCode: string | null;
  docDescription?: string | null;
  csvFlag: string;
  withdrawalStatus: string;
  parentDocID: string | null;
};

export function isTenderOfferDoc(d: Partial<DocMeta>): boolean {
  return !!d.docTypeCode && d.docTypeCode in DOC_KIND && (d.ordinanceCode === "040" || d.ordinanceCode === "050") && d.withdrawalStatus !== "1";
}

/** 全角を半角に、空白を詰める */
export function norm(s: string): string {
  return s.normalize("NFKC").replace(/[\s　]+/g, "");
}

const NONE = /^[―－\-—–‐ー]$/;
function num(s: string | undefined | null): number | null {
  if (s == null) return null;
  const t = norm(s).replace(/[,，]/g, "");
  if (!t || NONE.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function ymd(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

const DATE = /(\d{4})年(\d{1,2})月(\d{1,2})日/;
function firstDate(s: string | null): string | null {
  const m = s ? norm(s).match(DATE) : null;
  return m ? ymd(m[1], m[2], m[3]) : null;
}

function pick(rows: XbrlRow[], local: string): string | null {
  const r = rows.find(x => x.element.endsWith(":" + local));
  return r ? r.value : null;
}

/** 買付け等の期間「2026年12月11日(金曜日)から2027年2月2日(火曜日)まで(33営業日)」 */
export function parsePeriod(text: string | null): Terms["period"] {
  const t = text ? norm(text) : "";
  const m = t.match(/(\d{4})年(\d{1,2})月(\d{1,2})日(?:\([^)]*\))?から(\d{4})年(\d{1,2})月(\d{1,2})日(?:\([^)]*\))?まで(?:\((\d+)営業日\))?/);
  if (!m) return { from: null, to: null, businessDays: null };
  return { from: ymd(m[1], m[2], m[3]), to: ymd(m[4], m[5], m[6]), businessDays: m[7] ? Number(m[7]) : null };
}

/** 「普通株式1株につき、金7,824円」の最初の価格（投資口は「1口につき」） */
export function parsePrice(text: string | null): number | null {
  const m = text ? norm(text).match(/1(?:株|口)につき(?:、|,)?金?([\d,]+)円/) : null;
  return m ? num(m[1]) : null;
}

/** 「買付予定数の下限1,796,000(株)」「買付予定数の上限―」 */
function limitAfter(t: string, label: string): number | null {
  const i = t.indexOf(label);
  if (i < 0) return null;
  const rest = t.slice(i + label.length, i + label.length + 40).replace(/\(注\d*\)/g, "").replace(/^(?:普通株式|対象者株式|株券|投資口)/, "");
  if (/^[―－\-—–‐]/.test(rest)) return null;
  const m = rest.match(/^([\d,]+)\(?(?:株|口)/);
  return m ? num(m[1]) : null;
}

const PURPOSES: [RegExp, string][] = [
  [/非公開化/, "take-private"],
  [/完全子会社化/, "wholly-owned-subsidiary"],
  [/連結子会社化/, "consolidated-subsidiary"],
  [/持分法適用関連会社化/, "equity-method-affiliate"],
];

export function classifyOpinion(text: string | null): Opinion | null {
  if (!text) return null;
  let t = norm(text);
  const i = t.indexOf("意見の内容】");
  if (i >= 0) {
    t = t.slice(i + 6);
    const end = t.indexOf("(2)【");
    if (end > 0) t = t.slice(0, end);
  }
  t = t.slice(0, 900);
  const oppose = /反対(の|する|意見)/.test(t);
  const supports = oppose || /賛同(しない|できない|を見送|を留保)/.test(t) ? false : /賛同/.test(t) ? true : null;
  let stance: Stance = "unknown";
  if (oppose) stance = "oppose";
  else if (/推奨/.test(t) && !/推奨(しない|することは困難|を見送|を留保)/.test(t)) stance = "recommend";
  else if (/委ね|中立/.test(t)) stance = "shareholders-decide";
  else if (/留保/.test(t)) stance = "reserved";
  if (supports === null && stance === "unknown") return null;
  return { supports, stance };
}

/** 目的文から「公表日の前営業日の終値に対するプレミアム」だけを読む（提案の途中経過の値は読まない） */
export function parsePremium(text: string | null): Terms["premium"] {
  if (!text) return null;
  const t = norm(text);
  const m = t.match(/公表日の前営業日である(\d{4})年(\d{1,2})月(\d{1,2})日[^。]{0,80}?終値\(?([\d,]+)円\)?に対して([\d.]+)%/);
  if (!m) return null;
  const base = num(m[4]);
  const pct = Number(m[5]);
  return base && Number.isFinite(pct) ? { baseDate: ymd(m[1], m[2], m[3]), baseCloseYen: base, premiumPct: pct } : null;
}

/** 上場廃止の見込み: 書類がはっきり書いていれば true / false、書いていなければ null */
export function delistingOf(text: string | null): boolean | null {
  if (!text) return null;
  const t = norm(text);
  if (/上場廃止となる(見込み|予定)|上場廃止となります|上場廃止となる[。、]|上場廃止となる可能性があります/.test(t)) return true;
  if (/上場廃止を企図(するものではな|しておらず|していな|せず)|上場を維持する(方針|予定)/.test(t)) return false;
  return null;
}

function pct(fraction: string | null): number | null {
  const n = num(fraction);
  return n == null ? null : Math.round(n * 10000) / 100;
}

function tenderAgent(text: string | null): string | null {
  const t = text ? text.normalize("NFKC") : "";
  const m = t.match(/公開買付代理人\s*([^\s(（]+)/);
  return m ? m[1].slice(0, 60) : null;
}

/** 届出書・訂正届出書（240/250）の条件。他社による TOB（jptoo-ton）と自社株 TOB（jptoi）の両方 */
export function parseTerms(rows: XbrlRow[], issuer: boolean): Terms {
  const overview = pick(rows, "OverviewOfPurchaseEtcTextBlock");
  const ov = overview ? norm(overview) : "";
  const purposeText = pick(rows, "PurposesOfPurchaseEtcTextBlock");
  const priceText = pick(rows, "PriceOfPurchaseEtcTextBlock");
  const periodText = pick(rows, "PeriodOfPurchaseEtcTextBlock");

  let purposeJa: string | null = null;
  const pm = ov.match(/公開買付けの目的(.+?)買付け等の期間/);
  if (pm) purposeJa = pm[1].replace(/\(注\d*\)/g, "").slice(0, 60);
  const mbo = /MBO|マネジメント・バイアウト/.test(purposeJa ?? "") || /MBO|マネジメント・バイアウト/.test(ov.slice(0, 200));
  let purpose = issuer ? "share-buyback" : "other";
  if (!issuer) for (const [re, p] of PURPOSES) if (re.test(purposeJa ?? "")) { purpose = p; break; }

  const period = parsePeriod(ov || periodText);
  const fromPeriod = parsePeriod(periodText);
  const per = period.from ? period : fromPeriod;

  // 買付予定数の表: 「買付予定数 下限 上限」または自社株の「買付予定数 超過予定数 計」の順
  const tableText = pick(rows, "NumberOfShareCertificatesEtcIntendedToPurchaseTextBlock") ?? pick(rows, "NumberOfListedShareCertificatesEtcIntendedToPurchaseTextBlock");
  let plannedShares: number | null = null;
  if (tableText) {
    const t = norm(tableText);
    const m = t.match(/(?:普通株式|株券|投資証券|投資口)([\d,]+)\((?:株|口)\)/);
    if (m) plannedShares = num(m[1]);
  }
  const minShares = issuer ? null : limitAfter(ov, "買付予定数の下限");
  const maxShares = issuer ? plannedShares : limitAfter(ov, "買付予定数の上限");

  // 所有割合（他社 TOB のみ）。小数で入っている（0.4725 = 47.25%）
  let ownershipBeforePct: number | null = null;
  let ownershipAfterIfFullPct: number | null = null;
  if (!issuer) {
    const d = num(pick(rows, "NumberNumberOfVotingRightsRepresentedByShareCertificatesEtcOwnedByTenderOfferorD")) ?? 0;
    const g = num(pick(rows, "NumberNumberOfVotingRightsRepresentedByShareCertificatesEtcOwnedBySpecialInterestPartiesG")) ?? 0;
    const j = num(pick(rows, "NumberNumberOfVotingRightsOwnedByAllShareholdersEtcOfSubjectCompanyJ"));
    if (j) ownershipBeforePct = Math.round(((d + g) / j) * 10000) / 100;
    ownershipAfterIfFullPct = pct(pick(rows, "HoldingRatioOfShareCertificatesEtcAfterPurchaseEtc"));
  }

  const fund = pick(rows, "FundEtcForPurchaseEtcTextBlock") ?? pick(rows, "FundForPurchaseEtcTextBlock");
  const fm = fund ? norm(fund).match(/買付代金\(円\)\(a\)([\d,]+)/i) : null;

  const delisting = delistingOf(purposeText);
  const opinionText = ov.includes("対象者の意見") ? ov.slice(ov.indexOf("対象者の意見") + 6, ov.indexOf("対象者の意見") + 400) : null;

  const nameText = pick(rows, "NameOfSubjectCompanyTextBlock");
  const targetName = nameText ? nameText.normalize("NFKC").replace(/^.*【対象者名】/, "").trim() || null : null;

  return {
    targetName,
    purpose,
    purposeJa: issuer ? "自己株式の取得" : purposeJa,
    mbo,
    pricePerShareYen: parsePrice(ov) ?? parsePrice(priceText),
    period: per,
    minShares,
    maxShares,
    plannedShares,
    ownershipBeforePct,
    ownershipAfterIfFullPct,
    totalPurchaseYen: fm ? num(fm[1]) : null,
    settlementDate: firstDate(pick(rows, "DateOfCommencementOfSettlementTextBlock")),
    tenderAgent: tenderAgent(pick(rows, "HowToAcceptTextBlock")),
    premium: issuer ? null : parsePremium(purposeText),
    delistingExpected: issuer ? false : delisting,
    opinion: issuer ? null : classifyOpinion(opinionText ? "意見の内容】" + opinionText : null),
  };
}

/** 公開買付報告書（270/280）の結果 */
export function parseResult(rows: XbrlRow[], issuer: boolean): Result {
  if (issuer) {
    const t = norm(pick(rows, "NumberOfListedShareCertificatesEtcAcquiredByPurchaseEtcTextBlock") ?? "");
    const m = t.match(/応募数\(株\)([\d,]+)買付数\(株\)([\d,]+)/);
    return { outcome: "completed", tenderedShares: m ? num(m[1]) : null, purchasedShares: m ? num(m[2]) : null, ownershipAfterPct: null };
  }
  const so = norm(pick(rows, "SuccessOrFailureOfTenderOfferTextBlock") ?? "");
  const failed = /満たなかった|に満たないため|に満たないので|買付け等を行いません|不成立/.test(so);
  const t = norm(pick(rows, "NumberOfShareCertificatesEtcAcquiredByPurchaseEtcTextBlock") ?? "");
  const m = t.match(/(?:株券|投資証券)([\d,]+)\((?:株|口)\)([\d,]+)\((?:株|口)\)/);
  return {
    outcome: failed ? "failed" : "succeeded",
    tenderedShares: m ? num(m[1]) : null,
    purchasedShares: m ? num(m[2]) : null,
    ownershipAfterPct: pct(pick(rows, "HoldingRatioOfShareCertificatesEtcAfterPurchaseEtc")),
  };
}

/** 1通を読む。CSV の行がなければ（撤回届出書など）一覧の情報だけ */
export function parseDoc(meta: DocMeta, rows: XbrlRow[]): DocFacts {
  const kind = DOC_KIND[meta.docTypeCode] ?? "other";
  const issuer = meta.ordinanceCode === "050";
  const en = pick(rows, "FilerNameInEnglishDEI");
  const out: DocFacts = {
    docID: meta.docID,
    docTypeCode: meta.docTypeCode,
    kind,
    ordinanceCode: meta.ordinanceCode ?? "",
    submittedAt: meta.submitDateTime,
    filerName: meta.filerName,
    filerNameEn: en && !NONE.test(en.trim()) ? en.trim() : null,
    edinetCode: meta.edinetCode,
    secCode: meta.secCode ? meta.secCode.slice(0, 4) : null,
    subjectEdinetCode: meta.subjectEdinetCode,
    parentDocID: meta.parentDocID,
  };
  if (!rows.length) return out;
  if (kind === "notice" || kind === "amendment") out.terms = parseTerms(rows, issuer);
  else if (kind === "result" || kind === "result-amendment") out.result = parseResult(rows, issuer);
  else if (kind === "opinion" || kind === "opinion-amendment") {
    const o = classifyOpinion(pick(rows, "OpinionRegardingSaidTenderOfferAndBasisAndReasonsEtcTextBlock"));
    if (o) out.opinion = o;
  }
  return out;
}
