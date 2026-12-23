/**
 * 16号 Japan Stock Screener のデータ作り（GitHub Actions で1時間ごと）: npx tsx scripts/screen-sync.ts <fin-data の置き場> <書き出し先> [--no-codelist]
 * <fin-data の置き場> には枝 fin-data（index.json・c/<EDINETコード>.json）を置く。各社の最新の通期1行に計算を足し、
 * <書き出し先>/screen.json（説明）・screen.bin（数字）・screen.tsv（社名）に全社をまとめる（形は lib/products/japan-stock-screener/screen.ts の encode）。業種は EDINET コード一覧（Edinetcode.zip、鍵は不要）の「提出者業種」。
 * --no-codelist は手元の試し用（業種なし）。出典: EDINET（金融庁）、PDL1.0。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { csvLine } from "./tob-sync";
import type { CompanyFinancials } from "../lib/products/japan-company-financials/parse";
import { buildRecord, encode, SECTOR_EN, type ScreenMeta, type ScreenRecord } from "../lib/products/japan-stock-screener/screen";

export const SOURCE =
  "EDINET (Financial Services Agency of Japan), PDL1.0 https://www.digital.go.jp/resources/open_data/public_data_license_v1.0 — extracted and processed by AI Agent Shop";
const CODELIST = "https://disclosure2dl.edinet-fsa.go.jp/searchdocument/codelist/Edinetcode.zip";
/** これより少ない社数なら、データが壊れたとみて書かない */
export const MIN_ROWS = 3000;

/** EDINET コード一覧の CSV（2行目が見出し）から、証券コードのある会社の業種（10列目）を読む */
export function parseSectors(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/).slice(2)) {
    const c = csvLine(line);
    if (!/^E\d{5}$/.test(c[0] ?? "")) continue;
    if (!(c[11] ?? "").trim()) continue;
    const s = (c[10] ?? "").trim();
    if (s) out[c[0]] = s;
  }
  return out;
}

async function readSectors(): Promise<Record<string, string>> {
  const res = await fetch(CODELIST, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
  return parseSectors(new TextDecoder("shift_jis").decode(Object.values(files)[0]));
}

/** 全社の記録を作る（外には繋がない） */
export function buildScreen(
  index: { generatedAt: string; companies: readonly (readonly [string, ...unknown[]])[] },
  read: (edinetCode: string) => CompanyFinancials | null,
  sectors: Record<string, string>,
  now: number,
): { meta: ScreenMeta; bin: Uint8Array; tsv: string } {
  const recs: ScreenRecord[] = [];
  for (const [e] of index.companies) {
    const c = read(e);
    if (!c) continue;
    const r = buildRecord(c, sectors[e] ?? null);
    if (r) recs.push(r);
  }
  recs.sort((a, b) => String(a.secCode ?? a.edinetCode).localeCompare(String(b.secCode ?? b.edinetCode)));
  return encode(recs, { version: 1, generatedAt: new Date(now).toISOString(), finUpdatedAt: index.generatedAt, source: SOURCE });
}

async function main() {
  const [src, out, flag] = process.argv.slice(2);
  if (!src || !out) throw new Error("usage: screen-sync.ts <fin-data dir> <out dir> [--no-codelist]");
  const index = JSON.parse(readFileSync(join(src, "index.json"), "utf8"));
  const sectors = flag === "--no-codelist" ? {} : await readSectors();
  if (flag !== "--no-codelist" && Object.keys(sectors).length < MIN_ROWS)
    throw new Error(`EDINET code list looks wrong: ${Object.keys(sectors).length} sectors`);
  const { meta, bin, tsv } = buildScreen(
    index,
    e => {
      const p = join(src, "c", `${e}.json`);
      return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as CompanyFinancials) : null;
    },
    sectors,
    Date.now(),
  );
  if (meta.count < MIN_ROWS) throw new Error(`only ${meta.count} companies; not writing`);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "screen.json"), JSON.stringify(meta));
  writeFileSync(join(out, "screen.bin"), bin);
  writeFileSync(join(out, "screen.tsv"), tsv);
  const unmapped = meta.sectors.filter(s => !(s in SECTOR_EN));
  console.log(
    `screen ${meta.count} companies, bin ${(bin.length / 1024).toFixed(0)} KB, tsv ${(Buffer.byteLength(tsv) / 1024).toFixed(0)} KB, sectors ${meta.sectors.length} (no English: ${unmapped.join(" / ") || "none"}), fin ${meta.finUpdatedAt}`,
  );
}

if (process.argv[1]?.endsWith("screen-sync.ts"))
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
