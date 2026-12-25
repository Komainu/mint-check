/**
 * 一回きりの調べ（読むだけ）: 営業利益が空の22社について、有価証券報告書の連結損益計算書の行を全部書き出す。
 * 2回目（2026-12-25）: 名前を予想して拾わない。3回目（同日、残り4社）: 連結の表と本文を名前で選ばずすべて出す。
 *   ①XBRL 本体（type=1）の表示リンク（*_pre.xml）から「連結損益計算書」の表に載る要素を、表の順にすべて取り、
 *     CSV（type=5）の日本語の表示名と当期の金額を付けて出す。
 *   ②連結損益計算書の本表の文章（TextBlock）を、行ごとに分けてそのまま出す（米国基準の会社は表が文章だけのため）。
 * npx tsx scripts/diag-opincome.ts  （鍵は環境変数 EDINET_API_KEY。結果は標準出力だけ、ファイルは作らない）
 * 鍵の扱い: 鍵は URL に入れるだけで表示しない。エラーの文は鍵を *** に置き換えてから出す。出力に鍵の文字列が
 *   含まれていたら止める（出す前に確かめる）。
 * 出典: EDINET（金融庁）、PDL1.0。取得は API のみ。
 */
import { unzipSync } from "fflate";

const API = "https://api.edinet-fsa.go.jp/api/v2";
/** [証券コード, 書類番号]。訂正報告書が入っていた3社は1回目の調べで分かった元の有価証券報告書の番号 */
export const DOCS: [string, string][] = [
  ["7741", "S100Y90T"], ["8001", "S100YA6H"], ["8002", "S100YAY4"], ["8053", "S100YARD"],
];

export type Row = { element: string; label: string; context: string; value: string };

export function parseCsv(text: string): Row[] {
  const rows: string[][] = [];
  let field = "", row: string[] = [], quoted = false;
  const s = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === "\t") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; row.push(field); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.length >= 9 && r[0].includes(":")).map(r => ({ element: r[0], label: r[1], context: r[2], value: r[8] }));
}

/** 連結損益計算書の役割（role）か。単体・包括利益だけの表・注記は外す */
export function isConsolidatedPlRole(role: string): boolean {
  const r = role.split("/").pop() ?? role;
  if (/NonConsolidated|Notes|Segment|Comprehensive(Income)?$|StatementOfComprehensiveIncome(IFRS)?$/i.test(r) && !/ProfitOrLossAndComprehensiveIncome|IncomeAndComprehensiveIncome/i.test(r)) return false;
  return /Consolidated.*(StatementOfProfitOrLoss|StatementsOfIncome|StatementOfIncome|StatementsOfOperations|StatementOfOperations)/i.test(r);
}

/** 3回目（4社だけ）: 表の名前で選ばず、連結の表（role が rol_Consolidated… で単体でないもの）をすべて出す */
export const ALL_CONSOLIDATED = true;
export function isConsolidatedRole(role: string): boolean {
  const r = role.split("/").pop() ?? role;
  return /^rol_.*Consolidated/i.test(r) && !/NonConsolidated/i.test(r);
}
/** 3回目: 連結の本文（TextBlock）をすべて出す（名前で損益計算書を選ばない） */
export const isConsolidatedTextBlock = (r: Row) =>
  /TextBlock$/.test(r.element) && /Consolidated/.test(r.element) && !/NonConsolidated/.test(r.element) && !/NonConsolidated/.test(r.context) && /^(CurrentYear|FilingDate)/.test(r.context);

/** 表示リンクの XML から、連結損益計算書の表に載る要素を表の順に取る（要素は "接頭辞_名前" の形） */
export function plElementsFromPre(xml: string): { role: string; elements: string[] }[] {
  const out: { role: string; elements: string[] }[] = [];
  const linkRe = /<link:presentationLink\b[^>]*xlink:role="([^"]+)"[^>]*>([\s\S]*?)<\/link:presentationLink>/g;
  for (let m; (m = linkRe.exec(xml)); ) {
    if (!(ALL_CONSOLIDATED ? isConsolidatedRole(m[1]) : isConsolidatedPlRole(m[1]))) continue;
    const body = m[2];
    const labelToEl = new Map<string, string>();
    for (const l of body.matchAll(/<link:loc\b[^>]*xlink:href="[^"#]*#([^"]+)"[^>]*xlink:label="([^"]+)"|<link:loc\b[^>]*xlink:label="([^"]+)"[^>]*xlink:href="[^"#]*#([^"]+)"/g)) {
      if (l[1]) labelToEl.set(l[2], l[1]); else labelToEl.set(l[3], l[4]);
    }
    // 親子の並び（arc の order）で木をたどり、表の順にする
    const children = new Map<string, { to: string; order: number }[]>();
    const hasParent = new Set<string>();
    for (const a of body.matchAll(/<link:presentationArc\b([^>]*)\/?>/g)) {
      const attr = a[1];
      const from = /xlink:from="([^"]+)"/.exec(attr)?.[1];
      const to = /xlink:to="([^"]+)"/.exec(attr)?.[1];
      const order = Number(/\border="([^"]+)"/.exec(attr)?.[1] ?? "0");
      if (!from || !to) continue;
      if (!children.has(from)) children.set(from, []);
      children.get(from)!.push({ to, order });
      hasParent.add(to);
    }
    const seen = new Set<string>();
    const elements: string[] = [];
    const walk = (lab: string) => {
      if (seen.has(lab)) return;
      seen.add(lab);
      const el = labelToEl.get(lab);
      if (el) elements.push(el);
      for (const c of (children.get(lab) ?? []).sort((x, y) => x.order - y.order)) walk(c.to);
    };
    for (const lab of labelToEl.keys()) if (!hasParent.has(lab)) walk(lab);
    for (const lab of labelToEl.keys()) walk(lab);
    out.push({ role: m[1].split("/").pop() ?? m[1], elements });
  }
  return out;
}

