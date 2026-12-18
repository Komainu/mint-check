/**
 * 9号商品 Japan Share Buyback Watch の読み取り部分（外に接続しない純粋な関数）。
 * EDINET の自己株券買付状況報告書（毎月提出、とその訂正）の XBRL→CSV から、自社株買いの枠・期間・累計の取得・保有状況を取り出す。
 * 表は文字だけのテキストブロックで、数字がつながって入っている（例「2,319,0009,999,923,200」）。
 * 株数と金額の組は「1株あたりの値段がもっともらしい」切り方を選んで読む。読めないものは null にする（推測で埋めない）。
 * 「買うべきか」などの判断はしない（投資助言にしない）。
 */
import type { XbrlRow } from "../japan-ipo-facts/parse";

export type { XbrlRow };

export interface Pair {
  shares: number | null;
  amountYen: number | null;
}

export interface BuybackProgram {
  /** 決議した機関（取締役会か株主総会） */
  by: "board" | "shareholders";
  /** 決議の日（複数あれば最初の日） */
  resolvedOn: string | null;
  /** 枠を広げたなど、後から重ねて決議した日（「2026年8月4日および2026年11月5日」の2つめ以降） */
  amendedOn?: string[];
  /** 取得期間 */
  period: { from: string | null; to: string | null };
  /** 届出の終わりの年が始まりより前だったので、翌年として読んだ */
  periodYearFixed?: boolean;
  /** 決議の上限（株数・金額）。書いていなければ null */
  limit: Pair;
  /** 報告月の取得 */
  month: Pair;
  /** 報告月末までの累計の取得 */
  cumulative: Pair;
}

export interface BuybackReport {
  /** 報告期間（ふつう1か月） */
  reportingPeriod: { from: string | null; to: string | null };
  /** 表の「YYYY年M月D日現在」（報告期間の書き誤りに備えて、記録の月はこちらを使う） */
  asOf: string | null;
  companyName: string | null;
  companyNameEn: string | null;
  programs: BuybackProgram[];
  /** 報告月末の発行済株式総数と保有自己株式数 */
  issuedShares: number | null;
  treasuryShares: number | null;
  /** 報告月に処分した自己株式（株数）。なければ 0、読めなければ null */
  disposedShares: number | null;
}

/** 全角の数字・記号を半角に、空白を1つに */
export function norm(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[〜～]/g, "~")
    .replace(/[―‐—–−]/g, "-")
    .replace(/令和\s*(\d+|元)\s*年/g, (_, n: string) => `${2018 + (n === "元" ? 1 : Number(n))}年`)
    .replace(/\s+/g, " ");
}

/** 表の中の注の印「(注1)」「※2」を消す（数字と間違えないように） */
const dropNotes = (s: string) => s.replace(/\(\s*注\s*\d+\s*\)/g, " ").replace(/※\s*\d*/g, " ");

