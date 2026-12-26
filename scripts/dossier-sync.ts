/**
 * 13号 Japan Company Dossier のデータ作り（GitHub Actions で1時間ごと）: npx tsx scripts/dossier-sync.ts <データの置き場> <書き出し先>
 * <データの置き場> には店の日本の商品のデータ用の枝を、枝の名前のフォルダで置く:
 *   fin-data/（index.json・c/）、stake-data/（meta.json・days/）、buyback-data/（index.json・c/）、
 *   tob-data/tob.json、event-data/events.json、offer-data/offers.json、ipo-data/ipo.json
 * 各商品の有料の本体を、手元のファイルを読むように差し替えて会社ごとに呼び、
 * <書き出し先>/index.json（一覧）と <書き出し先>/c/<EDINETコード>.json（1社分）を書く。EDINET には繋がない。
 * 出典: EDINET（金融庁）、PDL1.0。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setFinLoader } from "../lib/products/japan-company-financials/product";
import { setStakeLoader } from "../lib/products/japan-large-holding-watch/data";
import { setBuybackLoader } from "../lib/products/japan-share-buyback-watch/product";
import { setTobLoader } from "../lib/products/japan-tender-offer-watch/product";
import { setEventLoader } from "../lib/products/japan-corporate-event-watch/product";
import { setOfferLoader } from "../lib/products/japan-equity-offering-watch/product";
import { setIpoLoader } from "../lib/products/japan-ipo-facts/product";
import { assemble, buildSections, indexRow, DOSSIER_SECTIONS, type CompanyId, type DossierIndexRow, type DossierSection } from "../lib/products/japan-company-dossier/build";

export const SOURCE =
  "EDINET (Financial Services Agency of Japan), PDL1.0 https://www.digital.go.jp/resources/open_data/public_data_license_v1.0 — extracted and processed by AI Agent Shop";

export type DossierIndex = {
  version: 1;
  generatedAt: string;
  source: string;
  /** 各区分の元データの更新時刻 */
  sources: Record<DossierSection, string | null>;
  count: number;
  companies: DossierIndexRow[];
};

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, "utf8"));
}
function readOrNull(path: string): Json | null {
  return existsSync(path) ? readJson(path) : null;
}

/** 手元のファイルを読むように各商品の読み方を差し替え、各元データの更新時刻を返す */
export function useLocalData(dir: string): Record<DossierSection, string | null> {
  const p = (...a: string[]) => join(dir, ...a);
  const fin = readJson(p("fin-data", "index.json"));
  setFinLoader({ index: async () => fin, company: async e => readOrNull(p("fin-data", "c", `${e}.json`)) });
  const stakeMeta = readJson(p("stake-data", "meta.json"));
  setStakeLoader(async path => (path === "meta.json" ? stakeMeta : readJson(p("stake-data", path))));
  const bb = readJson(p("buyback-data", "index.json"));
  setBuybackLoader({ index: async () => bb, company: async e => readOrNull(p("buyback-data", "c", `${e}.json`)) });
  const tob = readJson(p("tob-data", "tob.json"));
  setTobLoader(async () => tob);
  const ev = readJson(p("event-data", "events.json"));
  setEventLoader(async () => ev);
  const off = readJson(p("offer-data", "offers.json"));
  setOfferLoader(async () => off);
  const ipo = readJson(p("ipo-data", "ipo.json"));
  setIpoLoader(async () => ipo);
  return {
    financials: fin.generatedAt ?? null,
    largeHoldings: stakeMeta.generatedAt ?? null,
    shareBuybacks: bb.generatedAt ?? null,
    tenderOffers: tob.generatedAt ?? null,
    equityOfferings: off.generatedAt ?? null,
    corporateEvents: ev.generatedAt ?? null,
    ipo: ipo.generatedAt ?? null,
  };
}