/** CSV の要素 "接頭辞:名前" と表示リンクの "接頭辞_名前" を突き合わせる */
export const sameElement = (csvEl: string, preEl: string) => csvEl.replace(":", "_") === preEl;

/** 本表の文章（HTML か、タグを外した文章）を行に分ける */
export function textBlockLines(v: string): string[] {
  if (/<tr\b/i.test(v)) {
    return [...v.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map(tr =>
      [...tr[0].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(td => td[1].replace(/<[^>]+>/g, "").replace(/&nbsp;|&#160;/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean).join(" | "))
      .filter(Boolean);
  }
  return v.replace(/<[^>]+>/g, " ").split(/\r?\n/).map(s => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** 連結損益計算書の本表の文章の要素か（単体・注記を外す） */
export const isPlTextBlock = (r: Row) =>
  /TextBlock$/.test(r.element) && /Consolidated/.test(r.element) && /(StatementOfProfitOrLoss|StatementsOfIncome|StatementOfIncome|StatementsOfOperations|StatementOfOperations)/.test(r.element) &&
  !/NonConsolidated|Notes/.test(r.element) && !/NonConsolidated/.test(r.context);

async function get(url: string, key: string) {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  } catch (e) {
    throw new Error(String((e as Error).message).split(key).join("***"));
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

const dec = (b: Uint8Array, enc = "utf-8") => new TextDecoder(enc).decode(b);

async function main() {
  const key = process.env.EDINET_API_KEY;
  if (!key) throw new Error("EDINET_API_KEY is not set");
  const lines: string[] = [];
  for (const [code, id] of DOCS) {
    try {
      const csvZip = unzipSync(await get(`${API}/documents/${id}?type=5&Subscription-Key=${key}`, key), { filter: f => /XBRL_TO_CSV\/jpcrp.*\.csv$/.test(f.name) });
      const rows = Object.values(csvZip).flatMap(f => parseCsv(dec(f, "utf-16le")));
      await new Promise(r => setTimeout(r, 300));
      const xbrlZip = unzipSync(await get(`${API}/documents/${id}?type=1&Subscription-Key=${key}`, key), { filter: f => /PublicDoc\/.*_pre\.xml$/.test(f.name) });
      const pre = Object.values(xbrlZip).map(f => dec(f)).join("\n");
      const tables = plElementsFromPre(pre);
      lines.push(`\n== ${code} ${id} csvRows=${rows.length} preFiles=${Object.keys(xbrlZip).length} plTables=${tables.length}`);
      for (const t of tables) {
        lines.push(`  TABLE ${t.role} items=${t.elements.length}`);
        for (const el of t.elements) {
          const hit = rows.filter(r => sameElement(r.element, el) && /^CurrentYearDuration$/.test(r.context));
          const label = rows.find(r => sameElement(r.element, el))?.label ?? "";
          lines.push(`  ROW\t${el}\t${label}\t${hit.length ? hit.map(h => h.value).join(" / ") : "(当期の金額なし)"}`);
        }
      }
      const roles = [...pre.matchAll(/<link:presentationLink\b[^>]*xlink:role="([^"]+)"/g)].map(x => x[1].split("/").pop());
      lines.push(`  ROLES ${roles.join(" ")}`);
      for (const tb of rows.filter(ALL_CONSOLIDATED ? isConsolidatedTextBlock : isPlTextBlock)) {
        lines.push(`  TEXT ${tb.element} ${tb.context}`);
        for (const l of textBlockLines(tb.value)) lines.push(`  TXT\t${l}`);
      }
    } catch (e) {
      lines.push(`\n== ${code} ${id} failed ${String((e as Error).message).split(key).join("***")}`);
    }
    await new Promise(r => setTimeout(r, 300));
  }
  const text = lines.join("\n");
  if (text.includes(key)) throw new Error("output contains the key; nothing printed");
  console.log(text);
}

if (process.argv[1]?.endsWith("diag-opincome.ts")) main().catch(e => { console.error(String((e as Error).message)); process.exit(1); });
