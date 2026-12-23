/**
 * 16号商品 Japan Stock Screener の組み立てと絞り込み（外に接続しない純粋な関数）。
 * 元は11号 Japan Company Financials の枝 fin-data（会社ごとの最大5期分）。各社の最新の通期1行に、前期比・連続増配の年数・
 * 半期の前年同期比などの計算を足し、全社を1つのファイル（枝 screen-data の screen.json）にする。業種は EDINET コード一覧の「提出者業種」。
 * 数字は届出どおり。1株配当は株式分割で調整しない。良い悪い・割安割高は言わない（投資助言にしない）。
 */
import type { CompanyFinancials, FiscalYear } from "../japan-company-financials/parse";

/* 項目の一覧は下。数字の項目は where と sort で使える */

/** 一覧の項目。並びは screen.json の行（配列）の並び。数字の項目は where と sort で使える */
export const TEXT_FIELDS = ["edinetCode", "secCode", "name", "nameEn", "sector", "sectorEn", "standard", "basis", "periodEnd"] as const;
export const NUMBER_FIELDS = [
  "revenue",
  "operatingIncome",
  "ordinaryIncome",
  "netIncome",
  "equity",
  "totalAssets",
  "equityRatio",
  "roe",
  "eps",
  "bps",
  "dividendPerShare",
  "payoutRatio",
  "per",
  "operatingCashFlow",
  "freeCashFlow",
  "cash",
  "employees",
  "operatingMargin",
  "netMargin",
  "revenueGrowth",
  "operatingIncomeGrowth",
  "netIncomeGrowth",
  "dividendGrowth",
  "dividendIncreaseYears",
  "revenueCagr",
  "years",
  "halfRevenueGrowth",
  "halfNetIncomeGrowth",
] as const;
export const FIELDS = [...TEXT_FIELDS, "halfPeriodEnd", ...NUMBER_FIELDS] as const;
export type NumberField = (typeof NUMBER_FIELDS)[number];
export type ScreenRecord = Record<(typeof FIELDS)[number], string | number | null>;

/**
 * 保存の形（Workers の CPU 制限のため、大きな JSON を読まない）:
 * - screen.bin: Float64（リトルエンディアン）の列ごとの並び。列は NUM_COLUMNS の順、各列 count 個。値がないところは NaN
 * - screen.tsv: 1行1社「EDINETコード\t証券コード\t社名\t英語名\t検索用の名前」（行の順は screen.bin と同じ。検索用は norm した社名と英語名）
 * - screen.json: 下の ScreenMeta（小さい）
 * 日付（periodEnd・halfPeriodEnd）は yyyymmdd の数、業種・会計基準・連結/単体は名前の一覧の番号で持つ。
 */
export const NUM_COLUMNS = [...NUMBER_FIELDS, "periodEnd", "halfPeriodEnd", "sector", "standard", "basis"] as const;
export type ScreenMeta = {
  version: 1;
  generatedAt: string;
  /** 元の fin-data の更新時刻 */
  finUpdatedAt: string;
  source: string;
  count: number;
  columns: readonly string[];
  sectors: string[];
  standards: string[];
  bases: string[];
};

/** 東証33業種（EDINET の提出者業種）の英語名 */
export const SECTOR_EN: Record<string, string> = {
  "水産・農林業": "Fishery, Agriculture & Forestry",
  鉱業: "Mining",
  建設業: "Construction",
  食料品: "Foods",
  繊維製品: "Textiles & Apparels",
  "パルプ・紙": "Pulp & Paper",
  化学: "Chemicals",
  医薬品: "Pharmaceutical",
  "石油・石炭製品": "Oil & Coal Products",
  ゴム製品: "Rubber Products",
  "ガラス・土石製品": "Glass & Ceramics Products",
  鉄鋼: "Iron & Steel",
  非鉄金属: "Nonferrous Metals",
  金属製品: "Metal Products",
  機械: "Machinery",
  電気機器: "Electric Appliances",
  輸送用機器: "Transportation Equipment",
  精密機器: "Precision Instruments",
  その他製品: "Other Products",
  "電気・ガス業": "Electric Power & Gas",
  陸運業: "Land Transportation",
  海運業: "Marine Transportation",
  空運業: "Air Transportation",
  "倉庫・運輸関連": "Warehousing & Harbor Transportation",
  "倉庫・運輸関連業": "Warehousing & Harbor Transportation",
  "情報・通信業": "Information & Communication",
  卸売業: "Wholesale Trade",
  小売業: "Retail Trade",
  銀行業: "Banks",
  "証券、商品先物取引業": "Securities & Commodity Futures",
  "証券・商品先物取引業": "Securities & Commodity Futures",
  保険業: "Insurance",
  その他金融業: "Other Financing Business",
  不動産業: "Real Estate",
  サービス業: "Services",
};

