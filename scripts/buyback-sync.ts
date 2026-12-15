/**
 * 9号 Japan Share Buyback Watch のデータ作り（GitHub Actions で1時間ごと）: npx tsx scripts/buyback-sync.ts data
 * EDINET API（鍵は環境変数 EDINET_API_KEY）から自己株券買付状況報告書（220）とその訂正（230）を探して CSV を読み、
 * data/state.json（同期の記録。店は読まない）、data/index.json（一覧）、data/c/<EDINETコード>.json（会社ごと）を書く。
 * 出典: EDINET（金融庁）、PDL1.0。取得は API のみ（EDINET の規約でスクレイピングは禁止）。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { parseEdinetCsv } from "./ipo-sync";
import { codeList } from "./tob-sync";
import { parseReport, type XbrlRow } from "../lib/products/japan-share-buyback-watch/parse";
import { indexRow, type BuybackIndex, type CompanyRecord } from "../lib/products/japan-share-buyback-watch/data";

const API = "https://api.edinet-fsa.go.jp/api/v2";
export const PARSER = 2;
export const SOURCE =
  "EDINET (Financial Services Agency of Japan), PDL1.0 https://www.digital.go.jp/resources/open_data/public_data_license_v1.0 — extracted and processed by AI Agent Shop";
/** 初回に見る日数（月1回の報告が2回分入る）と、以後に見直す日数 */
const FIRST_DAYS = 75;
const RECHECK_DAYS = 7;
/** 1回に読む書類の数の上限（残りは次の回に読む） */
const MAX_READ = 600;
const MAX_ATTEMPTS = 3;
/** 会社ごとに残す報告の数（約1年分） */
const KEEP_REPORTS = 13;

type DocMeta = {
  docID: string;
  edinetCode: string | null;
  secCode: string | null;
  filerName: string;
  docTypeCode: string;
  submitDateTime: string;
  csvFlag: string;
  withdrawalStatus: string;
};

export interface DocState {
  edinetCode: string;
  docType: "220" | "230";
  submittedAt: string;
  status: "pending" | "ok" | "failed" | "no_csv";
  attempts: number;
}

export interface BuybackState {
  version: 1;
  parser: number;
  generatedAt: string;
  docs: Record<string, DocState>;
  companies: Record<string, CompanyRecord>;
}

export function rowsFromZip(zip: Uint8Array): XbrlRow[] {
  const files = unzipSync(zip, { filter: f => /XBRL_TO_CSV\/.*\.csv$/.test(f.name) });
  const out: XbrlRow[] = [];
  for (const data of Object.values(files)) out.push(...parseEdinetCsv(new TextDecoder("utf-16le").decode(data)));
  return out;
}

/** 一覧の1行を記録に足す。取下げられた書類は記録から外す。足した（または変えた）なら true */
export function addDoc(state: BuybackState, d: DocMeta): boolean {
  if (d.docTypeCode !== "220" && d.docTypeCode !== "230") return false;
  if (!d.edinetCode) return false;
  if (d.withdrawalStatus === "1") {
    if (!state.docs[d.docID]) return false;
    delete state.docs[d.docID];
    const c = state.companies[d.edinetCode];
    if (c) for (const [k, r] of Object.entries(c.reports)) if (r.docId === d.docID) delete c.reports[k];
    return true;
  }
  if (state.docs[d.docID]) return false;
  state.docs[d.docID] = {
    edinetCode: d.edinetCode,
    docType: d.docTypeCode,
    submittedAt: d.submitDateTime,
    status: d.csvFlag === "1" ? "pending" : "no_csv",
    attempts: 0,
  };
  if (!state.companies[d.edinetCode])
    state.companies[d.edinetCode] = { edinetCode: d.edinetCode, secCode: d.secCode ? d.secCode.slice(0, 4) : null, name: d.filerName, nameEn: null, reports: {} };
  return true;
}

/** 読んだ報告を会社の記録に入れる。同じ報告期間なら、後から出た方（訂正）を残す */
export function storeReport(state: BuybackState, docId: string, rows: XbrlRow[]) {
  const d = state.docs[docId];
  const c = state.companies[d.edinetCode];
  const report = parseReport(rows);
  // 記録の月は表の「…現在」の日。読めなければ報告期間の終わり、それも読めなければ提出日の前の月の末日
  const to = report.asOf ?? report.reportingPeriod.to ?? new Date(Date.parse(d.submittedAt.slice(0, 7) + "-01T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);
  const prev = c.reports[to];
  if (!prev || prev.submittedAt <= d.submittedAt)
    c.reports[to] = { docId, docType: d.docType === "230" ? "amended_status_report" : "status_report", submittedAt: d.submittedAt, report };
  if (report.companyName) c.name = report.companyName;
  if (report.companyNameEn && !c.nameEn) c.nameEn = report.companyNameEn;
  const keys = Object.keys(c.reports).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_REPORTS))) delete c.reports[k];
}

