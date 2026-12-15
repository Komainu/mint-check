/**
 * 8号 Japan Tender Offer Watch のデータ作り（GitHub Actions で1時間ごとに動く）: npx tsx scripts/tob-sync.ts data
 * EDINET API（鍵は環境変数 EDINET_API_KEY）から公開買付の書類（届出書・訂正・撤回・報告書・意見表明）を探して読み、
 *   data/state.json … 読んだ書類と会社コードの対応（次の回のため。店は読まない）
 *   data/tob.json   … 1件ずつにまとめた公開買付（店はこれだけ読む）
 * を書く。Workers の無料プランは CPU 10ms のため、zip の展開と読み取りはここ（Actions）で行う。
 * 出典: EDINET（金融庁）、PDL1.0。取得は API のみ（EDINET の規約でスクレイピングは禁止）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { parseEdinetCsv } from "./ipo-sync";
import { isTenderOfferDoc, parseDoc, type DocFacts, type DocMeta, type XbrlRow } from "../lib/products/japan-tender-offer-watch/parse";
import { buildCases, type CompanyInfo } from "../lib/products/japan-tender-offer-watch/cases";
import { TOB_SOURCE, type TobData } from "../lib/products/japan-tender-offer-watch/data";

const API = "https://api.edinet-fsa.go.jp/api/v2";
/** 読み方を変えたら上げる。違えば読み直す */
export const PARSER = 1;

export interface TobState {
  version: 1;
  parser: number;
  generatedAt: string;
  docs: Record<string, DocFacts>;
  companies: Record<string, CompanyInfo>;
}

/** 公開買付の CSV（jptoo-ton/tor/pst、jptoi）だけを読む */
export function tobRowsFromZip(zip: Uint8Array): XbrlRow[] {
  const files = unzipSync(zip, { filter: f => /XBRL_TO_CSV\/jpto.*\.csv$/.test(f.name) });
  const out: XbrlRow[] = [];
  for (const data of Object.values(files)) out.push(...parseEdinetCsv(new TextDecoder("utf-16le").decode(data)));
  return out;
}

/** 古い書類を捨てる日数（公開買付の期間は最長60営業日。結果の報告まで含めて余裕をみる） */
const KEEP_DAYS = 240;

/** 状態から店用の tob.json を作る（ここはテストでも使う） */
export function buildTobData(state: TobState, now = new Date()): TobData {
  const docs = Object.values(state.docs);
  const cases = buildCases(docs, state.companies);
  const coverageFrom = docs.reduce<string | null>((m, d) => (!m || d.submittedAt < m ? d.submittedAt : m), null)?.slice(0, 10) ?? null;
  return { version: 1, generatedAt: now.toISOString(), source: TOB_SOURCE, coverageFrom, cases };
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function main() {
  const dir = process.argv[2] || "data";
  const key = process.env.EDINET_API_KEY;
  if (!key) throw new Error("EDINET_API_KEY is not set");
  const statePath = `${dir}/state.json`;
  const prev: TobState | null = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : null;
  const fresh = !prev || prev.parser !== PARSER;
  const state: TobState = { version: 1, parser: PARSER, generatedAt: "", docs: fresh ? {} : prev.docs, companies: prev?.companies ?? {} };

  // 初回（と読み方を変えた時）は150日、以後は直近10日を見直す（訂正・取下げが出るため）
  const lookback = fresh ? 150 : 10;
  const today = new Date();
  const todo: DocMeta[] = [];
  let listFailed = 0;
  for (let i = 0; i < lookback; i++) {
    const day = new Date(today.getTime() + 9 * 3600_000 - i * 86_400_000).toISOString().slice(0, 10);
    try {
      const j = (await getJson(`${API}/documents.json?date=${day}&type=2&Subscription-Key=${key}`)) as { results?: DocMeta[] };
      for (const d of j.results ?? []) {
        // 上場会社の証券コードと名前（対象会社のコードを引くため）
        if (d.edinetCode && d.secCode) state.companies[d.edinetCode] = { secCode: d.secCode.slice(0, 4), name: d.filerName };
        if (!DOC_TYPES.has(d.docTypeCode)) continue;
        if (d.withdrawalStatus === "1") {
          delete state.docs[d.docID];
          continue;
        }
        if (isTenderOfferDoc(d) && !state.docs[d.docID]) todo.push(d);
      }
    } catch (e) {
      listFailed++;
      console.log("list failed", day, (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 200));
  }
  if (listFailed === lookback) throw new Error("EDINET list failed for every day");

  todo.sort((a, b) => a.submitDateTime.localeCompare(b.submitDateTime));
  let fetched = 0;
  for (const d of todo) {
    if (fetched >= 400) break;
    try {
      let rows: XbrlRow[] = [];
      if (d.csvFlag === "1") {
        const res = await fetch(`${API}/documents/${d.docID}?type=5&Subscription-Key=${key}`, { signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        rows = tobRowsFromZip(new Uint8Array(await res.arrayBuffer()));
        await new Promise(r => setTimeout(r, 300));
      }
      state.docs[d.docID] = parseDoc(d, rows);
      fetched++;
      console.log("parsed", d.docID, d.docTypeCode, d.filerName);
    } catch (e) {
      console.log("doc failed", d.docID, (e as Error).message);
    }
  }

  const cutoff = new Date(today.getTime() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const [id, d] of Object.entries(state.docs)) if (d.submittedAt.slice(0, 10) < cutoff) delete state.docs[id];

  state.generatedAt = new Date().toISOString();
  const data = buildTobData(state);
  mkdirSync(dir, { recursive: true });
  writeFileSync(statePath, JSON.stringify(state));
  writeFileSync(`${dir}/tob.json`, JSON.stringify(data));
  console.log(`docs ${Object.keys(state.docs).length}, cases ${data.cases.length}, newly parsed ${fetched}, waiting ${Math.max(0, todo.length - fetched)}`);
}

const DOC_TYPES = new Set(["240", "250", "260", "270", "280", "290", "300", "310", "320"]);

if (process.argv[1]?.endsWith("tob-sync.ts")) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