const DATE = String.raw`(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日`;
const iso = (y: string, m: string, d: string) => `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
function firstDate(s: string): string | null {
  const m = new RegExp(DATE).exec(s);
  return m ? iso(m[1], m[2], m[3]) : null;
}

/** 1株（1口）あたりの値段の上限（円）。これより高い切り方は採らない */
const MAX_PRICE = 3_000_000;
const GROUPED = /^(0|[1-9]\d{0,2}(,\d{3})*)$/;
const PLAIN = /^(0|[1-9]\d*)$/;
const num = (s: string) => Number(s.replace(/,/g, ""));

/**
 * 株数と金額がつながった数字の並び（例「2,319,0009,999,923,200」）を2つに切る。
 * 切り方が何通りかあるときは、1株あたりの値段が ref（円）に近いものを選ぶ。
 */
export function splitPair(run: string, ref: number | null = null): [number, number] | null {
  const cands: [number, number][] = [];
  for (let i = 1; i < run.length; i++) {
    const a = run.slice(0, i);
    const b = run.slice(i);
    if (!GROUPED.test(a) || !GROUPED.test(b)) continue;
    const x = num(a);
    const y = num(b);
    // 株数0なら金額も0。値段は 1円〜1000万円/株に収まるもの
    if (x === 0 ? y !== 0 : y / x < 1 || y / x > MAX_PRICE) continue;
    cands.push([x, y]);
  }
  if (!cands.length) return null;
  if (cands.length === 1 || !ref) return cands[0];
  const dist = (c: [number, number]) => (c[0] === 0 ? Infinity : Math.abs(Math.log(c[1] / c[0] / ref)));
  return cands.reduce((best, c) => (dist(c) < dist(best) ? c : best));
}

const EMPTY = /^[\s\-~()上限株円口・:*をとする注]*$/;
const single = (r: string) => GROUPED.test(r) || PLAIN.test(r);

/**
 * label の直後の「株数・金額」の組を読む。stop より後ろは見ない。
 * 数字がなく「―」だけなら取得なし（0・0）。小数や % が続く（割合を書いた欄）なら読まない（null）。
 */
export function pairAfter(text: string, label: RegExp, ref: number | null = null, stop?: RegExp): Pair | null {
  const m = label.exec(text);
  if (!m) return null;
  let rest = text.slice(m.index + m[0].length);
  if (stop) {
    const s = stop.exec(rest);
    if (s) rest = rest.slice(0, s.index);
  }
  const d = /\d/.exec(rest);
  if (!d) return EMPTY.test(rest) ? { shares: 0, amountYen: 0 } : null;
  const before = rest.slice(0, d.index);
  if (!EMPTY.test(before)) return null;
  const run1 = /^[\d,]+/.exec(rest.slice(d.index))![0].replace(/,$/, "");
  const after = rest.slice(d.index + run1.length);
  if (/^[.%]/.test(after)) return null;
  // 2つが空白や「(上限)」「株を上限とする」で分かれている形
  const m2 = /^([^\d]{1,16}?)([\d,]+)/.exec(after);
  if (m2 && EMPTY.test(m2[1]) && single(run1) && single(m2[2].replace(/,$/, "")) && !/^[.%]/.test(after.slice(m2[0].length)))
    return { shares: num(run1), amountYen: num(m2[2]) };
  const split = splitPair(run1, ref);
  if (split) return { shares: split[0], amountYen: split[1] };
  // 片方だけの形（「上限なし」「-」）
  if (single(run1)) {
    if (/なし|-/.test(after.slice(0, 16))) return { shares: num(run1), amountYen: null };
    if (/-/.test(before)) return { shares: null, amountYen: num(run1) };
  }
  return null;
}

const price = (p: Pair) => (p.shares && p.amountYen ? p.amountYen / p.shares : null);

/** 届出に書いてある進捗(%)の欄の文字（数字がつながっていることが多い） */
function statedProgress(seg: string): string | null {
  const m = /進捗(?:状況)?\s*\(%\)?\s*([\d.,%\s]{3,40})/.exec(seg);
  return m ? m[1].replace(/[\s%]/g, "") : null;
}
/** 株数の進捗(%)が、届出の欄の先頭と合うか（小数1桁か2桁） */
function matchesStated(limit: Pair, cum: Pair, stated: string): boolean {
  if (!limit.shares || cum.shares == null) return false;
  const pct = (cum.shares / limit.shares) * 100;
  return [pct.toFixed(2), pct.toFixed(1), (Math.floor(pct * 100) / 100).toFixed(2), (Math.floor(pct * 10) / 10).toFixed(1)].some(x => stated.startsWith(x));
}

/** from より後で、括弧の深さが 0 に戻る「)」の位置（期間は「(取得期間 …)」の中にある）。なければ -1 */
function closingParen(t: string, from: number): number {
  let depth = 0;
  for (let i = from; i < t.length; i++) {
    if (t[i] === "(") depth++;
    else if (t[i] === ")") {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

/** 取得の状況のテキストブロック1つから、決議ごとの枠と取得を読む */
export function parsePrograms(block: string | null, by: BuybackProgram["by"]): BuybackProgram[] {
  if (!block) return [];
  const t = dropNotes(norm(block));
  if (!/決議状況/.test(t)) return [];
  const out: BuybackProgram[] = [];
  const starts: number[] = [];
  const re = /決議状況/g;
  for (let m; (m = re.exec(t)); ) starts.push(m.index);
  starts.forEach((s, i) => {
    // 決議の日は「取締役会(2026年10月28日)での決議状況」の形で、直前に書いてある
    const head = t.slice(Math.max(0, s - 80), s);
    const seg = t.slice(s, starts[i + 1] ?? t.length);
    const rd = new RegExp(`${DATE}[^年]{0,12}$`).exec(head);
    // 「取締役会(2026年8月4日および2026年11月5日)での決議状況」のように日が並ぶときは、最初の日が決議の日、残りは後からの決議
    const open = head.lastIndexOf("(");
    const inParen = open >= 0 ? /^\(([^()]*)\)[^年()]{0,12}$/.exec(head.slice(open)) : null;
    const dates = inParen ? [...inParen[1].matchAll(new RegExp(DATE, "g"))].map((m) => iso(m[1], m[2], m[3])) : [];
    const pm = new RegExp(`取得(?:期間|日)\\s*:?\\s*${DATE}(?:\\s*(?:から)?\\s*[~-]\\s*${DATE}(?:\\s*まで)?)?`).exec(seg);
    // 1日だけの期間（「取得期間 2026年12月1日」）は from = to
    const period = pm ? { from: iso(pm[1], pm[2], pm[3]), to: pm[4] ? iso(pm[4], pm[5], pm[6]) : iso(pm[1], pm[2], pm[3]) } : { from: null, to: null };
    // 終わりの年が始まりより前（届出の年の書き違い）は、翌年として読む
    let periodYearFixed = false;
    if (period.from && period.to && period.to < period.from) {
      const next = `${Number(period.to.slice(0, 4)) + 1}${period.to.slice(4)}`;
      if (next >= period.from) {
        period.to = next;
        periodYearFixed = true;
      }
    }
    // 上限は期間の「)」の後（期間がなければ「決議状況」の後）
    // 期間の括弧の中に別の括弧（「決算期(四半期決算期を含む)末日…を除く」）があるので、対になる「)」を探す
    const limitFrom = pm ? closingParen(seg, pm.index + pm[0].length) : -1;
    const limitText = limitFrom >= 0 ? seg.slice(limitFrom + 1) : seg.slice("決議状況".length);
    const stop = /報告月|累[計積]|進捗/;
    let limit = pairAfter(limitText, /^/, null, stop) ?? { shares: null, amountYen: null };
    const cumulative = pairAfter(seg, /累[計積]取得自己(?:株式|投資口)(?:数)?/, price(limit), /自己(?:株式|投資口)(?:の)?取得の進捗|進捗|\(注/) ?? { shares: null, amountYen: null };
    // 「(注)3」のように注の番号が上限の数字の直前に付いた形は、届出の進捗(%)と合う方を採る
    const noted = /^\s*\(\s*注\s*\)\s*\d(?=\d)/.exec(limitText);
    if (noted) {
      const alt = pairAfter(limitText.slice(noted[0].length), /^/, null, stop);
      const stated = statedProgress(seg);
      if (alt && stated && matchesStated(alt, cumulative, stated) && !matchesStated(limit, cumulative, stated)) limit = alt;
    }
    const ref0 = price(limit);
    const ref = price(cumulative) ?? ref0;
    // 報告月の計。「計」の行がなく、日ごとの取得も書いていなければ取得なし
    const win = seg.slice(0, /報告月末|累[計積]/.exec(seg)?.index ?? seg.length);
    // 「計」は最後のものを使う（「計 10月合計 0 0」のような書き方がある）
    const totals = [...win.matchAll(/(?:\d{1,2}月\s*)?合計|(?<![累合])計(?!画)/g)];
    const lastTotal = totals.at(-1);
    let month = lastTotal ? pairAfter(win.slice(lastTotal.index), /^\S*?計/, ref) : null;
    if (!month && !lastTotal && !/\d{1,2}月\s*\d{1,2}日\s*[\d,]{2,}/.test(win.slice(win.indexOf("報告月") + 1))) month = { shares: 0, amountYen: 0 };
    month ??= { shares: null, amountYen: null };
    // 注記の中の「…での決議状況」の欄、のような言及は決議ではない（期間・上限・累計のどれも読めない）
    if (!period.to && limit.shares == null && limit.amountYen == null && cumulative.shares == null) return;
    out.push({ by, resolvedOn: dates.length > 1 ? dates[0] : rd ? iso(rd[1], rd[2], rd[3]) : null, ...(dates.length > 1 ? { amendedOn: dates.slice(1) } : {}), period, ...(periodYearFixed ? { periodYearFixed } : {}), limit, month, cumulative });
  });
  return out;
}

function textOf(rows: XbrlRow[], name: string): string | null {
  const r = rows.find(x => x.element.endsWith(":" + name));
  return r ? r.value : null;
}

/** 保有状況: 発行済株式総数と保有自己株式数 */
export function parseHolding(block: string | null): { issuedShares: number | null; treasuryShares: number | null } {
  if (!block) return { issuedShares: null, treasuryShares: null };
  const t = norm(block);
  const n = (re: RegExp) => {
    const m = re.exec(t);
    return m ? (m[1] === "-" ? 0 : num(m[1])) : null;
  };
  return {
    issuedShares: n(/発行済み?(?:株式|投資口)(?:の)?総数\s*(?:\([^)]{0,30}\))?\s*(\d{1,3}(?:,\d{3})+|\d+|-)/),
    treasuryShares: n(/保有自己(?:株式|投資口)(?:の)?数\s*(?:\([^)]{0,30}\))?\s*(\d{1,3}(?:,\d{3})+|\d+|-)/),
  };
}

/** 処理状況: 報告月に処分した株数の計。「該当事項はありません」なら 0 */
export function parseDisposed(block: string | null): number | null {
  if (!block) return null;
  const t = dropNotes(norm(block));
  if (/該当事項は(?:ありません|ない)/.test(t)) return 0;
  const m = /(?<!累)計\s*-?\s*(\d[\d,]*)/.exec(t);
  if (!m) return null;
  const run = m[1];
  // 「計-4,10010,787,100」→ 株数・金額の組の前半
  const s = splitPair(run);
  if (s) return s[0];
  return GROUPED.test(run) || PLAIN.test(run) ? num(run) : null;
}

function asOfDate(rows: XbrlRow[]): string | null {
  for (const name of ["HoldingOfTreasurySharesTextBlock", "AcquisitionsByResolutionOfBoardOfDirectorsMeetingTextBlock", "AcquisitionsOfTreasurySharesTextBlock"]) {
    const m = new RegExp(`${DATE}\\s*現在`).exec(norm(textOf(rows, name) ?? ""));
    if (m) return iso(m[1], m[2], m[3]);
  }
  return null;
}

export function parseReport(rows: XbrlRow[]): BuybackReport {
  const rp = norm(textOf(rows, "ReportingPeriodCoverPage") ?? "");
  const pm = new RegExp(`${DATE}[^年]*?${DATE}`).exec(rp);
  const holding = parseHolding(textOf(rows, "HoldingOfTreasurySharesTextBlock"));
  return {
    reportingPeriod: pm ? { from: iso(pm[1], pm[2], pm[3]), to: iso(pm[4], pm[5], pm[6]) } : { from: firstDate(rp), to: null },
    asOf: asOfDate(rows),
    companyName: textOf(rows, "CompanyNameCoverPage") ?? textOf(rows, "FilerNameInJapaneseDEI"),
    companyNameEn: textOf(rows, "CompanyNameInEnglishCoverPage") ?? textOf(rows, "FilerNameInEnglishDEI"),
    programs: [
      ...parsePrograms(textOf(rows, "AcquisitionsByResolutionOfShareholdersMeetingTextBlock"), "shareholders"),
      ...parsePrograms(textOf(rows, "AcquisitionsByResolutionOfBoardOfDirectorsMeetingTextBlock"), "board"),
      // 投資法人（リート）は「役員会」の決議で、項目名が違う
      ...parsePrograms(textOf(rows, "AcquisitionsOfTreasurySharesTextBlock"), "board"),
    ],
    ...holding,
    disposedShares: parseDisposed(textOf(rows, "DisposalsOfTreasurySharesTextBlock")),
  };
}