/** 対象の会社: どれかの元データに出てくる国内の会社（EDINET コードで1つにまとめ、名前は財務の一覧を優先） */
export function companyUniverse(dir: string): CompanyId[] {
  const p = (...a: string[]) => join(dir, ...a);
  const map = new Map<string, CompanyId>();
  const add = (e: string | null | undefined, sec: string | null | undefined, name: string | null | undefined, nameEn: string | null | undefined) => {
    if (!e || !/^E\d{5}$/.test(e) || !name) return;
    const s = sec ? String(sec).slice(0, 4).toUpperCase() : null;
    const cur = map.get(e);
    if (!cur) map.set(e, { edinetCode: e, secCode: s, name, nameEn: nameEn ?? null });
    else {
      cur.secCode ??= s;
      cur.nameEn ??= nameEn ?? null;
    }
  };
  for (const r of readJson(p("fin-data", "index.json")).companies as [string, string | null, string, string | null][]) add(r[0], r[1], r[2], r[3]);
  for (const r of readJson(p("buyback-data", "index.json")).companies as { e: string; s: string | null; n: string; ne: string | null }[]) add(r.e, r.s, r.n, r.ne);
  for (const t of Object.values(readJson(p("tob-data", "tob.json")).tenders) as Json[]) add(t.target?.edinetCode, t.target?.secCode, t.target?.name, t.target?.nameEn);
  for (const f of Object.values(readJson(p("event-data", "events.json")).filings) as Json[]) add(f.company?.edinetCode, f.company?.secCode, f.company?.name, f.company?.nameEn);
  for (const f of Object.values(readJson(p("offer-data", "offers.json")).filings) as Json[]) add(f.company?.edinetCode, f.company?.secCode, f.company?.name, f.company?.nameEn);
  for (const c of Object.values(readJson(p("ipo-data", "ipo.json")).companies) as Json[]) add(c.edinetCode, c.secCode, c.company, null);
  const meta = readJson(p("stake-data", "meta.json"));
  for (const day of Object.keys(meta.meta?.days ?? {})) {
    const f = p("stake-data", "days", `${day}.json`);
    if (!existsSync(f)) continue;
    for (const x of readJson(f).filings as Json[]) add(x.issuerEdinetCode, x.report?.issuerCode, x.report?.issuerName, null);
  }
  return [...map.values()].sort((a, b) => a.edinetCode.localeCompare(b.edinetCode));
}

/** まとめを1回作って書く（テストで時刻を差し替えられる）。元データが止まっている区分があれば、一覧を書かずに例外 */
export async function syncDossier(dataDir: string, outDir: string, now = Date.now()) {
  const sources = useLocalData(dataDir);
  const companies = companyUniverse(dataDir);
  const generatedAt = new Date(now).toISOString();
  mkdirSync(join(outDir, "c"), { recursive: true });
  const rows: DossierIndexRow[] = [];
  const failures: Partial<Record<DossierSection, number>> = {};
  for (const c of companies) {
    const d = assemble(c, await buildSections(c, now), generatedAt);
    for (const k of Object.keys(d.unavailable) as DossierSection[]) failures[k] = (failures[k] ?? 0) + 1;
    // 何も載っていない会社は書かない（一覧にも載せない）
    if (DOSSIER_SECTIONS.every(k => d.sections[k] == null) && !Object.keys(d.unavailable).length) continue;
    writeFileSync(join(outDir, "c", `${c.edinetCode}.json`), JSON.stringify(d));
    rows.push(indexRow(d));
  }
  // 1つの区分が半分以上の会社で読めないなら、元データが止まっている。古いまとめを上書きせずに止める
  const broken = (Object.entries(failures) as [DossierSection, number][]).filter(([, n]) => n >= companies.length * 0.5);
  if (broken.length) throw new Error(`元データが読めない区分: ${broken.map(([k]) => k).join(", ")}`);
  const index: DossierIndex = { version: 1, generatedAt, source: SOURCE, sources, count: rows.length, companies: rows };
  writeFileSync(join(outDir, "index.json"), JSON.stringify(index));
  return { count: rows.length, targets: companies.length, failures };
}

async function main() {
  const [dataDir, outDir] = process.argv.slice(2);
  if (!dataDir || !outDir) throw new Error("使い方: npx tsx scripts/dossier-sync.ts <データの置き場> <書き出し先>");
  const started = Date.now();
  const r = await syncDossier(dataDir, outDir);
  console.log(`dossier: ${r.count}社（対象 ${r.targets}）、読めなかった区分 ${JSON.stringify(r.failures)}、${Math.round((Date.now() - started) / 1000)}秒`);
}

if (process.argv[1]?.endsWith("dossier-sync.ts")) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
