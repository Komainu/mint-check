/**
 * 一回きりの調べ（読むだけ）: 営業利益が空の会社について、有価証券報告書の XBRL（CSV）から損益計算書の利益の行を書き出す。
 * npx tsx scripts/diag-opincome.ts out.json  （鍵は環境変数 EDINET_API_KEY）
 * 店のデータ・枝には何も書かない。結果は標準出力と out.json（GitHub Actions の成果物）だけ。
 * 出典: EDINET（金融庁）、PDL1.0。取得は API のみ。
 */
import { writeFileSync } from "node:fs";
import { unzipSync } from "fflate";

const API = "https://api.edinet-fsa.go.jp/api/v2";
/** [証券コード, 書類番号, 提出日（訂正なら元の書類を探す日）, 訂正か] */
export const DOCS: [string, string, string, boolean][] = [
  ["2282", "S100YEEQ", "2026-06-23", false], ["2768", "S100Y9EI", "2026-06-09", false], ["4151", "S100XPTY", "2026-03-10", false],
  ["4819", "S100YIB5", "2026-06-23", false], ["4901", "S100YIBH", "2026-06-24", false], ["5713", "S100YJ6N", "2026-06-24", false],
  ["6178", "S100YE7T", "2026-06-18", false], ["6301", "S100YD25", "2026-06-18", false], ["6501", "S100YGBO", "2026-06-22", false],
  ["6645", "S100YG81", "2026-06-22", false], ["7011", "S100YHZG", "2026-06-24", false], ["7012", "S100YU10", "2026-08-07", true],
  ["7741", "S100YD7J", "2026-06-17", true], ["7751", "S100XTLJ", "2026-03-25", false], ["8001", "S100YA6H", "2026-06-12", false],
  ["8002", "S100YAY4", "2026-06-12", false], ["8031", "S100YAVT", "2026-06-12", false], ["8053", "S100YARD", "2026-06-12", false],
  ["8058", "S100YDK3", "2026-06-18", true], ["8113", "S100XSEU", "2026-03-23", false], ["9262", "S100Z8TU", "2026-10-22", false],
  ["9984", "S100YGH5", "2026-06-22", false],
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

/** 当期・前期の損益の行のうち、名前に利益・損益が付くもの（主要な経営指標と文章の塊は除く） */
export function profitLines(rows: Row[]): Row[] {
  return rows.filter(r =>
    /^(CurrentYear|Prior1Year)Duration(_NonConsolidatedMember)?$/.test(r.context) &&
    !/SummaryOfBusinessResults|KeyFinancialData|TextBlock|Segment/i.test(r.element) &&
    /(利益|損益|損失)/.test(r.label) && /^-?\d/.test(r.value));
}

async function get(url: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

async function main() {
  const key = process.env.EDINET_API_KEY;
  if (!key) throw new Error("EDINET_API_KEY is not set");
  const out: unknown[] = [];
  for (const [code, id, date, corrected] of DOCS) {
    const ids = [id];
    if (corrected) {
      try {
        const list = (await (await get(`${API}/documents.json?date=${date}&type=2&Subscription-Key=${key}`)).json()) as { results?: { docID: string; parentDocID: string | null }[] };
        const parent = list.results?.find(d => d.docID === id)?.parentDocID;
        if (parent) ids.unshift(parent);
      } catch (e) { console.log(code, "list failed", (e as Error).message); }
    }
    for (const d of ids) {
      try {
        const zip = new Uint8Array(await (await get(`${API}/documents/${d}?type=5&Subscription-Key=${key}`)).arrayBuffer());
        const files = unzipSync(zip, { filter: f => /XBRL_TO_CSV\/jpcrp.*\.csv$/.test(f.name) });
        const rows = Object.values(files).flatMap(f => parseCsv(new TextDecoder("utf-16le").decode(f)));
        const lines = profitLines(rows);
        const hasOp = rows.filter(r => /:(OperatingIncome|OperatingProfitLossIFRS)$/.test(r.element)).map(r => `${r.element} ${r.context} ${r.value}`);
        out.push({ code, docId: d, corrected: d !== ids[ids.length - 1] ? false : corrected, rows: rows.length, standardOp: hasOp, lines });
        console.log(`\n== ${code} ${d} rows=${rows.length} standardOp=${hasOp.length}`);
        for (const l of lines) if (l.context.startsWith("CurrentYear")) console.log(`  ${l.element}\t${l.label}\t${l.context}\t${l.value}`);
      } catch (e) {
        out.push({ code, docId: d, error: (e as Error).message });
        console.log(code, d, "failed", (e as Error).message);
      }
      await new Promise(r => setTimeout(r, 300));
    }
  }
  writeFileSync(process.argv[2] ?? "diag-opincome.json", JSON.stringify(out, null, 1));
}

if (process.argv[1]?.endsWith("diag-opincome.ts")) main().catch(e => { console.error(e); process.exit(1); });
