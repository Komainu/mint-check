/**
 * 11号 Japan Company Financials のデータ作り（GitHub Actions で1時間ごと）: npx tsx scripts/fin-sync.ts data
 * EDINET API（鍵は環境変数 EDINET_API_KEY）から、上場会社の有価証券報告書（と訂正）・半期報告書の書類一覧を読み、
 * 会社ごとに最新の1通ずつを読んで「主要な経営指標等の推移」を取り出す。
 * data/state.json（同期の記録。店は読まない）、data/index.json（一覧: EDINET コード・証券コード・社名）、
 * data/c/<EDINETコード>.json（会社ごと）を書く。店は index.json と c/ を読むだけ。
 * 初回は約400日分の一覧を読み、書類は1回 MAX_READ 通ずつ新しい順に読む（全社がそろうまで数十回かかる）。
 * 出典: EDINET（金融庁）、PDL1.0。取得は API のみ（EDINET の規約でスクレイピングは禁止）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rowsFromZip } from "./ipo-sync";
import { codeList } from "./tob-sync";
import { growthOf, parseFinancials, type CompanyFinancials, type XbrlRow } from "../lib/products/japan-company-financials/parse";

const API = "https://api.edinet-fsa.go.jp/api/v2";
const PARSER = 3;
/** 全部は読み直さず、一部の書類だけ読み直す直し。名前を足すと次の回で一度だけ動く */
const FIXES = ["interim-only-annual", "operating-income-statement", "operating-income-usgaap"] as const;
const FIRST_DAYS = 400;
const RECHECK_DAYS = 5;
const MAX_READ = 450;
const MAX_ATTEMPTS = 3;
export const SOURCE = "EDINET (Financial Services Agency of Japan), PDL1.0 https://www.digital.go.jp/resources/open_data/public_data_license_v1.0 — extracted and processed by AI Agent Shop";

type DocMeta = {
  docID: string;
  edinetCode: string | null;
  secCode: string | null;
  filerName: string;
  docTypeCode: string;
  ordinanceCode: string;
  formCode: string;
  submitDateTime: string;
  csvFlag: string;
  withdrawalStatus: string;
};

export interface FinState {
  version: 1;
  parser: number;
  /** 読み方を変えずに一部の書類だけ読み直した印（FIXES の名前） */
  fixes?: string[];
  generatedAt: string;
  docs: Record<string, { edinetCode: string; kind: "annual" | "interim"; docType: string; submittedAt: string; status: "pending" | "ok" | "failed"; attempts: number }>;
  companies: Record<string, CompanyFinancials>;
}

/** 国内の上場会社の有価証券報告書（120・訂正130）と半期報告書（160・訂正170）だけ */
export function kindOf(d: Pick<DocMeta, "docTypeCode" | "ordinanceCode" | "formCode" | "csvFlag" | "withdrawalStatus" | "secCode">): "annual" | "interim" | null {
  if (d.ordinanceCode !== "010" || d.csvFlag !== "1" || d.withdrawalStatus === "1" || !d.secCode) return null;
  if ((d.docTypeCode === "120" && d.formCode === "030000") || (d.docTypeCode === "130" && d.formCode === "030001")) return "annual";
  if ((d.docTypeCode === "160" && d.formCode === "043A00") || (d.docTypeCode === "170" && d.formCode === "043A01")) return "interim";
  return null;
}

/** 書類を記録に足す。同じ会社・同じ種類でより新しい書類があれば古い方は読まない */
export function addDoc(state: FinState, d: DocMeta): boolean {
  const kind = kindOf(d);
  if (!kind || !d.edinetCode || state.docs[d.docID]) return false;
  const newer = Object.values(state.docs).some(x => x.edinetCode === d.edinetCode && x.kind === kind && x.submittedAt > d.submitDateTime);
  if (newer) return false;
  for (const [id, x] of Object.entries(state.docs)) if (x.edinetCode === d.edinetCode && x.kind === kind && x.submittedAt < d.submitDateTime) delete state.docs[id];
  state.docs[d.docID] = { edinetCode: d.edinetCode, kind, docType: d.docTypeCode, submittedAt: d.submitDateTime, status: "pending", attempts: 0 };
  if (!state.companies[d.edinetCode])
    state.companies[d.edinetCode] = {
      edinetCode: d.edinetCode,
      secCode: d.secCode ? d.secCode.slice(0, 4) : null,
      name: d.filerName,
      nameEn: null,
      accountingStandard: null,
      annual: [],
      annualSource: null,
      interim: null,
      growth: { revenuePct: null, netIncomePct: null },
      updatedAt: "",
    };
  return true;
}

/** 読んだ書類を会社の記録に入れる。半期報告書は通期の5期分を上書きしない */
export function storeDoc(state: FinState, docId: string, rows: XbrlRow[]) {
  const d = state.docs[docId];
  const c = state.companies[d.edinetCode];
  const f = parseFinancials(rows);
  const nameEn = rows.find(r => r.element === "jpdei_cor:FilerNameInEnglishDEI")?.value.trim();
  if (nameEn && nameEn !== "－") c.nameEn = nameEn;
  c.accountingStandard = f.accountingStandard ?? c.accountingStandard;
  if (d.kind === "annual") {
    c.annual = f.annual;
    c.annualSource = { docId, docType: d.docType, submittedAt: d.submittedAt };
    c.growth = growthOf(f.annual);
  } else if (f.interim) {
    c.interim = { ...f.interim, docId, submittedAt: d.submittedAt };
    // 有報がまだ読めていない会社は、半期報告書に載っている前期の通期を入れておく（前の読み方の値が残らないよう毎回入れ替える）
    if (!c.annualSource) {
      c.annual = f.annual;
      c.growth = growthOf(f.annual);
    }
  }
  c.updatedAt = new Date().toISOString();
}