/** 名前の比べ方（社名の「株式会社」・英語の Co., Ltd. などを除く）。| は区切りに使うので除く */
export const norm = (t: string) =>
  t
    .normalize("NFKC")
    .toLowerCase()
    .replace(/株式会社|\(株\)|\s|,|\.|&|\||co(rporation)?|ltd|inc/g, "");

const round = (n: number, d = 1) => {
  const f = 10 ** d;
  return Math.round(n * f) / f;
};
/** 増減率 %。前の値が正でないとき・どちらかが無いときは null */
export function pct(cur: number | null | undefined, prev: number | null | undefined): number | null {
  if (cur == null || prev == null || !(prev > 0)) return null;
  return round(((cur - prev) / prev) * 100);
}
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
/** 2つの期が「ふつうの1年」（期末の間が350〜380日）か */
const fullYearApart = (a: string, b: string) => {
  const d = days(a, b);
  return d >= 350 && d <= 380;
};
/** 前の期と比べてよいか: 1年おき・同じ基準（連結か単体）・同じ会計基準 */
const comparable = (prev: FiscalYear, cur: FiscalYear) =>
  prev.basis === cur.basis && prev.standard === cur.standard && fullYearApart(prev.periodEnd, cur.periodEnd);

/**
 * 連続増配の年数: 最新期から1年ずつさかのぼり、1株配当が前期より増えた年が何年続いたか（最大4、5期分のため）。
 * 1株配当は提出会社の値なので連結・単体の違いは見ない。期末の間が1年でないところで止まる。分割の調整はしない。
 */
export function dividendIncreaseYears(annual: FiscalYear[]): number | null {
  const last = annual.at(-1);
  if (!last || last.values.dividendPerShare == null) return null;
  let n = 0;
  for (let i = annual.length - 1; i > 0; i--) {
    const cur = annual[i].values.dividendPerShare;
    const prev = annual[i - 1].values.dividendPerShare;
    if (cur == null || prev == null || !fullYearApart(annual[i - 1].periodEnd, annual[i].periodEnd)) break;
    if (cur > prev) n++;
    else break;
  }
  return n;
}

/** 売上の年平均成長率 %（同じ基準・会計基準で1年おきに続く期だけ、3期以上のとき） */
export function revenueCagr(annual: FiscalYear[]): number | null {
  let i = annual.length - 1;
  if (i < 0) return null;
  while (i > 0 && comparable(annual[i - 1], annual[i])) i--;
  const first = annual[i];
  const last = annual.at(-1)!;
  const years = annual.length - 1 - i;
  if (years < 2) return null;
  const a = first.values.revenue;
  const b = last.values.revenue;
  if (a == null || b == null || !(a > 0) || !(b > 0)) return null;
  return round(((b / a) ** (1 / years) - 1) * 100);
}

/** 1社分の行を作る。通期の数字がない会社は null */
export function buildRecord(c: CompanyFinancials, sector: string | null): ScreenRecord | null {
  const annual = c.annual ?? [];
  const last = annual.at(-1);
  if (!last) return null;
  const prev = annual.length > 1 ? annual[annual.length - 2] : null;
  const v = last.values;
  const cmp = prev && comparable(prev, last) ? prev.values : null;
  const fcf = v.operatingCashFlow != null && v.investingCashFlow != null ? v.operatingCashFlow + v.investingCashFlow : null;
  const margin = (x: number | null | undefined) => (x != null && v.revenue != null && v.revenue > 0 ? round((x / v.revenue) * 100) : null);
  // 半期: 通期より新しい半期報告書だけ（前年同期と同じ基準の値）
  const h = c.interim && c.interim.periodEnd && c.interim.periodEnd > last.periodEnd ? c.interim : null;
  const rec: ScreenRecord = {
    edinetCode: c.edinetCode,
    secCode: c.secCode,
    name: c.name,
    nameEn: c.nameEn,
    sector,
    sectorEn: sector ? (SECTOR_EN[sector] ?? null) : null,
    standard: last.standard,
    basis: last.basis,
    periodEnd: last.periodEnd,
    halfPeriodEnd: h?.periodEnd ?? null,
    revenue: v.revenue ?? null,
    operatingIncome: v.operatingIncome ?? null,
    ordinaryIncome: v.ordinaryIncome ?? null,
    netIncome: v.netIncome ?? null,
    equity: v.equity ?? null,
    totalAssets: v.totalAssets ?? null,
    equityRatio: v.equityRatio ?? null,
    roe: v.roe ?? null,
    eps: v.eps ?? null,
    bps: v.bps ?? null,
    dividendPerShare: v.dividendPerShare ?? null,
    payoutRatio: v.payoutRatio ?? null,
    per: v.per ?? null,
    operatingCashFlow: v.operatingCashFlow ?? null,
    freeCashFlow: fcf,
    cash: v.cash ?? null,
    employees: v.employees ?? null,
    operatingMargin: margin(v.operatingIncome),
    netMargin: margin(v.netIncome),
    revenueGrowth: cmp ? pct(v.revenue, cmp.revenue) : null,
    operatingIncomeGrowth: cmp ? pct(v.operatingIncome, cmp.operatingIncome) : null,
    netIncomeGrowth: cmp ? pct(v.netIncome, cmp.netIncome) : null,
    dividendGrowth: prev && fullYearApart(prev.periodEnd, last.periodEnd) ? pct(v.dividendPerShare, prev.values.dividendPerShare) : null,
    dividendIncreaseYears: dividendIncreaseYears(annual),
    revenueCagr: revenueCagr(annual),
    years: annual.length,
    halfRevenueGrowth: h ? pct(h.current.revenue, h.priorYearSame.revenue) : null,
    halfNetIncomeGrowth: h ? pct(h.current.netIncome, h.priorYearSame.netIncome) : null,
  };
  return rec;
}

