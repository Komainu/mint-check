/**
 * 14号 Japan Shareholder Map のデータ作り（GitHub Actions で1時間ごと）: npx tsx scripts/holder-sync.ts data
 * EDINET API（鍵は環境変数 EDINET_API_KEY）から上場会社の有価証券報告書（と訂正）の一覧を読み、会社ごとに最新の1通を読んで、
 * 大株主・所有者別状況・自己株式・政策保有株式を取り出す。さらに政策保有株式の銘柄名を上場会社の名前と突き合わせ、
 * 「どの会社がこの会社の株を政策保有しているか」（heldBy）を会社ごとに作る。
 * data/state.json（同期の記録。店は読まない）、data/index.json（[EDINET, 証券コード, 社名, 英語名]）、data/c/<EDINETコード>.json を書く。
 * 初回は約400日分の一覧を読み、書類は1回 MAX_READ 通ずつ新しい順に読む（全社そろうまで3〜4回）。
 * 出典: EDINET（金融庁）、PDL1.0。取得は API のみ（EDINET の規約でスクレイピングは禁止）。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rowsFromZip } from "./ipo-sync";
import { codeList } from "./tob-sync";
import { nameKey, parseShareholderMap, shareholderName, type CompanyHolders, type HeldBy, type ShareholderMap, type XbrlRow } from "../lib/products/japan-shareholder-map/parse";

export type { CompanyHolders, HeldBy };

const API = "https://api.edinet-fsa.go.jp/api/v2";
const PARSER = 2;
const FIRST_DAYS = 400;
const RECHECK_DAYS = 5;
const MAX_READ = 1500;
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

export interface HolderState {
  version: 1;
  parser: number;
  generatedAt: string;
  docs: Record<string, { edinetCode: string; submittedAt: string; status: "pending" | "ok" | "failed"; attempts: number }>;
  companies: Record<string, CompanyHolders>;
}

/** 国内の上場会社の有価証券報告書（120・訂正130）だけ */
export function isAnnual(d: Pick<DocMeta, "docTypeCode" | "ordinanceCode" | "formCode" | "csvFlag" | "withdrawalStatus" | "secCode">): boolean {
  if (d.ordinanceCode !== "010" || d.csvFlag !== "1" || d.withdrawalStatus === "1" || !d.secCode) return false;
  return (d.docTypeCode === "120" && d.formCode === "030000") || (d.docTypeCode === "130" && d.formCode === "030001");
}

const blank = (d: DocMeta): CompanyHolders => ({
  edinetCode: d.edinetCode!,
  secCode: d.secCode ? d.secCode.slice(0, 4) : null,
  name: d.filerName,
  nameEn: null,
  asOf: null,
  source: null,
  majorShareholders: [],
  top10Pct: null,
  treasury: { shares: null, pct: null },
  ownershipByType: null,
  crossHoldings: [],
  largestSubsidiaryCrossHoldings: [],
  heldBy: [],
  updatedAt: "",
});

/** 書類を記録に足す。同じ会社でより新しい書類があれば古い方は読まない */
export function addDoc(state: HolderState, d: DocMeta): boolean {
  if (!isAnnual(d) || !d.edinetCode || state.docs[d.docID]) return false;
  if (Object.values(state.docs).some(x => x.edinetCode === d.edinetCode && x.submittedAt > d.submitDateTime)) return false;
  for (const [id, x] of Object.entries(state.docs)) if (x.edinetCode === d.edinetCode && x.submittedAt < d.submitDateTime) delete state.docs[id];
  state.docs[d.docID] = { edinetCode: d.edinetCode, submittedAt: d.submitDateTime, status: "pending", attempts: 0 };
  if (!state.companies[d.edinetCode]) state.companies[d.edinetCode] = blank(d);
  return true;
}

export function storeDoc(state: HolderState, docId: string, rows: XbrlRow[]) {
  const d = state.docs[docId];
  const c = state.companies[d.edinetCode];
  const m = parseShareholderMap(rows);
  const nameEn = rows.find(r => r.element === "jpdei_cor:FilerNameInEnglishDEI")?.value.trim();
  if (nameEn && nameEn !== "－") c.nameEn = nameEn;
  const end = rows.find(r => r.element === "jpdei_cor:CurrentFiscalYearEndDateDEI")?.value.trim();
  Object.assign(c, m, { asOf: end && /^\d{4}-\d{2}-\d{2}$/.test(end) ? end : c.asOf, source: { docId, submittedAt: d.submittedAt }, updatedAt: new Date().toISOString() });
}

