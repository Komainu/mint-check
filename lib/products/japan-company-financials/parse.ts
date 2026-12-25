/**
 * 11号商品 Japan Company Financials の読み取り部分（外に接続しない純粋な関数）。
 * EDINET の有価証券報告書（と訂正）・半期報告書の XBRL→CSV の「主要な経営指標等の推移」から、
 * 最大5期分の売上・利益・純資産・総資産・自己資本比率・ROE・EPS・BPS・配当・キャッシュフロー・従業員数を取り出す。
 * 期ごとに、連結の値があれば連結だけ、なければ単体だけ（指標ごとに混ぜない）。1株配当・配当性向・発行済株式数は提出会社の値。
 * 銀行・保険の「経常収益」は売上（revenue）として扱う。評価や割安・割高の判断はしない。
 */
import type { XbrlRow } from "../japan-ipo-facts/parse";

export type { XbrlRow };

/** 要素名の後ろ: 会計基準（IFRS・米国基準・修正国際基準）と「主要な経営指標等の推移」の印。会社独自の要素は KeyFinancialData で終わることがある（トヨタ・ソニーなど） */
const S = "(IFRS|USGAAP|JMIS)?(SummaryOfBusinessResults|KeyFinancialData)";
const r = (names: string, suffix = S) => new RegExp(`^(${names})${suffix}$`);

/**
 * 指標 → 要素名（接頭辞を除く）の候補。上から順に探す（日本基準・IFRS・米国基準・修正国際基準）。
 * 注意（2026-12-22 原本で確認）: EDINET の IFRS の「1株当たり親会社所有者帰属持分」の要素名は EquityToAssetRatioIFRS…（名前は比率に見える）。
 *   IFRS の「親会社所有者帰属持分比率」は RatioOfOwnersEquityToGrossAssetsIFRS…。だから EquityToAssetRatio は基準の印なし（日本基準）だけを比率に使う。
 */
export const METRICS: Record<string, RegExp[]> = {
  revenue: [
    r("NetSales|Revenue\\d?|Revenues|OperatingRevenue\\d?|OperatingRevenues|NetSalesAndOperatingRevenue\\d?|TotalNetRevenues|NetRevenues|SalesAndFinancialServicesRevenue"),
    // 銀行・保険の経常収益（日本基準の要素名は OrdinaryIncome…SummaryOfBusinessResults）
    r("OrdinaryIncome"),
  ],
  operatingIncome: [r("Operating(?:Income|Profit)Loss")],
  ordinaryIncome: [r("OrdinaryIncomeLoss", "SummaryOfBusinessResults")],
  profitBeforeTax: [r("ProfitLossBeforeTax|IncomeLossBeforeIncomeTaxes", "(IFRS|USGAAP|JMIS)(SummaryOfBusinessResults|KeyFinancialData)")],
  netIncome: [r("ProfitLossAttributableToOwnersOfParent|NetIncomeLossAttributableToOwnersOfParent"), r("NetIncomeLoss")],
  comprehensiveIncome: [r("ComprehensiveIncomeAttributableToOwnersOfParent"), r("ComprehensiveIncome")],
  equity: [r("NetAssets"), r("EquityAttributableToOwnersOfParent"), r("TotalEquity")],
  totalAssets: [r("TotalAssets")],
  equityRatio: [
    r("EquityToAssetRatio", "(SummaryOfBusinessResults|KeyFinancialData)"),
    r("RatioOfOwnersEquityToGrossAssets|EquityAttributableToOwnersOfParentToTotalAssetsRatio"),
  ],
  roe: [r("RateOfReturnOnEquityAttributableToOwnersOfParent"), r("RateOfReturnOnEquity")],
  eps: [r("BasicEarningsLossPerShare")],
  bps: [
    r("NetAssetsPerShare|EquityAttributableToOwnersOfParentPerShare|EquityPerShareAttributableToOwnersOfParent"),
    // IFRS などの1株当たり親会社所有者帰属持分（EDINET の要素名は EquityToAssetRatio＋基準の印）
    r("EquityToAssetRatio", "(IFRS|USGAAP|JMIS)(SummaryOfBusinessResults|KeyFinancialData)"),
  ],
  dividendPerShare: [r("DividendPaidPerShare", "SummaryOfBusinessResults")],
  payoutRatio: [r("PayoutRatio", "SummaryOfBusinessResults")],
  per: [r("PriceEarningsRatio")],
  operatingCashFlow: [r("NetCashProvidedByUsedInOperatingActivities|CashFlowsFromUsedInOperatingActivities")],
  investingCashFlow: [r("NetCashProvidedByUsedInInvestingActivities|CashFlowsFromUsedInInvestingActivities")],
  financingCashFlow: [r("NetCashProvidedByUsedInFinancingActivities|CashFlowsFromUsedInFinancingActivities")],
  cash: [r("CashAndCashEquivalents")],
  // 従業員の状況（jpcrp_cor:NumberOfEmployees、当期だけのことが多い）と、主要な経営指標の欄の従業員数（会社独自の要素のことがある）
  employees: [/^NumberOfEmployees$/, r("NumberOfEmployees")],
  sharesIssued: [r("TotalNumberOfIssuedShares", "SummaryOfBusinessResults")],
};
/** 提出会社（単体）の欄にしかない指標。連結の年でも単体の値を使う */
export const PARENT_ONLY = new Set(["dividendPerShare", "payoutRatio", "sharesIssued"]);
/** その年が連結かを決める指標（どれかに連結の値があれば、その年は連結だけを使う） */
const CORE = ["revenue", "netIncome", "totalAssets", "equity", "operatingCashFlow", "eps"];
/** 割合の指標（XBRL は 0.47 のような小数）→ % にする */
const RATIOS = new Set(["equityRatio", "roe", "payoutRatio"]);