/** 読む順: 新しい書類から。失敗は3回まで */
export function toRead(state: BuybackState, max = MAX_READ): string[] {
  return Object.entries(state.docs)
    .filter(([, d]) => d.status === "pending" && d.attempts < MAX_ATTEMPTS)
    .sort(([, a], [, b]) => b.submittedAt.localeCompare(a.submittedAt))
    .slice(0, max)
    .map(([id]) => id);
}

/** 古い記録を外す: 書類の記録は120日、会社は最新の報告期間が400日より前なら外す */
export function prune(state: BuybackState, now = Date.now()) {
  const docCut = new Date(now - 120 * 86_400_000).toISOString().slice(0, 10);
  for (const [id, d] of Object.entries(state.docs)) if (d.submittedAt.slice(0, 10) < docCut && d.status !== "pending") delete state.docs[id];
  const coCut = new Date(now - 400 * 86_400_000).toISOString().slice(0, 10);
  for (const [k, c] of Object.entries(state.companies)) {
    const last = Object.keys(c.reports).sort().at(-1);
    const hasPending = Object.values(state.docs).some(d => d.edinetCode === k && d.status === "pending");
    if ((!last && !hasPending) || (last && last < coCut)) delete state.companies[k];
  }
}

export function buildIndex(state: BuybackState): BuybackIndex {
  const companies = Object.values(state.companies)
    .map(indexRow)
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .sort((a, b) => a.e.localeCompare(b.e));
  return { version: 1, generatedAt: state.generatedAt, source: SOURCE, companies };
}

async function main() {
  const dir = process.argv[2] || "data";
  const key = process.env.EDINET_API_KEY;
  if (!key) throw new Error("EDINET_API_KEY is not set");
  const statePath = join(dir, "state.json");
  const prev: BuybackState | null = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : null;
  const fresh = !prev || prev.parser !== PARSER;
  const state: BuybackState = fresh ? { version: 1, parser: PARSER, generatedAt: "", docs: {}, companies: {} } : prev;
  // 読み方を変えたら、記録はそのままにして全部を読み直す
  if (prev && fresh) {
    for (const [id, d] of Object.entries(prev.docs)) state.docs[id] = { ...d, status: d.status === "no_csv" ? "no_csv" : "pending", attempts: 0 };
    for (const [k, c] of Object.entries(prev.companies)) state.companies[k] = { ...c, reports: {} };
  }

  let listed = 0;
  let listFailed = 0;
  const days = fresh && !prev ? FIRST_DAYS : RECHECK_DAYS;
  for (let i = 0; i < days; i++) {
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    try {
      const res = await fetch(`${API}/documents.json?date=${day}&type=2&Subscription-Key=${key}`, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = (await res.json()) as { results?: DocMeta[] };
      for (const d of j.results ?? []) if (addDoc(state, d)) listed++;
    } catch (e) {
      listFailed++;
      console.log("list failed", day, (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 200));
  }
  // 一覧が1日も読めなければ、古いデータのまま時刻だけ進めることはしない
  if (listFailed === days) throw new Error("EDINET list could not be read");

  let read = 0;
  for (const id of toRead(state)) {
    const d = state.docs[id];
    try {
      const res = await fetch(`${API}/documents/${id}?type=5&Subscription-Key=${key}`, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      storeReport(state, id, rowsFromZip(new Uint8Array(await res.arrayBuffer())));
      d.status = "ok";
      read++;
    } catch (e) {
      d.attempts++;
      if (d.attempts >= MAX_ATTEMPTS) d.status = "failed";
      console.log("doc failed", id, (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 300));
  }

  try {
    const codes = await codeList();
    for (const c of Object.values(state.companies)) {
      const x = codes.get(c.edinetCode);
      if (x) Object.assign(c, { secCode: x.secCode ?? c.secCode, nameEn: x.nameEn ?? c.nameEn });
    }
  } catch (e) {
    console.log("code list failed", (e as Error).message);
  }

  prune(state);
  state.generatedAt = new Date().toISOString();
  mkdirSync(dir, { recursive: true });
  writeFileSync(statePath, JSON.stringify(state));
  writeFileSync(join(dir, "index.json"), JSON.stringify(buildIndex(state)));
  rmSync(join(dir, "c"), { recursive: true, force: true });
  mkdirSync(join(dir, "c"));
  for (const c of Object.values(state.companies)) if (Object.keys(c.reports).length) writeFileSync(join(dir, "c", `${c.edinetCode}.json`), JSON.stringify(c));
  const pending = Object.values(state.docs).filter(d => d.status === "pending").length;
  console.log(`listed ${listed}, read ${read}, pending ${pending}, companies ${Object.keys(state.companies).length}`);
}

if (process.argv[1]?.endsWith("buyback-sync.ts")) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