/** 政策保有株式の銘柄名を上場会社の名前と突き合わせ、会社ごとの heldBy を作り直す */
export function buildHeldBy(state: HolderState, names: Map<string, string>) {
  for (const c of Object.values(state.companies)) c.heldBy = [];
  // 名前→EDINET コード（同じ名前が2社あれば使わない）
  const byKey = new Map<string, string | null>();
  for (const [edinet, name] of names) {
    const k = nameKey(name);
    if (k.length < 2) continue;
    byKey.set(k, byKey.has(k) && byKey.get(k) !== edinet ? null : edinet);
  }
  for (const holder of Object.values(state.companies)) {
    const add = (via: HeldBy["via"]) => (h: ShareholderMap["crossHoldings"][number]) => {
      const target = byKey.get(nameKey(h.name));
      if (!target || target === holder.edinetCode) return;
      const t = state.companies[target];
      if (!t) return;
      t.heldBy.push({ edinetCode: holder.edinetCode, secCode: holder.secCode, name: holder.name, via, type: h.type, shares: h.shares, bookValueYen: h.bookValueYen, change: h.change, mutual: h.mutual, asOf: holder.asOf });
    };
    holder.crossHoldings.forEach(add("company"));
    holder.largestSubsidiaryCrossHoldings.forEach(add("subsidiary"));
  }
  for (const c of Object.values(state.companies)) c.heldBy.sort((a, b) => (b.bookValueYen ?? -1) - (a.bookValueYen ?? -1));
}

export function toRead(state: HolderState, max = MAX_READ): string[] {
  return Object.entries(state.docs)
    .filter(([, d]) => d.status === "pending" && d.attempts < MAX_ATTEMPTS)
    .sort((a, b) => b[1].submittedAt.localeCompare(a[1].submittedAt))
    .slice(0, max)
    .map(([id]) => id);
}

const ready = (c: CompanyHolders) => c.source != null;

export function buildIndex(state: HolderState) {
  const companies = Object.values(state.companies)
    .filter(ready)
    .map(c => [c.edinetCode, c.secCode, c.name, c.nameEn] as const);
  return { version: 1 as const, generatedAt: state.generatedAt, source: SOURCE, count: companies.length, companies };
}

async function main() {
  const dir = process.argv[2] || "data";
  const key = process.env.EDINET_API_KEY;
  if (!key) throw new Error("EDINET_API_KEY is not set");
  const statePath = join(dir, "state.json");
  const prev: HolderState | null = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : null;
  const fresh = !prev || prev.parser !== PARSER;
  const state: HolderState = fresh ? { version: 1, parser: PARSER, generatedAt: "", docs: {}, companies: {} } : prev;
  if (prev && fresh) for (const [id, d] of Object.entries(prev.docs)) state.docs[id] = { ...d, status: "pending", attempts: 0 };
  if (prev && fresh) state.companies = prev.companies;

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

  // 上場会社の名前の一覧（EDINET コードリスト）。読めなければ読み終えた会社の名前だけで突き合わせる
  const names = new Map<string, string>();
  try {
    const codes = await codeList();
    for (const [edinet, x] of codes) if (x.secCode) names.set(edinet, x.name);
    for (const c of Object.values(state.companies)) {
      const x = codes.get(c.edinetCode);
      if (x) Object.assign(c, { secCode: x.secCode ?? c.secCode, nameEn: c.nameEn ?? x.nameEn });
    }
  } catch (e) {
    console.log("code list failed", (e as Error).message);
  }
  for (const c of Object.values(state.companies)) if (!names.has(c.edinetCode)) names.set(c.edinetCode, c.name);
  // 名前の判定を直したときに、読み直さずに記録済みの大株主にも当てる（個人の判定は戻らない）
  for (const c of Object.values(state.companies)) for (const s of c.majorShareholders) if (s.name !== "individual") s.name = shareholderName(s.name);
  buildHeldBy(state, names);

  state.generatedAt = new Date().toISOString();
  rmSync(join(dir, "c"), { recursive: true, force: true });
  mkdirSync(join(dir, "c"), { recursive: true });
  writeFileSync(statePath, JSON.stringify(state));
  writeFileSync(join(dir, "index.json"), JSON.stringify(buildIndex(state)));
  for (const c of Object.values(state.companies)) if (ready(c)) writeFileSync(join(dir, "c", `${c.edinetCode}.json`), JSON.stringify(c));
  const pending = Object.values(state.docs).filter(d => d.status === "pending").length;
  const linked = Object.values(state.companies).reduce((s, c) => s + c.heldBy.length, 0);
  console.log(`listed ${listed}, read ${read}, pending ${pending}, companies ${Object.values(state.companies).filter(ready).length}, heldBy links ${linked}`);
}

if (process.argv[1]?.endsWith("holder-sync.ts")) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
