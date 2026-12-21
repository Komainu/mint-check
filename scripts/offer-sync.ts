/**
 * 12号 Japan Equity Offering Watch のデータ作り（GitHub Actions で1時間ごと）: npx tsx scripts/offer-sync.ts data/offers.json
 * EDINET API（鍵は環境変数 EDINET_API_KEY）から上場会社の有価証券届出書（増資・自己株式の処分・新株予約権）と訂正届出書を探し、
 * CSV を読んで、方法・株数・潜在株式・払込額・手取・割当先・希薄化率を JSON に書く。店はこの JSON を読むだけ。
 * 新規公開（7号の担当）・組織再編成・少額募集・社債だけの届出書は対象外。
 * 出典: EDINET（金融庁）、PDL1.0。取得は API のみ（EDINET の規約でスクレイピングは禁止）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { rowsFromZip } from "./ipo-sync";

export type { OfferingFiling };
import { isEquityOffering, parseOffering, type Offering, type OfferingFiling } from "../lib/products/japan-equity-offering-watch/parse";

export interface OfferData {
  version: 1;
  parser: number;
  generatedAt: string;
  source: string;
  filings: Record<string, OfferingFiling>;
  /** 読んだ書類（同じものを読み直さない） */
  seen: string[];
}

const API = "https://api.edinet-fsa.go.jp/api/v2";
const PARSER = 4;
const KEEP_DAYS = 180;
const MAX_DOCS = 400;
const SOURCE = "EDINET (Financial Services Agency of Japan), PDL1.0 https://www.digital.go.jp/resources/open_data/public_data_license_v1.0 — extracted and processed by AI Agent Shop";

type DocMeta = {
  docID: string;
  parentDocID: string | null;
  edinetCode: string | null;
  secCode: string | null;
  filerName: string;
  docTypeCode: string;
  ordinanceCode: string;
  docDescription: string | null;
  submitDateTime: string;
  csvFlag: string;
  withdrawalStatus: string;
};

/** 1通を記録に入れる。訂正は元の届出書にまとめ、数字が読めた訂正なら数字を差し替える */
export function apply(data: OfferData, d: DocMeta, o: Offering, nameEn: string | null): void {
  const amendment = d.docTypeCode === "040";
  const key = amendment && d.parentDocID ? d.parentDocID : d.docID;
  const cur = data.filings[key];
  const hasNumbers = o.instruments.length > 0;
  if (!amendment) {
    if (!hasNumbers) return; // 社債だけ等
    data.filings[key] = {
      ...o,
      docId: key,
      filedAt: d.submitDateTime,
      company: { name: d.filerName, nameEn, edinetCode: d.edinetCode!, secCode: d.secCode ? d.secCode.slice(0, 4) : null },
      form: (d.docDescription ?? "").replace(/^有価証券届出書/, "").replace(/[（）()]/g, "") || "",
      amended: cur?.amended ?? false,
      lastAmendedAt: cur?.lastAmendedAt ?? null,
      readFrom: d.docID,
    };
    return;
  }
  if (!cur) return; // 元の届出書が記録の外（古い・対象外）
  cur.amended = true;
  if (!cur.lastAmendedAt || d.submitDateTime > cur.lastAmendedAt) {
    cur.lastAmendedAt = d.submitDateTime;
    // 訂正に数字が全部入っていれば差し替える（発行価額の決定など）
    if (hasNumbers && (o.grossProceedsYen != null || o.shares != null || o.warrants != null)) {
      for (const k of Object.keys(o) as (keyof Offering)[]) {
        const v = o[k];
        if (v != null && !(Array.isArray(v) && !v.length)) (cur as unknown as Record<string, unknown>)[k] = v;
      }
      cur.readFrom = d.docID;
    }
  }
}

async function main() {
  const out = process.argv[2] || "data/offers.json";
  const key = process.env.EDINET_API_KEY;
  if (!key) throw new Error("EDINET_API_KEY is not set");
  const prev: OfferData | null = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : null;
  const fresh = !prev || prev.parser !== PARSER;
  const data: OfferData = fresh
    ? { version: 1, parser: PARSER, generatedAt: "", source: SOURCE, filings: {}, seen: [] }
    : { ...prev, generatedAt: "", source: SOURCE };
  const seen = new Set(data.seen);

  // 初回（と読み方を変えた時）は180日、以後は直近4日を見直す
  const lookback = fresh ? KEEP_DAYS : 4;
  const todo: DocMeta[] = [];
  for (let i = 0; i < lookback; i++) {
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    try {
      const res = await fetch(`${API}/documents.json?date=${day}&type=2&Subscription-Key=${key}`, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = (await res.json()) as { results?: DocMeta[] };
      for (const d of j.results ?? []) if (isEquityOffering(d) && d.edinetCode && !seen.has(d.docID)) todo.push(d);
    } catch (e) {
      console.log("list failed", day, (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 200));
  }
  // 古い順に読む（訂正が元の届出書の後に来るように）
  todo.sort((a, b) => a.submitDateTime.localeCompare(b.submitDateTime));

  let read = 0;
  for (const d of todo.slice(0, MAX_DOCS)) {
    try {
      const res = await fetch(`${API}/documents/${d.docID}?type=5&Subscription-Key=${key}`, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = rowsFromZip(new Uint8Array(await res.arrayBuffer()));
      const nameEn = rows.find(r => r.element.endsWith(":CompanyNameInEnglishCoverPage"))?.value.trim() || null;
      apply(data, d, parseOffering(rows, d.docDescription ?? ""), nameEn);
      seen.add(d.docID);
      read++;
    } catch (e) {
      console.log("doc failed", d.docID, (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 250));
  }

  const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const [k, f] of Object.entries(data.filings)) if (f.filedAt.slice(0, 10) < cutoff) delete data.filings[k];
  data.seen = [...seen].slice(-5000);
  data.generatedAt = new Date().toISOString();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(data));
  console.log(`filings ${Object.keys(data.filings).length}, read ${read}, left ${Math.max(0, todo.length - MAX_DOCS)}`);
}

if (process.argv[1]?.endsWith("offer-sync.ts")) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
