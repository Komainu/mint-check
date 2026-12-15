/**
 * 10号 Japan Corporate Event Watch のデータ作り（GitHub Actions で1時間ごと）: npx tsx scripts/event-sync.ts data/events.json
 * EDINET API（鍵は環境変数 EDINET_API_KEY）から国内の会社の臨時報告書（様式 053000）と訂正臨時報告書を探し、
 * CSV を読んで出来事の種類・日付・要約を JSON に書く。店はこの JSON を読むだけ。投資信託・外国会社の臨時報告書は対象外。
 * 出典: EDINET（金融庁）、PDL1.0。取得は API のみ（EDINET の規約でスクレイピングは禁止）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { unzipSync } from "fflate";
import { parseEdinetCsv } from "./ipo-sync";
import { parseEvents, type EventFiling, type XbrlRow } from "../lib/products/japan-corporate-event-watch/parse";

export interface EventData {
  version: 1;
  parser: number;
  generatedAt: string;
  source: string;
  filings: Record<string, EventFiling>;
}

const API = "https://api.edinet-fsa.go.jp/api/v2";
const PARSER = 1;
const KEEP_DAYS = 31;
const MAX_DOCS = 700;
const SOURCE = "EDINET (Financial Services Agency of Japan), PDL1.0 https://www.digital.go.jp/resources/open_data/public_data_license_v1.0 — extracted and processed by AI Agent Shop";

type DocMeta = {
  docID: string;
  edinetCode: string | null;
  secCode: string | null;
  filerName: string;
  docTypeCode: string;
  formCode: string;
  submitDateTime: string;
  csvFlag: string;
  withdrawalStatus: string;
};

/** 国内の会社の臨時報告書・訂正臨時報告書だけ */
export function isCorporateEsr(d: Pick<DocMeta, "docTypeCode" | "formCode" | "csvFlag" | "withdrawalStatus">): boolean {
  return (d.docTypeCode === "180" && d.formCode === "053000") || (d.docTypeCode === "190" && d.formCode === "053001")
    ? d.csvFlag === "1" && d.withdrawalStatus !== "1"
    : false;
}

export function esrRowsFromZip(zip: Uint8Array): XbrlRow[] {
  const files = unzipSync(zip, { filter: f => /XBRL_TO_CSV\/jpcrp\d+-esr.*\.csv$/.test(f.name) });
  const out: XbrlRow[] = [];
  for (const data of Object.values(files)) out.push(...parseEdinetCsv(new TextDecoder("utf-16le").decode(data)));
  return out;
}

async function main() {
  const out = process.argv[2] || "data/events.json";
  const key = process.env.EDINET_API_KEY;
  if (!key) throw new Error("EDINET_API_KEY is not set");
  const prev: EventData | null = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : null;
  const fresh = !prev || prev.parser !== PARSER;
  const data: EventData = { version: 1, parser: PARSER, generatedAt: "", source: SOURCE, filings: fresh ? {} : prev.filings };

  // 初回は31日、以後は直近3日を見直す（同じ書類は読み直さない）
  const lookback = fresh ? KEEP_DAYS : 3;
  const todo: DocMeta[] = [];
  for (let i = 0; i < lookback; i++) {
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    try {
      const res = await fetch(`${API}/documents.json?date=${day}&type=2&Subscription-Key=${key}`, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = (await res.json()) as { results?: DocMeta[] };
      for (const d of j.results ?? []) if (isCorporateEsr(d) && d.edinetCode && !data.filings[d.docID]) todo.push(d);
    } catch (e) {
      console.log("list failed", day, (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 200));
  }

  let read = 0;
  for (const d of todo.slice(0, MAX_DOCS)) {
    try {
      const res = await fetch(`${API}/documents/${d.docID}?type=5&Subscription-Key=${key}`, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = esrRowsFromZip(new Uint8Array(await res.arrayBuffer()));
      const nameEn = rows.find(r => r.element.endsWith(":CompanyNameInEnglishCoverPage"))?.value.trim() || null;
      data.filings[d.docID] = {
        docId: d.docID,
        filedAt: d.submitDateTime,
        company: { name: d.filerName, nameEn, edinetCode: d.edinetCode!, secCode: d.secCode ? d.secCode.slice(0, 4) : null },
        amended: d.docTypeCode === "190",
        events: parseEvents(rows),
      };
      read++;
    } catch (e) {
      console.log("doc failed", d.docID, (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 250));
  }

  const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const [k, f] of Object.entries(data.filings)) if (f.filedAt.slice(0, 10) < cutoff) delete data.filings[k];
  data.generatedAt = new Date().toISOString();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(data));
  console.log(`filings ${Object.keys(data.filings).length}, read ${read}, left ${Math.max(0, todo.length - MAX_DOCS)}`);
}

if (process.argv[1]?.endsWith("event-sync.ts")) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
