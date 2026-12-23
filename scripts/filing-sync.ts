/**
 * 15号 Japan Filing Feed のデータ作り（GitHub Actions で1時間ごと）: npx tsx scripts/filing-sync.ts data
 * EDINET API（鍵は環境変数 EDINET_API_KEY）の書類一覧（documents.json、日ごと）を読み、上場会社に関わる書類だけを残して書く。
 * 書類の中身は読まない（一覧だけ）。初回は31日分、以後は直近3日分の一覧を毎回読み直す（その日の書類が増える・取り下げられるため）。
 *   data/meta.json           更新時刻・日ごとの件数（店はまずこれを読む）
 *   data/days/<日付>.json     その日（日本時間の提出日）の書類
 *   data/c/<EDINETコード>.json 1社の直近31日の書類（提出者か対象の会社として関わったもの）
 *   data/companies.json      上場会社の表 { EDINETコード: [証券コード, 社名, 英語名] }（社名で探す用）
 * 出典: EDINET（金融庁）、PDL1.0。取得は API のみ（EDINET の規約でスクレイピングは禁止）。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { csvLine } from "./tob-sync";
import { partiesOf, SOURCE, toStored, type CompanyRow, type DocMeta, type FilingMeta, type StoredFiling } from "../lib/products/japan-filing-feed/feed";

export type { FilingMeta };

const API = "https://api.edinet-fsa.go.jp/api/v2";
export const PARSER = 2; // 2: 個人の提出者は名前と EDINET コードを残さない
export const KEEP_DAYS = 31;
const RECHECK_DAYS = 3;

const CODELIST = "https://disclosure2dl.edinet-fsa.go.jp/searchdocument/codelist/Edinetcode.zip";

/** EDINET コードリスト: 上場会社の表と、個人の提出者の EDINET コード（提出者種別が「個人」） */
export async function readCodeList(): Promise<{ companies: Record<string, CompanyRow>; individuals: Set<string> }> {
  const res = await fetch(CODELIST, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
  return parseCodeList(new TextDecoder("shift_jis").decode(Object.values(files)[0]));
}

export function parseCodeList(text: string): { companies: Record<string, CompanyRow>; individuals: Set<string> } {
  const companies: Record<string, CompanyRow> = {};
  const individuals = new Set<string>();
  for (const line of text.split(/\r?\n/).slice(2)) {
    const c = csvLine(line);
    if (!/^E\d{5}$/.test(c[0] ?? "")) continue;
    if ((c[1] ?? "").includes("個人")) individuals.add(c[0]);
    const sec = (c[11] ?? "").trim();
    if (sec) companies[c[0]] = [sec.slice(0, 4), c[6], c[7] || null];
  }
  return { companies, individuals };
}

const jstDay = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);

/**
 * 日ごとの書類を組み立てる（外には繋がない）。prev は前回の日ごとの書類、lists は今回読めた日の一覧。
 * 今回読めた日は入れ替え、読めなかった日は前回のまま残す。KEEP_DAYS より古い日は捨てる。
 */
export function buildDays(
  prev: Record<string, StoredFiling[]>,
  lists: Record<string, DocMeta[]>,
  listed: (e: string) => boolean,
  now: number,
  individual: (e: string) => boolean = () => false,
): Record<string, StoredFiling[]> {
  const cutoff = jstDay(now - (KEEP_DAYS - 1) * 86_400_000);
  const out: Record<string, StoredFiling[]> = {};
  for (const [day, list] of Object.entries(prev)) if (day >= cutoff) out[day] = list;
  for (const [day, metas] of Object.entries(lists)) {
    if (day < cutoff) continue;
    const seen = new Set<string>();
    const rows: StoredFiling[] = [];
    for (const m of metas) {
      const s = toStored(m, listed, individual);
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        rows.push(s);
      }
    }
    rows.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
    out[day] = rows;
  }
  return out;
}

/** 会社ごとの書類（新しい順） */
export function byCompany(days: Record<string, StoredFiling[]>, listed: (e: string) => boolean): Record<string, StoredFiling[]> {
  const out: Record<string, StoredFiling[]> = {};
  for (const day of Object.keys(days).sort().reverse()) {
    for (const f of days[day]) for (const e of partiesOf(f, listed)) (out[e] ??= []).push(f);
  }
  return out;
}

