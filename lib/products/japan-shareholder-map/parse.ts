/**
 * 14号商品 Japan Shareholder Map の読み取り部分（外に接続しない純粋な関数）。
 * EDINET の有価証券報告書の XBRL→CSV から、
 *   ・大株主の状況（上位10名、株数、持株比率）
 *   ・所有者別状況（金融機関・外国法人・個人などの単元数の割合）
 *   ・自己株式
 *   ・政策保有株式（純投資目的以外の特定投資株式・みなし保有株式。銘柄名、株数、貸借対照表計上額、前期の株数、相手が当社株を持つか）
 * を取り出す。判断はしない。大株主のうち個人は名前を出さず "individual" にする。
 */
import type { XbrlRow } from "../japan-ipo-facts/parse";

export type { XbrlRow };

export interface MajorShareholder {
  rank: number;
  /** 法人・信託口・ファンドの名前。個人は "individual" */
  name: string;
  shares: number | null;
  /** 発行済株式（自己株式を除く）に対する割合（％） */
  pct: number | null;
}

export interface CrossHolding {
  name: string;
  /** "specified": 特定投資株式、"deemed": みなし保有株式（退職給付信託など） */
  type: "specified" | "deemed";
  shares: number | null;
  bookValueYen: number | null;
  priorShares: number | null;
  priorBookValueYen: number | null;
  change: "new" | "increased" | "decreased" | "unchanged" | null;
  /** 相手の会社が当社の株を持つか（有価証券報告書の「当社の株式の保有の有無」） */
  mutual: boolean | null;
  /** 保有目的・増えた理由（原文の頭） */
  purpose: string | null;
}

export interface ShareholderMap {
  majorShareholders: MajorShareholder[];
  top10Pct: number | null;
  treasury: { shares: number | null; pct: number | null };
  /** 単元数の割合（％）。外国は法人と個人の合計 */
  ownershipByType: { financialInstitutions: number; securitiesFirms: number; otherCorporations: number; foreign: number; individuals: number; government: number } | null;
  /** 提出会社の政策保有株式 */
  crossHoldings: CrossHolding[];
  /** 持株会社の場合の、投資株式が最も大きい子会社の政策保有株式 */
  largestSubsidiaryCrossHoldings: CrossHolding[];
}

export interface HeldBy {
  edinetCode: string;
  secCode: string | null;
  name: string;
  /** "company": 提出会社が持つ、"subsidiary": 持株会社の投資株式が最も大きい子会社が持つ */
  via: "company" | "subsidiary";
  type: "specified" | "deemed";
  shares: number | null;
  bookValueYen: number | null;
  change: "new" | "increased" | "decreased" | "unchanged" | null;
  /** 当社（照会された会社）も相手の株を持つと相手が書いたか */
  mutual: boolean | null;
  asOf: string | null;
}

export interface CompanyHolders extends ShareholderMap {
  edinetCode: string;
  secCode: string | null;
  name: string;
  nameEn: string | null;
  /** 有価証券報告書の期末日 */
  asOf: string | null;
  source: { docId: string; submittedAt: string } | null;
  heldBy: HeldBy[];
  updatedAt: string;
}

const local = (e: string) => e.split(":").pop() ?? "";
const empty = (v: string) => !v || /^[－\-―—*＊]$/.test(v.trim());
const n = (v: string | undefined) => (v == null || empty(v) || !/\d/.test(v) ? null : Number(v.replace(/[,，\s]/g, "")));

const CORP =
  /株式会社|㈱|\(株\)|（株）|有限会社|合同会社|合資会社|相互会社|組合|ファンド|信託|銀行|証券|生命|保険|持株会|財団|社団|機構|学校法人|口\)|口）|口$|FUND|Fund|LIMITED|Limited|LTD|Ltd|LLC|L\.L\.C|L\.P|LP\b|PLC|INC|Inc|CORPORATION|Corporation|CORP|Corp|CO\.|Co\.|COMPANY|BANK|Bank|TRUST|Trust|NOMINEE|CLIENT|ACCOUNT|SECURITIES|PARTNERS|Partners|CAPITAL|Capital|HOLDINGS|Holdings|MANAGEMENT|Management|GOVERNMENT|INTERNATIONAL|International|S\.A\.|N\.A\.|AG\b|GmbH|PTE|Pte|B\.V|N\.V|MELLON|STATE STREET|JPMORGAN|JP MORGAN|GOLDMAN|MORGAN STANLEY|BNP|HSBC|UBS|CITI|SSBTC|BBH|DFA|VANGUARD|BLACKROCK|NORWAY|KOREA|SAUDI|SINGAPORE|自治体|政府|大学|協会|労働|共済|互助|事業団|基金|農業|漁業|日本郵政|社員|従業員|役員/;

/** 大株主の名前。個人は "individual"。常任代理人の注記は外す */
export function shareholderName(raw: string): string {
  // 常任代理人（銀行・証券会社）の注記を先に外してから、法人か個人かを見る
  const s = raw.normalize("NFKC").replace(/\s+/g, " ").replace(/\s*\(常任代理人[^)]*\)?\s*$/, "").trim();
  // 個人の名前を冠した信託口（「山田太郎 信託口」）も個人として扱う
  if (/^[一-龥ぁ-んァ-ヶー々]{2,8}\s*\(?信託口\)?$/.test(s)) return "individual";
  return CORP.test(s) ? s : "individual";
}