const dateNum = (d: unknown) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? +d.replaceAll("-", "") : NaN);
const numDate = (n: number) => (Number.isFinite(n) ? `${String(n).slice(0, 4)}-${String(n).slice(4, 6)}-${String(n).slice(6, 8)}` : null);
const clean = (t: unknown) => String(t ?? "").replace(/[\t\r\n]/g, " ");

/** 全社の記録を保存の形にする */
export function encode(
  recs: ScreenRecord[],
  base: Omit<ScreenMeta, "count" | "columns" | "sectors" | "standards" | "bases">,
): { meta: ScreenMeta; bin: Uint8Array; tsv: string } {
  const n = recs.length;
  const sectors = [...new Set(recs.map(r => r.sector).filter((x): x is string => typeof x === "string"))].sort();
  const standards = [...new Set(recs.map(r => r.standard).filter((x): x is string => typeof x === "string"))].sort();
  const bases = [...new Set(recs.map(r => r.basis).filter((x): x is string => typeof x === "string"))].sort();
  const f = new Float64Array(n * NUM_COLUMNS.length).fill(NaN);
  NUM_COLUMNS.forEach((col, ci) => {
    for (let i = 0; i < n; i++) {
      const r = recs[i];
      let v: number;
      if (col === "periodEnd" || col === "halfPeriodEnd") v = dateNum(r[col]);
      else if (col === "sector") v = r.sector == null ? NaN : sectors.indexOf(r.sector as string);
      else if (col === "standard") v = r.standard == null ? NaN : standards.indexOf(r.standard as string);
      else if (col === "basis") v = r.basis == null ? NaN : bases.indexOf(r.basis as string);
      else v = typeof r[col] === "number" ? (r[col] as number) : NaN;
      f[ci * n + i] = v;
    }
  });
  const tsv = recs
    .map(r => [r.edinetCode, r.secCode, r.name, r.nameEn, `${norm(String(r.name ?? ""))}|${norm(String(r.nameEn ?? ""))}`].map(clean).join("\t"))
    .join("\n");
  return { meta: { ...base, count: n, columns: NUM_COLUMNS, sectors, standards, bases }, bin: new Uint8Array(f.buffer), tsv };
}

/** 読んだ形。列は Float64Array の切り出し（コピーしない） */
export type Table = { meta: ScreenMeta; n: number; col: Record<(typeof NUM_COLUMNS)[number], Float64Array>; lines: string[] };

export function decode(meta: ScreenMeta, bin: ArrayBuffer, tsv: string): Table {
  if (meta.columns.join() !== NUM_COLUMNS.join()) throw new Error("unexpected columns");
  const n = meta.count;
  if (bin.byteLength !== n * NUM_COLUMNS.length * 8) throw new Error(`unexpected size ${bin.byteLength}`);
  const all = new Float64Array(bin);
  const col = {} as Table["col"];
  NUM_COLUMNS.forEach((c, ci) => (col[c] = all.subarray(ci * n, (ci + 1) * n)));
  const lines = tsv.split("\n");
  if (lines.length !== n) throw new Error(`unexpected lines ${lines.length}`);
  return { meta, n, col, lines };
}

const num = (v: number) => (Number.isFinite(v) ? v : null);
/** 1社分を返事の形にする */
export function toRecord(t: Table, i: number): ScreenRecord {
  const [edinetCode, secCode, name, nameEn] = t.lines[i].split("\t");
  const sector = num(t.col.sector[i]) == null ? null : t.meta.sectors[t.col.sector[i]];
  const rec = {
    edinetCode,
    secCode: secCode || null,
    name,
    nameEn: nameEn || null,
    sector,
    sectorEn: sector ? (SECTOR_EN[sector] ?? null) : null,
    standard: num(t.col.standard[i]) == null ? null : t.meta.standards[t.col.standard[i]],
    basis: num(t.col.basis[i]) == null ? null : t.meta.bases[t.col.basis[i]],
    periodEnd: numDate(t.col.periodEnd[i]),
    halfPeriodEnd: numDate(t.col.halfPeriodEnd[i]),
  } as ScreenRecord;
  for (const f of NUMBER_FIELDS) rec[f] = num(t.col[f][i]);
  return rec;
}

