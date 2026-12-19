/**
 * 11号商品 Japan Company Financials の読み取り部分（外に接続しない純粋な関数）。
 * EDINET の有価証券報告書（と訂正）・半期報告書の XBRL→CSV の「主要な経営指標等の推移」から、
 * 最大5期分の売上・利益・純資産・総資産・自己資本比率・ROE・EPS・BPS・配当・キャッシュフロー・従業員数を取り出す。
 * 連結があれば連結、なければ単体。銀行・保険の「経常収益」は売上（revenue）として扱う。評価や割安・割高の判断はしない。
 */
import type { XbrlRow } from "../japan-ipo-facts/parse";

export type { XbrlRow };

/** 指標 → 要素名（接頭辞を除く）の候補。上から順に探す（日本基準・IFRS・米国基準・修正国際基準） */
export const METRICS: Record<string, RegExp> = {
  revenue: /^(NetSales|Revenue|Revenues|OperatingRevenue\d?|NetSalesAndOperatingRevenue\d?|OrdinaryIncome)(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  operatingIncome: /^Operating(?:Income|Profit)Loss(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  ordinaryIncome: /^OrdinaryIncomeLossSummaryOfBusinessResults$/,
  profitBeforeTax: /^(ProfitLossBeforeTax|IncomeLossBeforeIncomeTaxes)(IFRS|USGAAP|JMIS)SummaryOfBusinessResults$/,
  netIncome: /^(ProfitLossAttributableToOwnersOfParent|NetIncomeLossAttributableToOwnersOfParent|NetIncomeLoss)(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  comprehensiveIncome: /^(ComprehensiveIncome|ComprehensiveIncomeAttributableToOwnersOfParent)(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  equity: /^(NetAssets|EquityAttributableToOwnersOfParent|TotalEquity)(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  totalAssets: /^TotalAssets(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  equityRatio: /^(EquityToAssetRatio|RatioOfOwnersEquityToGrossAssets|EquityAttributableToOwnersOfParentToTotalAssetsRatio)(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  roe: /^(RateOfReturnOnEquity|RateOfReturnOnEquityAttributableToOwnersOfParent)(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  eps: /^BasicEarningsLossPerShare(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  bps: /^(NetAssetsPerShare|EquityAttributableToOwnersOfParentPerShare|EquityPerShareAttributableToOwnersOfParent)(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  dividendPerShare: /^DividendPaidPerShareSummaryOfBusinessResults$/,
  payoutRatio: /^PayoutRatioSummaryOfBusinessResults$/,
  per: /^PriceEarningsRatio(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  operatingCashFlow: /^(NetCashProvidedByUsedInOperatingActivities|CashFlowsFromUsedInOperatingActivities)(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  investingCashFlow: /^(NetCashProvidedByUsedInInvestingActivities|CashFlowsFromUsedInInvestingActivities)(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  financingCashFlow: /^(NetCashProvidedByUsedInFinancingActivities|CashFlowsFromUsedInFinancingActivities)(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  cash: /^CashAndCashEquivalents(IFRS|USGAAP|JMIS)?SummaryOfBusinessResults$/,
  employees: /^NumberOfEmployees$/,
  sharesIssued: /^TotalNumberOfIssuedSharesSummaryOfBusinessResults$/,
};
/** 割合の指標（XBRL は 0.47 のような小数）→ % にする */
const RATIOS = new Set(["equityRatio", "roe", "payoutRatio"]);

export interface FiscalYear {
  /** 期末日（YYYY-MM-DD） */
  periodEnd: string;
  /** "consolidated" か "non_consolidated"（指標ごとに混ざることがあるので、売上の基準を書く） */
  basis: "consolidated" | "non_consolidated";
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

/** 指標の値を、文脈（期間）ごとに引く。連結（接尾辞なし）を優先し、なければ単体 */
function pick(rows: XbrlRow[], metric: string, ctxBase: string, kind: "Duration" | "Instant"): { v: number | null; basis: "consolidated" | "non_consolidated" | null } {
  const re = METRICS[metric];
  // 会社独自の要素（jpcrp030000-asr_E12345-000:…）にしかない年もあるので、接頭辞は問わない
  const cand = rows.filter(r => !r.element.startsWith("jpdei_cor:") && re.test(r.element.slice(r.element.indexOf(":") + 1)));
  for (const [suffix, basis] of [["", "consolidated"], ["_NonConsolidatedMember", "non_consolidated"]] as const) {
    for (const k of metric === "employees" || metric === "sharesIssued" || /Assets|equity|cash|bps|Ratio/i.test(metric) ? ["Instant", "Duration"] : [kind, kind === "Duration" ? "Instant" : "Duration"]) {
      const hit = cand.find(r => r.context === `${ctxBase}${k}${suffix}` && toNum(r.value) != null);
      if (hit) {
        let v = toNum(hit.value)!;
        if (RATIOS.has(metric)) v = Math.round(v * 10000) / 100;
        return { v, basis };
      }
    }
  }
  return { v: null, basis: null };
}

function valuesFor(rows: XbrlRow[], ctxBase: string): { values: Record<string, number | null>; basis: "consolidated" | "non_consolidated"; any: boolean } {
  const values: Record<string, number | null> = {};
  let basis: "consolidated" | "non_consolidated" = "consolidated";
  let any = false;
  for (const m of Object.keys(METRICS)) {
    const r = pick(rows, m, ctxBase, "Duration");
    values[m] = r.v;
    if (r.v != null) any = true;
    if (m === "revenue" && r.basis) basis = r.basis;
  }
  return { values, basis, any };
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
    if (py.any && fyEnd) out.annual.push({ periodEnd: yearsBefore(fyEnd, 1), basis: py.basis, values: py.values });
    return out;
  }
  for (let n = 4; n >= 0; n--) {
    const base = n === 0 ? "CurrentYear" : `Prior${n}Year`;
    const v = valuesFor(rows, base);
    if (!v.any) continue;
    out.annual.push({ periodEnd: fyEnd ? yearsBefore(fyEnd, n) : `FY-${n}`, basis: v.basis, values: v.values });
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
  const g = (k: string) => {
    const x = a?.values[k];
    const y = b?.values[k];
    return x != null && y != null && x !== 0 ? Math.round(((y - x) / Math.abs(x)) * 1000) / 10 : null;
  };
  return annual.length >= 2 ? { revenuePct: g("revenue"), netIncomePct: g("netIncome") } : { revenuePct: null, netIncomePct: null };
}