function holdings(rows: XbrlRow[], who: "ReportingCompany" | "LargestHoldingCompany", type: "specified" | "deemed"): CrossHolding[] {
  const tag = type === "specified" ? "SpecifiedInvestmentEquitySecurities" : "DeemedHoldingsOfEquitySecurities";
  const tag2 = type === "specified" ? "SpecifiedInvestmentShares" : "DeemedHoldingsOfShares";
  const suffix = `HeldForPurposesOtherThanPureInvestment${who}`;
  const byRow = new Map<string, Partial<Record<string, string>>>();
  const put = (row: string, k: string, v: string) => {
    const o = byRow.get(row) ?? {};
    o[k] = v;
    byRow.set(row, o);
  };
  for (const r of rows) {
    const e = local(r.element);
    const m = r.context.match(/^(CurrentYear|Prior1Year)Instant_(Row\d+)Member$/);
    if (!m) continue;
    const cur = m[1] === "CurrentYear";
    if (e === `NameOfSecuritiesDetailsOf${tag}${suffix}` && cur) put(m[2], "name", r.value);
    else if (e === `NumberOfSharesHeldDetailsOf${tag}${suffix}`) put(m[2], cur ? "shares" : "priorShares", r.value);
    else if (e === `BookValueDetailsOf${tag}${suffix}`) put(m[2], cur ? "book" : "priorBook", r.value);
    else if (e === `WhetherIssuerOfAforementionedSharesHoldsReportingCompanysSharesDetailsOf${tag2}${suffix}` && cur) put(m[2], "mutual", r.value);
    else if (e === `PurposeOfShareholdingOverviewOfBusinessAllianceQuantitativeEffectsOfShareholdingAndReasonForIncreaseInNumberOfSharesDetailsOf${tag2}${suffix}` && cur) put(m[2], "purpose", r.value);
  }
  const out: CrossHolding[] = [];
  const rowsSorted = [...byRow.entries()].sort((a, b) => +a[0].slice(3) - +b[0].slice(3));
  for (const [, o] of rowsSorted) {
    if (!o.name || empty(o.name)) continue;
    const shares = n(o.shares);
    const priorShares = n(o.priorShares);
    const change = shares == null ? null : priorShares == null ? (o.priorShares != null && empty(o.priorShares) ? "new" : null) : shares > priorShares ? "increased" : shares < priorShares ? "decreased" : "unchanged";
    const mv = (o.mutual ?? "").normalize("NFKC").trim();
    const purpose = (o.purpose ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
    out.push({
      name: o.name.normalize("NFKC").replace(/\s+/g, " ").trim(),
      type,
      shares,
      bookValueYen: n(o.book),
      priorShares,
      priorBookValueYen: n(o.priorBook),
      change,
      mutual: mv.startsWith("有") ? true : mv.startsWith("無") ? false : null,
      purpose: purpose && !empty(purpose) ? purpose.slice(0, 200) : null,
    });
  }
  return out;
}

export function parseShareholderMap(rows: XbrlRow[]): ShareholderMap {
  // 大株主
  const ms = new Map<number, MajorShareholder>();
  let top10Pct: number | null = null;
  for (const r of rows) {
    const e = local(r.element);
    if (r.context === "CurrentYearInstant" && e === "ShareholdingRatio") top10Pct = n(r.value) != null ? Math.round(n(r.value)! * 10000) / 100 : null;
    const m = r.context.match(/^CurrentYearInstant_No(\d+)MajorShareholdersMember$/);
    if (!m) continue;
    const rank = +m[1];
    const o = ms.get(rank) ?? { rank, name: "", shares: null, pct: null };
    if (e === "NameMajorShareholders") o.name = shareholderName(r.value);
    else if (e === "NumberOfSharesHeld") o.shares = n(r.value);
    else if (e === "ShareholdingRatio") o.pct = n(r.value) != null ? Math.round(n(r.value)! * 10000) / 100 : null;
    ms.set(rank, o);
  }
  const majorShareholders = [...ms.values()].filter(x => x.name).sort((a, b) => a.rank - b.rank);

  // 自己株式（合計の行）
  const tv = (el: string) => rows.find(r => local(r.element) === el && r.context === "CurrentYearInstant")?.value;
  const tPct = n(tv("ShareholdingRatioTreasurySharesEtc"));
  const treasury = { shares: n(tv("TotalNumberOfSharesHeldTreasurySharesEtc")), pct: tPct == null ? null : Math.round(tPct * 10000) / 100 };

  // 所有者別状況（普通株式の単元数）
  const u = (k: string) => n(rows.find(r => local(r.element) === `NumberOfSharesHeldNumberOfUnits${k}` && r.context === "CurrentYearInstant_OrdinaryShareMember")?.value) ?? 0;
  const total = u("Total");
  const pct = (v: number) => Math.round((v / total) * 10000) / 100;
  const ownershipByType = total
    ? {
        financialInstitutions: pct(u("FinancialInstitutions")),
        securitiesFirms: pct(u("FinancialServiceProviders")),
        otherCorporations: pct(u("OtherCorporations")),
        foreign: pct(u("ForeignInvestorsOtherThanIndividuals") + u("ForeignIndividualInvestors")),
        individuals: pct(u("IndividualsAndOthers")),
        government: pct(u("NationalAndLocalGovernments")),
      }
    : null;

  return {
    majorShareholders,
    top10Pct,
    treasury,
    ownershipByType,
    crossHoldings: [...holdings(rows, "ReportingCompany", "specified"), ...holdings(rows, "ReportingCompany", "deemed")],
    largestSubsidiaryCrossHoldings: [...holdings(rows, "LargestHoldingCompany", "specified"), ...holdings(rows, "LargestHoldingCompany", "deemed")],
  };
}

/** 銘柄名を会社名と突き合わせるための形（㈱・株式会社・空白・記号を外す） */
export function nameKey(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/\(株\)|株式会社|㈱|\(注\d*\)|※\d*|\*+/g, "")
    .replace(/[\s・.,'"()（）&＆-]/g, "")
    .toLowerCase();
}
