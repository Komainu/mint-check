/**
 * Japan IPO Facts のテスト: npx tsx scripts/ipo-test.ts
 * 外には接続しない。見本は 2026-12-14 に EDINET API で取った実物の届出書の一部（公開情報、PDL1.0）。
 */
import { readFileSync } from "node:fs";
import { parseIpoFacts, type XbrlRow } from "../lib/products/japan-ipo-facts/parse";
import { japanIpoFacts, runIpoFacts, setIpoLoader } from "../lib/products/japan-ipo-facts/product";
import { parseEdinetCsv, isIpoFiling } from "./ipo-sync";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};
const load = (id: string): XbrlRow[] =>
  readFileSync(`scripts/fixtures/ipo/${id}.txt`, "utf8").split("\n").filter(Boolean).map(l => {
    const [el, ctx, ...v] = l.slice(3).split(" | ");
    return { element: el.trim(), context: ctx.trim(), value: v.join(" | ") };
  });
const meta = (id: string, t: string) => ({ edinetCode: "E" + id.slice(-5), secCode: null, company: id, docId: id, docTypeCode: t, submittedAt: "2026-12-11 15:30" });

async function main() {
  const a = parseIpoFacts(load("S100ZN5D"), meta("S100ZN5D", "040"));
  expect("グロース市場・上場日 12/18", a.listing.market === "東京証券取引所グロース市場" && a.listing.date === "2026-12-18");
  expect("仮条件 1,800〜1,890 円、公募価格 1,890 円（上限）", a.price.rangeLowYen === 1800 && a.price.rangeHighYen === 1890 && a.price.offerPriceYen === 1890 && a.price.positionInRange === "top");
  expect("公募 580,000・売出 610,700・OA 178,600 株", a.shares.newIssue === 580000 && a.shares.secondary === 610700 && a.shares.overallotment === 178600);
  expect("売出の割合 51.3%", a.shares.secondaryPct === 51.3);
  expect("ファンド・組合の売出を数える（売出人の名前は返さない）", (a.shares.secondaryByFunds ?? 0) > 0 && !JSON.stringify(a.shares).includes("株式会社"));
  expect("吸収金額は3つの合計", a.amounts.absorptionYen === 887400000 + 1154223000 + 337554000 && a.amounts.estimated === false);
  expect("手取金 962,504,000 円", a.amounts.netProceedsYen === 962504000);
  expect("ロックアップ 90日・180日", JSON.stringify(a.lockup.days) === "[90,180]");
  expect("ブックビルディング期間", a.bookBuilding.from === "2026-12-11" && a.bookBuilding.to === "2026-12-16");

  const b = parseIpoFacts(load("S100ZIO9"), meta("S100ZIO9", "030"));
  expect("最初の届出書は想定価格・見込額", b.price.status === "assumed" && b.price.assumedPriceYen === 1890 && b.amounts.estimated && b.docType === "initial");

  const c = parseIpoFacts(load("S100ZNH3"), meta("S100ZNH3", "040"));
  expect("福証 Q-Board、公募価格 660 円（上限）", c.listing.market === "福岡証券取引所Q-Board市場" && c.price.offerPriceYen === 660 && c.price.positionInRange === "top");
  expect("個人の売出人はファンドに数えない", c.shares.sellerCount === 1 && c.shares.secondaryByFunds === 0);

  const fin = parseIpoFacts(
    [
      { element: "jpcrp_cor:NetSalesSummaryOfBusinessResults", context: "Prior2YearDuration_NonConsolidatedMember", value: "864625000" },
      { element: "jpcrp_cor:NetSalesSummaryOfBusinessResults", context: "Prior1YearDuration_NonConsolidatedMember", value: "1388099000" },
      { element: "jpcrp_cor:RevenueIFRSSummaryOfBusinessResults", context: "Prior1YearDuration", value: "1873795000" },
      { element: "jpcrp_cor:RevenueIFRSSummaryOfBusinessResults", context: "Prior2YearDuration", value: "864625000" },
      { element: "jpcrp_cor:NetIncomeLossSummaryOfBusinessResults", context: "Prior1YearDuration_NonConsolidatedMember", value: "-354335000" },
    ],
    meta("S100FIN00", "030"),
  );
  expect("業績: 直近期（Prior1）を最新として読み、連結（IFRS）を優先", fin.financials.netSalesYen === 1873795000 && fin.financials.netSalesPriorYen === 864625000 && fin.financials.netIncomeYen === -354335000);

  const csv = '﻿"要素ID"\t"項目名"\t"コンテキストID"\t"相対年度"\t"連結・個別"\t"期間・時点"\t"ユニットID"\t"単位"\t"値"\n"jpcrp_cor:NetSalesSummaryOfBusinessResults"\t"売上高"\t"CurrentYearDuration"\t"当期"\t"連結"\t"期間"\t"JPY"\t"円"\t"2946648000"\n"jpcrp_cor:X"\t"a"\t"FilingDateInstant"\t""\t""\t""\t""\t""\t"改行を\n含む ""値"""\n';
  const rows = parseEdinetCsv(csv);
  expect("EDINET の CSV（囲み・改行・二重引用符）を読む", rows.length === 2 && rows[0].value === "2946648000" && rows[1].value === '改行を\n含む "値"');
  expect("新規公開の届出書だけを拾う", isIpoFiling({ docTypeCode: "040", docDescription: "訂正有価証券届出書（新規公開時）", withdrawalStatus: "0", csvFlag: "1" }) && !isIpoFiling({ docTypeCode: "030", docDescription: "有価証券届出書（組込方式）", withdrawalStatus: "0", csvFlag: "1" }));

  const now = Date.parse("2026-12-14T10:00:00Z");
  const data = { version: 1 as const, generatedAt: "2026-12-14T09:30:00Z", source: "EDINET", companies: { E00001: { ...a, secCode: "249A" }, E00002: { ...b, listing: { market: null, date: "2026-10-01" } } } };
  setIpoLoader(async () => data);
  const list = await runIpoFacts({}, now);
  expect("一覧は上場前と直近だけ", list.status === 200 && (list.body as { count: number }).count === 1);
  const one = await runIpoFacts({ code: "249A0" }, now);
  expect("5桁のコードでも1社を返す", one.status === 200 && (one.body as { company: string }).company === "S100ZN5D");
  const byName = await runIpoFacts({ q: "S100ZIO" }, now);
  expect("名前で探せる（上場済みも含む）", byName.status === 200 && (byName.body as { count: number }).count === 1);
  expect("見つからなければ 404（課金なし）", (await runIpoFacts({ code: "9999" }, now)).status === 404);
  expect("不正なコードは 400", (await runIpoFacts({ code: "abc!" }, now)).status === 400);
  expect("6時間より古いデータは 503", (await runIpoFacts({}, now + 7 * 3600_000)).status === 503);
  setIpoLoader(async () => { throw new Error("down"); });
  expect("データが読めなければ 502", (await runIpoFacts({}, now)).status === 502);
  setIpoLoader(null);
  expect("説明文は500字以内、タグ5個", japanIpoFacts.description.length <= 500 && japanIpoFacts.tags.length <= 5);

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  process.exit(failed ? 1 : 0);
}
void main();
