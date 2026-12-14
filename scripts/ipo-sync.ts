/**
 * 7号 Japan IPO Facts のデータ作り（GitHub Actions で1時間ごとに動く）: npx tsx scripts/ipo-sync.ts data/ipo.json
 * EDINET API（鍵は環境変数 EDINET_API_KEY）から「有価証券届出書（新規公開時）」とその訂正を探し、
 * 会社ごとに最新の届出書を読んで数字を取り出し、JSON に書く。店（Workers）はこの JSON を読むだけ。
 * Workers の無料プランは CPU 10ms のため、zip の展開と読み取りはここ（Actions）で行う。
 * 出典: EDINET（金融庁）、PDL1.0。取得は API のみ（EDINET の規約でスクレイピングは禁止）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { unzipSync } from "fflate";
import { parseIpoFacts, type IpoFacts, type XbrlRow } from "../lib/products/japan-ipo-facts/parse";

export interface IpoData {
  version: 1;
  generatedAt: string;
  /** 読み方を変えたら上げる。違えば全部読み直す */
  parser?: number;
  source: string;
  companies: Record<string, IpoFacts>;
}

const API = "https://api.edinet-fsa.go.jp/api/v2";
const PARSER = 2;
const SOURCE = "EDINET (Financial Services Agency of Japan), PDL1.0 https://www.digital.go.jp/resources/open_data/public_data_license_v1.0 — extracted and processed by AI Agent Shop";

/** EDINET の CSV（UTF-16、タブ区切り、"..." 囲み）を読む */
export function parseEdinetCsv(text: string): XbrlRow[] {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === "\t") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter(r => r.length >= 9 && r[0].includes(":")).map(r => ({ element: r[0], context: r[2], value: r[8] }));
}

export function rowsFromZip(zip: Uint8Array): XbrlRow[] {
  const files = unzipSync(zip, { filter: f => /XBRL_TO_CSV\/jpcrp.*\.csv$/.test(f.name) });
  const out: XbrlRow[] = [];
  for (const data of Object.values(files)) out.push(...parseEdinetCsv(new TextDecoder("utf-16le").decode(data)));
  return out;
}

type DocMeta = {
  docID: string;
  edinetCode: string;
  secCode: string | null;
  filerName: string;
  docTypeCode: string;
  submitDateTime: string;
  docDescription: string;
  csvFlag: string;
  withdrawalStatus: string;
};

export function isIpoFiling(d: Partial<DocMeta>): boolean {
  return (d.docTypeCode === "030" || d.docTypeCode === "040") && /新規公開/.test(d.docDescription ?? "") && d.withdrawalStatus !== "1" && d.csvFlag === "1";
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function main() {
  const out = process.argv[2] || "data/ipo.json";
  const key = process.env.EDINET_API_KEY;
  if (!key) throw new Error("EDINET_API_KEY is not set");
  const prev: IpoData | null = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : null;
  const fresh = !prev || prev.parser !== PARSER;
  const data: IpoData = { version: 1, parser: PARSER, generatedAt: "", source: SOURCE, companies: fresh ? {} : prev.companies };

  // 初回（と読み方を変えた時）は120日、以後は直近10日を見直す（訂正届出書が出るため）
  const lookback = fresh ? 120 : 10;
  const today = new Date();
  const latest = new Map<string, DocMeta>();
  for (let i = 0; i < lookback; i++) {
    const day = new Date(today.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    try {
      const j = (await getJson(`${API}/documents.json?date=${day}&type=2&Subscription-Key=${key}`)) as { results?: DocMeta[] };
      for (const d of j.results ?? []) {
        if (!isIpoFiling(d) || !d.edinetCode) continue;
        const cur = latest.get(d.edinetCode);
        if (!cur || d.submitDateTime > cur.submitDateTime) latest.set(d.edinetCode, d);
      }
    } catch (e) {
      console.log("list failed", day, (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 200));
  }
  let fetched = 0;
  for (const d of latest.values()) {
    const have = data.companies[d.edinetCode];
    if (have && have.docId === d.docID) continue;
    if (fetched >= 60) break;
    try {
      const res = await fetch(`${API}/documents/${d.docID}?type=5&Subscription-Key=${key}`, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = rowsFromZip(new Uint8Array(await res.arrayBuffer()));
      data.companies[d.edinetCode] = parseIpoFacts(rows, {
        edinetCode: d.edinetCode,
        secCode: d.secCode ? d.secCode.slice(0, 4) : null,
        company: d.filerName,
        docId: d.docID,
        docTypeCode: d.docTypeCode,
        submittedAt: d.submitDateTime,
      });
      fetched++;
      console.log("parsed", d.docID, d.filerName);
    } catch (e) {
      console.log("doc failed", d.docID, (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 300));
  }
  // 上場から45日を過ぎた会社は外す
  const cutoff = new Date(today.getTime() - 45 * 86_400_000).toISOString().slice(0, 10);
  for (const [k, v] of Object.entries(data.companies)) if (v.listing.date && v.listing.date < cutoff) delete data.companies[k];
  data.generatedAt = new Date().toISOString();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(data));
  console.log(`companies ${Object.keys(data.companies).length}, newly parsed ${fetched}`);
}

if (process.argv[1]?.endsWith("ipo-sync.ts")) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
