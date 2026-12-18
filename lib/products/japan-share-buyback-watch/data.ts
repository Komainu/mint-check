/**
 * 9号 Japan Share Buyback Watch のデータの形（同期と店の両方が使う、外に接続しない純粋な関数）。
 * 同期（scripts/buyback-sync.ts、GitHub Actions）が枝 buyback-data に
 *   index.json   … 会社ごとの最新の報告の要約（一覧と証券コードの引き当てに使う。小さく保つ）
 *   c/<EDINETコード>.json … 会社ごとの詳しい記録（決議ごとの枠・累計・月ごとの取得の履歴・書類番号）
 * を書く。店はこれを読むだけ（Workers の CPU 制限のため）。
 */
import type { BuybackProgram, BuybackReport, Pair } from "./parse";

export interface StoredReport {
  docId: string;
  docType: "status_report" | "amended_status_report";
  submittedAt: string;
  report: BuybackReport;
}

export interface CompanyRecord {
  edinetCode: string;
  secCode: string | null;
  name: string;
  nameEn: string | null;
  /** 報告期間の終わりの日 → その期間の最新の報告（訂正があれば訂正後） */
  reports: Record<string, StoredReport>;
}

/** 一覧用の1社分（キーは短く） */
export interface IndexRow {
  /** EDINET コード */
  e: string;
  /** 証券コード（4桁） */
  s: string | null;
  n: string;
  ne: string | null;
  /** 最新の報告期間の終わり */
  a: string;
  /** 最新の報告の提出日時 */
  f: string;
  /** 決議ごと: [取得期間の始め, 終わり, 上限株数, 上限金額, 累計株数, 累計金額, 当月株数, 当月金額] */
  p: [string | null, string | null, number | null, number | null, number | null, number | null, number | null, number | null][];
  /** 発行済株式総数・保有自己株式数 */
  i: number | null;
  t: number | null;
}

export interface BuybackIndex {
  version: 1;
  generatedAt: string;
  source: string;
  companies: IndexRow[];
}

const pct = (a: number | null, b: number | null) => (a != null && b ? Math.round((a / b) * 10000) / 100 : null);

export type ProgramStatus = "upcoming" | "active" | "completed" | "ended";

/** 取得期間と進み具合から状態を決める（today は JST の YYYY-MM-DD） */
export function programStatus(p: { period: { from: string | null; to: string | null }; limit: Pair; cumulative: Pair }, today: string): ProgramStatus {
  const sp = pct(p.cumulative.shares, p.limit.shares);
  const ap = pct(p.cumulative.amountYen, p.limit.amountYen);
  if ((sp != null && sp >= 99.5) || (ap != null && ap >= 99.5)) return "completed";
  if (p.period.from && today < p.period.from) return "upcoming";
  if (p.period.to && today > p.period.to) return "ended";
  return "active";
}

/** 買い手に返す形の決議1つ分 */
export function programView(p: Pick<BuybackProgram, "by" | "resolvedOn" | "amendedOn" | "period" | "periodYearFixed" | "limit" | "month" | "cumulative">, today: string) {
  const status = programStatus(p, today);
  const daysLeft = p.period.to && status === "active" ? Math.round((Date.parse(p.period.to) - Date.parse(today)) / 86_400_000) : null;
  return {
    status,
    resolvedBy: p.by === "board" ? "board_of_directors" : "shareholders_meeting",
    resolvedOn: p.resolvedOn,
    ...(p.amendedOn?.length ? { amendedOn: p.amendedOn } : {}),
    period: p.period,
    ...(p.periodYearFixed ? { periodNote: "The filing's end year was earlier than its start; read as the following year." } : {}),
    daysLeft,
    limit: p.limit,
    acquiredToDate: p.cumulative,
    acquiredInReportMonth: p.month,
    progressPct: { shares: pct(p.cumulative.shares, p.limit.shares), amount: pct(p.cumulative.amountYen, p.limit.amountYen) },
    avgPriceYen: p.cumulative.shares && p.cumulative.amountYen ? Math.round(p.cumulative.amountYen / p.cumulative.shares) : null,
  };
}

const sortedReports = (c: CompanyRecord) => Object.entries(c.reports).sort(([a], [b]) => a.localeCompare(b));

export function indexRow(c: CompanyRecord): IndexRow | null {
  const last = sortedReports(c).at(-1);
  if (!last) return null;
  const [asOf, r] = last;
  return {
    e: c.edinetCode,
    s: c.secCode,
    n: c.name,
    ne: c.nameEn,
    a: asOf,
    f: r.submittedAt,
    p: r.report.programs.map(p => [p.period.from, p.period.to, p.limit.shares, p.limit.amountYen, p.cumulative.shares, p.cumulative.amountYen, p.month.shares, p.month.amountYen]),
    i: r.report.issuedShares,
    t: r.report.treasuryShares,
  };
}

/** 一覧の1行を、決議ごとの形に戻す */
export function rowPrograms(row: IndexRow) {
  return row.p.map(x => ({
    by: "board" as const,
    resolvedOn: null,
    period: { from: x[0], to: x[1] },
    limit: { shares: x[2], amountYen: x[3] },
    cumulative: { shares: x[4], amountYen: x[5] },
    month: { shares: x[6], amountYen: x[7] },
  }));
}

/** 会社ごとの詳しい記録（c/<EDINETコード>.json） */
export function companyDetail(c: CompanyRecord, today: string) {
  const reports = sortedReports(c);
  const [asOf, last] = reports.at(-1)!;
  const r = last.report;
  return {
    company: { name: c.name, nameEn: c.nameEn, edinetCode: c.edinetCode, secCode: c.secCode },
    latestReport: { docId: last.docId, docType: last.docType, submittedAt: last.submittedAt, reportingPeriod: r.reportingPeriod, asOf },
    programs: r.programs.map(p => programView(p, today)),
    treasury: { asOf, issuedShares: r.issuedShares, treasuryShares: r.treasuryShares, treasuryPct: pct(r.treasuryShares, r.issuedShares), disposedInReportMonth: r.disposedShares },
    monthlyHistory: reports.map(([to, x]) => {
      const known = x.report.programs.filter(p => p.month.shares != null);
      return {
        month: to.slice(0, 7),
        sharesAcquired: known.length ? known.reduce((s, p) => s + (p.month.shares ?? 0), 0) : null,
        amountYen: known.length ? known.reduce((s, p) => s + (p.month.amountYen ?? 0), 0) : null,
        treasuryShares: x.report.treasuryShares,
        docId: x.docId,
      };
    }),
  };
}