/**
 * まだ当てていない直しを当てる。interim-only-annual: 有報のない会社の半期報告書だけを読み直す。
 * operating-income-statement（2026-12-24）: 損益計算書の営業利益で補うため、読めた書類をすべて読み直す（1回 MAX_READ 通ずつ、新しい順。読み直すまでは前の値のまま）
 */
export function applyFixes(state: FinState, fresh: boolean): number {
  let n = 0;
  for (const fx of FIXES) {
    if (state.fixes?.includes(fx)) continue;
    if (!fresh && fx === "interim-only-annual")
      for (const d of Object.values(state.docs))
        if (d.kind === "interim" && !state.companies[d.edinetCode]?.annualSource) {
          d.status = "pending";
          d.attempts = 0;
          n++;
        }
    if (!fresh && fx === "operating-income-statement")
      for (const d of Object.values(state.docs))
        if (d.status === "ok") {
          d.status = "pending";
          d.attempts = 0;
          n++;
        }
    // operating-income-usgaap（2026-12-25）: 米国基準の会社の有価証券報告書だけを読み直す（本表の文章から営業利益を読むため）
    if (!fresh && fx === "operating-income-usgaap")
      for (const d of Object.values(state.docs))
        if (d.status === "ok" && d.kind === "annual" && state.companies[d.edinetCode]?.accountingStandard === "US GAAP") {
          d.status = "pending";
          d.attempts = 0;
          n++;
        }
    state.fixes = [...(state.fixes ?? []), fx];
  }
  return n;
}

export function toRead(state: FinState, max = MAX_READ): string[] {
  return Object.entries(state.docs)
    .filter(([, d]) => d.status === "pending" && d.attempts < MAX_ATTEMPTS)
    .sort((a, b) => b[1].submittedAt.localeCompare(a[1].submittedAt))
    .slice(0, max)
    .map(([id]) => id);
}

export function buildIndex(state: FinState) {
  const companies = Object.values(state.companies)
    .filter(c => c.annual.length || c.interim)
    .map(c => [c.edinetCode, c.secCode, c.name, c.nameEn] as const);
  return { version: 1, generatedAt: state.generatedAt, source: SOURCE, count: companies.length, companies };
}

async function main() {
  const dir = process.argv[2] || "data";
  const key = process.env.EDINET_API_KEY;
  if (!key) throw new Error("EDINET_API_KEY is not set");
  const statePath = join(dir, "state.json");
  const prev: FinState | null = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : null;
  const fresh = !prev || prev.parser !== PARSER;
  const state: FinState = fresh ? { version: 1, parser: PARSER, generatedAt: "", docs: {}, companies: {} } : prev;
  if (prev && fresh) for (const [id, d] of Object.entries(prev.docs)) state.docs[id] = { ...d, status: "pending", attempts: 0 };
  if (prev && fresh) state.companies = prev.companies;
  const refixed = applyFixes(state, fresh);
  if (refixed) console.log(`re-read ${refixed} interim docs of companies without an annual report`);

  let listed = 0;
  let listFailed = 0;
  const days = !prev ? FIRST_DAYS : RECHECK_DAYS;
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
    await new Promise(r => setTimeout(r, 150));
  }
  if (listFailed === days) throw new Error("EDINET list could not be read");

  let read = 0;
  for (const id of toRead(state)) {
    const d = state.docs[id];
    try {
      const res = await fetch(`${API}/documents/${id}?type=5&Subscription-Key=${key}`, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      storeDoc(state, id, rowsFromZip(new Uint8Array(await res.arrayBuffer())));
      d.status = "ok";
      read++;
    } catch (e) {
      d.attempts++;
      if (d.attempts >= MAX_ATTEMPTS) d.status = "failed";
      console.log("doc failed", id, (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 200));
  }

  try {
    const codes = await codeList();
    for (const c of Object.values(state.companies)) {
      const x = codes.get(c.edinetCode);
      if (x) Object.assign(c, { secCode: x.secCode ?? c.secCode, nameEn: c.nameEn ?? x.nameEn });
    }
  } catch (e) {
    console.log("code list failed", (e as Error).message);
  }

  state.generatedAt = new Date().toISOString();
  mkdirSync(join(dir, "c"), { recursive: true });
  writeFileSync(statePath, JSON.stringify(state));
  writeFileSync(join(dir, "index.json"), JSON.stringify(buildIndex(state)));
  for (const c of Object.values(state.companies)) if (c.annual.length || c.interim) writeFileSync(join(dir, "c", `${c.edinetCode}.json`), JSON.stringify(c));
  const pending = Object.values(state.docs).filter(d => d.status === "pending").length;
  console.log(`listed ${listed}, read ${read}, pending ${pending}, companies ${Object.keys(state.companies).length}`);
}

if (process.argv[1]?.endsWith("fin-sync.ts")) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