export function writeFeed(dir: string, days: Record<string, StoredFiling[]>, companies: Record<string, CompanyRow>, listed: (e: string) => boolean, rechecked: string[], now: number): FilingMeta {
  rmSync(join(dir, "days"), { recursive: true, force: true });
  rmSync(join(dir, "c"), { recursive: true, force: true });
  mkdirSync(join(dir, "days"), { recursive: true });
  mkdirSync(join(dir, "c"), { recursive: true });
  const order = Object.keys(days).sort().reverse();
  for (const day of order) writeFileSync(join(dir, "days", `${day}.json`), JSON.stringify({ date: day, filings: days[day] }));
  const per = byCompany(days, listed);
  for (const [e, list] of Object.entries(per)) writeFileSync(join(dir, "c", `${e}.json`), JSON.stringify({ edinetCode: e, filings: list }));
  writeFileSync(join(dir, "companies.json"), JSON.stringify(companies));
  const latest = order.map(d => days[d][0]?.at).find(Boolean) ?? null;
  const meta: FilingMeta = {
    version: 1,
    parser: PARSER,
    generatedAt: new Date(now).toISOString(),
    source: SOURCE,
    days: Object.fromEntries(order.map(d => [d, days[d].length])),
    rechecked,
    latestFiledAt: latest,
    companies: Object.keys(per).length,
  };
  writeFileSync(join(dir, "meta.json"), JSON.stringify(meta));
  return meta;
}

function readPrevDays(dir: string): Record<string, StoredFiling[]> {
  const out: Record<string, StoredFiling[]> = {};
  const d = join(dir, "days");
  if (!existsSync(d)) return out;
  for (const f of readdirSync(d)) {
    const m = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(f);
    if (m) out[m[1]] = (JSON.parse(readFileSync(join(d, f), "utf8")) as { filings: StoredFiling[] }).filings;
  }
  return out;
}

async function main() {
  const dir = process.argv[2] || "data";
  const key = process.env.EDINET_API_KEY;
  if (!key) throw new Error("EDINET_API_KEY is not set");
  mkdirSync(dir, { recursive: true });
  const prevMeta: FilingMeta | null = existsSync(join(dir, "meta.json")) ? JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) : null;
  const fresh = !prevMeta || prevMeta.parser !== PARSER;
  const prev = fresh ? {} : readPrevDays(dir);

  const { companies, individuals } = await readCodeList();
  if (Object.keys(companies).length < 3000) throw new Error(`EDINET code list looks wrong: ${Object.keys(companies).length} listed companies`);
  if (individuals.size < 100) throw new Error(`EDINET code list looks wrong: ${individuals.size} individual filers`);
  const listed = (e: string) => e in companies;

  const now = Date.now();
  const lookback = fresh ? KEEP_DAYS : RECHECK_DAYS;
  // 前回読めなかった日（一覧に無い日）も読み直す
  const want: string[] = [];
  for (let i = 0; i < KEEP_DAYS; i++) {
    const day = jstDay(now - i * 86_400_000);
    if (i < lookback || !(day in prev)) want.push(day);
  }
  const lists: Record<string, DocMeta[]> = {};
  const rechecked: string[] = [];
  for (const day of want) {
    try {
      const res = await fetch(`${API}/documents.json?date=${day}&type=2&Subscription-Key=${key}`, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = (await res.json()) as { metadata?: { status?: string; message?: string }; results?: DocMeta[] };
      if (j.metadata?.status && j.metadata.status !== "200") throw new Error(`status ${j.metadata.status} ${j.metadata.message ?? ""}`);
      lists[day] = j.results ?? [];
      rechecked.push(day);
    } catch (e) {
      console.log("list failed", day, (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 200));
  }
  if (fresh && rechecked.length < KEEP_DAYS / 2) throw new Error(`only ${rechecked.length} of ${KEEP_DAYS} days could be read`);
  // 直近の日が1日も読めないときは書かない（店は前回のデータのまま、古くなれば 503）
  if (!rechecked.some(d => d >= jstDay(now - (RECHECK_DAYS - 1) * 86_400_000))) throw new Error("no recent day could be read");

  const days = buildDays(prev, lists, listed, now, e => individuals.has(e));
  const meta = writeFeed(dir, days, companies, listed, rechecked, now);
  const total = Object.values(meta.days).reduce((a, b) => a + b, 0);
  console.log(`days ${Object.keys(meta.days).length}, filings ${total}, companies with filings ${meta.companies}, read lists ${rechecked.length}, latest ${meta.latestFiledAt}`);
}

if (process.argv[1]?.endsWith("filing-sync.ts")) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
