/**
 * Japan Company Dossier のテスト: npx tsx scripts/dossier-test.ts
 * 外には接続しない。見本は 2026-12-21 の各商品のデータ用の枝から、4社分（トヨタ・Solvvy・artience・ヒューマンアジャスト）だけ抜き出したもの（公開情報、PDL1.0）。
 */
import { companyUniverse, useLocalData } from "./dossier-sync";
import { assemble, buildSections, indexRow, type Dossier } from "../lib/products/japan-company-dossier/build";
import { japanCompanyDossier, runDossier, runDossierSample, setDossierLoader } from "../lib/products/japan-company-dossier/product";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};
const FX = "scripts/fixtures/dossier";

async function main() {
  const sources = useLocalData(FX);
  const now = Date.parse("2026-12-21T19:40:00Z");
  expect("元データ7つの更新時刻を持つ", Object.values(sources).every(v => typeof v === "string"));

  const universe = companyUniverse(FX);
  expect("対象は4社（新規上場で財務のない会社も入る）", universe.length === 4 && universe.some(c => c.edinetCode === "E42373"));
  expect("名前は財務の一覧から", universe.find(c => c.edinetCode === "E02144")?.name === "トヨタ自動車株式会社");

  const generatedAt = new Date(now).toISOString();
  const all: Dossier[] = [];
  for (const c of universe) all.push(assemble(c, await buildSections(c, now), generatedAt));
  const by = (e: string) => all.find(d => d.company.edinetCode === e)!;

  const toyota = by("E02144");
  expect("トヨタ: 財務と自社株買いがある", toyota.sections.financials != null && toyota.sections.shareBuybacks != null);
  expect("トヨタ: 30日の5%届出はなし", toyota.sections.largeHoldings === null && toyota.summary.largeHoldingFilings30d === 0);
  expect("トヨタ: 読めなかった区分はない", Object.keys(toyota.unavailable).length === 0);
  expect("共通の項目（出典・注意書き）は区分から外す", !("disclaimer" in (toyota.sections.financials ?? {})) && !("source" in (toyota.sections.financials ?? {})));
  expect("最新の決算期", typeof toyota.summary.latestAnnualPeriodEnd === "string");

  const artience = by("E00903");
  expect("artience: 公開買付けがある", (artience.summary.tenderOffers100d as number) >= 1);
  expect("artience: 5%届出は30日の窓の3件（11/20 の1件は窓の外）", artience.summary.largeHoldingFilings30d === 3);

  const solvvy = by("E33854");
  expect("Solvvy: 増資の届出がある", (solvvy.summary.equityOfferings180d as number) >= 1);
  const offer = (solvvy.sections.equityOfferings?.offerings as { allottees?: string[] }[] | undefined)?.[0];
  expect("増資の中身は12号と同じ形（割当先の欄がある）", offer != null && Array.isArray(offer.allottees));

  const ipo = by("E42373");
  expect("新規上場の会社は IPO の区分だけ", ipo.sections.ipo != null && ipo.sections.financials === null && ipo.summary.ipoFiling === true);

  // 元データが古いときは、その区分を「読めない」として理由を残す
  const late = await buildSections(universe[0], now + 2 * 86_400_000);
  expect("元データが古ければ区分ごとに理由を残す", !late.financials.ok && !late.tenderOffers.ok);

  // 店の窓口
  const index = { version: 1 as const, generatedAt, source: "EDINET", sources, count: all.length, companies: all.map(indexRow) };
  setDossierLoader({ index: async () => index, company: async e => all.find(d => d.company.edinetCode === e) ?? null });
  const r = await runDossier({ code: "7203" }, now);
  const b = r.body as Record<string, unknown>;
  expect("7203 で 200、会社・まとめ・各区分・出典", r.status === 200 && (b.company as { secCode: string }).secCode === "7203" && "summary" in b && "financials" in b && "ipo" in b && typeof b.source === "string");
  expect("EDINET コードでも引ける", (await runDossier({ code: "E00903" }, now)).status === 200);
  expect("5桁の証券コードも読む", (await runDossier({ code: "72030" }, now)).status === 200);
  expect("知らない会社は 404", (await runDossier({ code: "9999" }, now)).status === 404);
  expect("形の違うコードは 400", (await runDossier({ code: "abc" }, now)).status === 400);
  expect("何も無ければ 400", (await runDossier({}, now)).status === 400);
  const qr = await runDossier({ q: "トヨタ" }, now);
  expect("社名で探すとコードの一覧", qr.status === 200 && (qr.body as { companies: { code: string }[] }).companies[0]?.code === "7203");
  expect("英語名でも探せる", ((await runDossier({ q: "artience" }, now)).body as { count?: number }).count === 1);
  expect("12時間より古ければ 503", (await runDossier({ code: "7203" }, now + 13 * 3600_000)).status === 503);
  const s = await runDossierSample("https://example/api/japan-company-dossier", now);
  const sb = s.body as { companies: number; mostActive: unknown[]; fullData: { price: string } };
  expect("見本: 社数と出来事の多い会社、価格", s.status === 200 && sb.companies === 4 && sb.mostActive.length === 3 && sb.fullData.price === "$0.03");
  setDossierLoader({
    index: async () => {
      throw new Error("down");
    },
    company: async () => null,
  });
  expect("読めなければ 502", (await runDossier({ code: "7203" }, now)).status === 502);
  setDossierLoader(null);
  expect("説明は500文字以内、タグ5つ以内、価格は $0.03", japanCompanyDossier.description.length <= 500 && japanCompanyDossier.tags.length <= 5 && japanCompanyDossier.price() === "$0.03");

  if (failed) {
    console.log(`${failed} 件失敗`);
    process.exit(1);
  }
  console.log("すべて通過");
}
main();