export type Condition = { field: NumberField | "periodEnd"; op: ">=" | "<=" | ">" | "<" | "="; value: number | string };

/** where を読む: "roe>=10,equityRatio>=40,periodEnd>=2026-03-31"。カンマかセミコロンで区切る */
export function parseWhere(where: string): { ok: true; conds: Condition[] } | { ok: false; error: string } {
  const conds: Condition[] = [];
  const parts = where
    .split(/[,;]/)
    .map(s => s.trim())
    .filter(Boolean);
  if (parts.length > 12) return { ok: false, error: "where takes at most 12 conditions." };
  for (const p of parts) {
    const m = /^([A-Za-z]+)\s*(>=|<=|>|<|=)\s*(.+)$/.exec(p);
    if (!m) return { ok: false, error: `Could not read condition "${p}". Use field>=number, e.g. roe>=10.` };
    const field = m[1] as Condition["field"];
    const op = m[2] as Condition["op"];
    if (field === "periodEnd") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(m[3].trim())) return { ok: false, error: `periodEnd needs a date, e.g. periodEnd>=2026-03-31.` };
      conds.push({ field, op, value: m[3].trim() });
      continue;
    }
    if (!(NUMBER_FIELDS as readonly string[]).includes(field))
      return { ok: false, error: `Unknown field "${m[1]}". Use one of: periodEnd, ${NUMBER_FIELDS.join(", ")}.` };
    const n = Number(m[3].trim().replace(/_/g, ""));
    if (!Number.isFinite(n)) return { ok: false, error: `"${m[3]}" is not a number in "${p}".` };
    conds.push({ field, op, value: n });
  }
  return { ok: true, conds };
}

function test(v: number, op: Condition["op"], x: number): boolean {
  if (!Number.isFinite(v)) return false;
  return op === ">=" ? v >= x : op === "<=" ? v <= x : op === ">" ? v > x : op === "<" ? v < x : v === x;
}

export type ScreenQuery = {
  conds: Condition[];
  sector?: string;
  standard?: string;
  q?: string;
  sort: NumberField;
  order: "asc" | "desc";
};

/** 絞り込んで並べた行の番号（値がない会社は並べたとき最後、同じ値は証券コード順） */
export function screen(t: Table, query: ScreenQuery): number[] {
  let sectorOk: Set<number> | null = null;
  if (query.sector) {
    const sq = norm(query.sector);
    sectorOk = new Set(t.meta.sectors.map((s, i) => (norm(s).includes(sq) || norm(SECTOR_EN[s] ?? "").includes(sq) ? i : -1)).filter(i => i >= 0));
  }
  const stdIdx = query.standard ? t.meta.standards.indexOf(query.standard) : null;
  const nq = query.q ? norm(query.q) : "";
  const conds = query.conds.map(c => ({ v: t.col[c.field], op: c.op, x: typeof c.value === "string" ? +c.value.replaceAll("-", "") : c.value }));
  const out: number[] = [];
  for (let i = 0; i < t.n; i++) {
    if (sectorOk && !sectorOk.has(t.col.sector[i])) continue;
    if (stdIdx != null && t.col.standard[i] !== stdIdx) continue;
    let ok = true;
    for (const c of conds)
      if (!test(c.v[i], c.op, c.x)) {
        ok = false;
        break;
      }
    if (!ok) continue;
    if (nq) {
      const line = t.lines[i];
      if (!line.slice(line.lastIndexOf("\t") + 1).includes(nq)) continue;
    }
    out.push(i);
  }
  const s = t.col[query.sort];
  const dir = query.order === "asc" ? 1 : -1;
  out.sort((a, b) => {
    const x = s[a];
    const y = s[b];
    const fx = Number.isFinite(x);
    const fy = Number.isFinite(y);
    if (fx && fy && x !== y) return (x - y) * dir;
    if (fx !== fy) return fx ? -1 : 1;
    return a - b;
  });
  return out;
}

/** 会計基準の呼び方を受け付ける形にそろえる（JGAAP → Japan GAAP など） */
export function normStandard(s: string): string | null {
  const t = s.toLowerCase().replace(/[\s_-]/g, "");
  if (["jgaap", "japangaap", "jpgaap"].includes(t)) return "Japan GAAP";
  if (t === "ifrs") return "IFRS";
  if (["usgaap", "usg"].includes(t)) return "US GAAP";
  if (t === "jmis") return "JMIS";
  return null;
}