export interface FiscalYear {
  /** 期末日（YYYY-MM-DD） */
  periodEnd: string;
  /** "consolidated" か "non_consolidated"。その期の値はすべてこの基準（1株配当・配当性向・発行済株式数は提出会社の値） */
  basis: "consolidated" | "non_consolidated";
  /** その期の数字の会計基準（"Japan GAAP"・"IFRS"・"US GAAP"・"JMIS"）。単体の期は "Japan GAAP" */
  standard: string;
  values: Record<string, number | null>;
}

export interface Financials {
  accountingStandard: string | null;
  currentFiscalYearEnd: string | null;
  /** 古い順、最大5期 */
  annual: FiscalYear[];
  /** 半期報告書のとき: 今期の半期と前年同期 */
  interim: { periodEnd: string | null; current: Record<string, number | null>; priorYearSame: Record<string, number | null>; basis: "consolidated" | "non_consolidated" } | null;
}

const toNum = (s: string | undefined): number | null => {
  if (s == null) return null;
  const t = s.trim();
  if (!t || /^[－―—-]$/.test(t)) return null;
  const n = Number(t.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};

const dei = (rows: XbrlRow[], name: string) => rows.find(r => r.element === `jpdei_cor:${name}`)?.value.trim() || null;

/** 期末日から N 年前の同じ月日 */
export function yearsBefore(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const last = new Date(Date.UTC(y - n, m, 0)).getUTCDate();
  return `${y - n}-${String(m).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

type Basis = "consolidated" | "non_consolidated";

/** 指標の値を、文脈（期間）と連結・単体を決めて引く。候補の要素名は上から順に。比率は元の値が -1〜1 のものだけ */
type Gaap = "IFRS" | "USGAAP" | "JMIS" | null;
const GAAP_RE = /(IFRS|USGAAP|JMIS)(SummaryOfBusinessResults|KeyFinancialData)$/;
/** 基準の印のない要素でも使ってよい指標（従業員の状況・提出会社の欄） */
const ANY_GAAP = new Set(["employees", ...PARENT_ONLY]);

function pick(rows: XbrlRow[], metric: string, ctxBase: string, kind: "Duration" | "Instant", basis: Basis, gaap: Gaap = null): number | null {
  const suffix = basis === "consolidated" ? "" : "_NonConsolidatedMember";
  const kinds = metric === "employees" || metric === "sharesIssued" || /Assets|equity|cash|bps|Ratio/i.test(metric) ? ["Instant", "Duration"] : [kind, kind === "Duration" ? "Instant" : "Duration"];
  for (const re of METRICS[metric]) {
    // 会社独自の要素（jpcrp030000-asr_E12345-000:…）にしかない年もあるので、接頭辞は問わない
    const cand = rows.filter(r => {
      if (r.element.startsWith("jpdei_cor:")) return false;
      const name = r.element.slice(r.element.indexOf(":") + 1);
      if (!re.test(name)) return false;
      // IFRS などに移った会社は、同じ年に日本基準の数字も並ぶことがある。その年の基準の要素だけを使う
      if (gaap && !ANY_GAAP.has(metric)) return GAAP_RE.exec(name)?.[1] === gaap;
      return true;
    });
    for (const k of kinds) {
      for (const hit of cand.filter(r => r.context === `${ctxBase}${k}${suffix}`)) {
        let v = toNum(hit.value);
        if (v == null) continue;
        if (RATIOS.has(metric)) {
          // XBRL の比率は 0.378 のような小数。1株当たりの金額などが紛れたら使わない
          if (metric === "equityRatio" ? v < -1 || v > 1 : Math.abs(v) > 100) continue;
          v = Math.round(v * 10000) / 100;
        }
        return v;
      }
    }
  }
  return null;
}

/** 基準を決める指標（その期の損益・キャッシュフロー。移行日の貸借対照表だけの年は日本基準のまま） */
const FLOW_CORE = ["revenue", "netIncome", "operatingCashFlow", "eps"];
/** その期の基準: 損益などに IFRS・米国基準・修正国際基準の要素で値があればその基準、なければ日本基準（null） */
function gaapFor(rows: XbrlRow[], ctxBase: string, basis: Basis): Gaap {
  for (const g of ["IFRS", "USGAAP", "JMIS"] as const) if (FLOW_CORE.some(m => pick(rows, m, ctxBase, "Duration", basis, g) != null)) return g;
  return null;
}
const GAAP_NAMES = { IFRS: "IFRS", USGAAP: "US GAAP", JMIS: "JMIS" } as const;

/**
 * 営業利益の補い（2026-12-24、16号の試し買いで判明）: 日本基準の「主要な経営指標等の推移」には営業利益の欄がなく、
 * 主要な経営指標だけを読むと日本基準の会社の99%以上で営業利益が空になる。損益計算書の営業利益で補う。
 * 損益計算書は当期と前期（半期報告書は当中間と前中間）だけなので、補えるのはその2期。米国基準は下の usgaapOperatingIncome（本表の文章）で補う。
 */
const STATEMENT_OPERATING_INCOME: Record<string, string> = {
  JGAAP: "jppfs_cor:OperatingIncome",
  IFRS: "jpigp_cor:OperatingProfitLossIFRS",
};
export function statementOperatingIncome(rows: XbrlRow[], ctxBase: string, basis: Basis, gaap: Gaap): number | null {
  if (gaap === "USGAAP") return basis === "consolidated" ? usgaapOperatingIncome(rows, ctxBase) : null;
  const el = STATEMENT_OPERATING_INCOME[gaap ?? "JGAAP"];
  if (!el) return null;
  const ctx = `${ctxBase}Duration${basis === "consolidated" ? "" : "_NonConsolidatedMember"}`;
  for (const r of rows) if (r.element === el && r.context === ctx) {
    const v = toNum(r.value);
    if (v != null) return v;
  }
  return null;
}

/**
 * 米国基準の営業利益（2026-12-25、22社の原本照合で判明）: 米国基準の会社の連結損益計算書は文章（TextBlock）だけで、
 * 数字の要素がない。富士フイルム・小松・キヤノンは表に「営業利益」の行があるのに空だった。
 * 本表の文章から「営業利益」の行の数字を読む。表は前期・当期の2列（小松・キヤノンは百分比の列が間に入る）。
 * 当期（CurrentYear）と前期（Prior1Year）だけ。行がない会社（オムロンなど）や、単位・数字の数が読めないときは null。
 */
const USGAAP_PL = "jpcrp_cor:ConsolidatedStatementOfIncomeUSGAAPTextBlock";
export function usgaapOperatingIncome(rows: XbrlRow[], ctxBase: string): number | null {
  const col = ctxBase === "CurrentYear" ? 1 : ctxBase === "Prior1Year" ? 0 : -1;
  if (col < 0) return null;
  const text = rows.find(r => r.element === USGAAP_PL && r.context === "CurrentYearDuration")?.value;
  if (!text) return null;
  const head = text.slice(0, 400);
  const unit = /百万円/.test(head) ? 1e6 : /千円/.test(head) ? 1e3 : null;
  if (unit == null) return null;
  // 「営業利益」の行（営業利益率・営業外は除く）。行の名前の後ろの注記番号を飛ばし、次の項目名の手前までを数字の欄とする
  const m = /営業(?:利益|損益|損失)(?![率外])(?:（[△▲]?損失）)?\s*(?:(?:注|※)[\d０-９]{1,2}(?:[,，、]\s?[\d０-９]{1,2})*\s+)?([△▲\-\d,.\s]+)/.exec(text);
  if (!m) return null;
  const tokens = [...m[1].matchAll(/([△▲-]?)(\d{1,3}(?:,\d{3})+|\d{1,3}\.\d|\d+)/g)]
    .map(t => ({ neg: t[1] !== "", s: t[2] }));
  // 百分比（12.3 の形）を外し、金額だけを残す
  const amounts = tokens.filter(t => !/\./.test(t.s)).map(t => (t.neg ? -1 : 1) * Number(t.s.replace(/,/g, "")));
  if (amounts.length !== 2) return null;
  return amounts[col] * unit;
}

/** その期の値。中心の指標に連結の値があれば連結だけ、なければ単体だけ（1株配当など提出会社の欄の指標は単体）。基準も1つにそろえる */
function valuesFor(rows: XbrlRow[], ctxBase: string): { values: Record<string, number | null>; basis: Basis; standard: string; any: boolean } {
  const basis: Basis = CORE.some(m => pick(rows, m, ctxBase, "Duration", "consolidated") != null) ? "consolidated" : "non_consolidated";
  const gaap = basis === "consolidated" ? gaapFor(rows, ctxBase, basis) : null;
  const values: Record<string, number | null> = {};
  let any = false;
  for (const m of Object.keys(METRICS)) {
    const v = pick(rows, m, ctxBase, "Duration", PARENT_ONLY.has(m) ? "non_consolidated" : basis, PARENT_ONLY.has(m) ? null : gaap);
    values[m] = v;
    if (v != null && !PARENT_ONLY.has(m)) any = true;
  }
  // 主要な経営指標に営業利益がなければ、同じ期・同じ基準の損益計算書の営業利益で補う（上の説明）
  if (values.operatingIncome == null && any) values.operatingIncome = statementOperatingIncome(rows, ctxBase, basis, gaap);
  return { values, basis, standard: gaap ? GAAP_NAMES[gaap] : "Japan GAAP", any };
}

/** 有価証券報告書・半期報告書の CSV の行から、経営指標を取り出す */
export function parseFinancials(rows: XbrlRow[]): Financials {
  const fyEnd = dei(rows, "CurrentFiscalYearEndDateDEI");
  const periodType = dei(rows, "TypeOfCurrentPeriodDEI");
  const out: Financials = { accountingStandard: dei(rows, "AccountingStandardsDEI"), currentFiscalYearEnd: fyEnd, annual: [], interim: null };
  if (periodType === "HY") {
    // 半期: 今期の半期・前年同期・前期（通期）
    const cur = valuesFor(rows, "Interim");
    const prior = valuesFor(rows, "Prior1Interim");
    out.interim = { periodEnd: dei(rows, "CurrentPeriodEndDateDEI"), current: cur.values, priorYearSame: prior.values, basis: cur.basis };
    const py = valuesFor(rows, "Prior1Year");
    if (py.any && fyEnd) out.annual.push({ periodEnd: yearsBefore(fyEnd, 1), basis: py.basis, standard: py.standard, values: py.values });
    return out;
  }
  for (let n = 4; n >= 0; n--) {
    const base = n === 0 ? "CurrentYear" : `Prior${n}Year`;
    const v = valuesFor(rows, base);
    if (!v.any) continue;
    out.annual.push({ periodEnd: fyEnd ? yearsBefore(fyEnd, n) : `FY-${n}`, basis: v.basis, standard: v.standard, values: v.values });
  }
  return out;
}

/** 会社ごとの記録（店が返す形） */
export interface CompanyFinancials {
  edinetCode: string;
  secCode: string | null;
  name: string;
  nameEn: string | null;
  accountingStandard: string | null;
  annual: FiscalYear[];
  annualSource: { docId: string; docType: string; submittedAt: string } | null;
  interim: (Financials["interim"] & { docId: string; submittedAt: string }) | null;
  /** 前期比（直近2期の売上・純利益の増減率 %） */
  growth: { revenuePct: number | null; netIncomePct: number | null };
  updatedAt: string;
}

export function growthOf(annual: FiscalYear[]): CompanyFinancials["growth"] {
  const [a, b] = annual.slice(-2);
  // 連結と単体、会計基準をまたぐ増減は出さない
  if (a && b && (a.basis !== b.basis || a.standard !== b.standard)) return { revenuePct: null, netIncomePct: null };
  const g = (k: string) => {
    const x = a?.values[k];
    const y = b?.values[k];
    return x != null && y != null && x !== 0 ? Math.round(((y - x) / Math.abs(x)) * 1000) / 10 : null;
  };
  return annual.length >= 2 ? { revenuePct: g("revenue"), netIncomePct: g("netIncome") } : { revenuePct: null, netIncomePct: null };
}
