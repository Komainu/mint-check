/**
 * Japan Shareholder Map のテスト: npx tsx scripts/holder-test.ts
 * 外には接続しない。見本は 2026-12-22 に EDINET API で取った実物の有価証券報告書の該当要素（公開情報、PDL1.0）。
 */
import { readFileSync } from "node:fs";
import { addDoc, buildHeldBy, buildIndex, storeDoc, toRead, type HolderState } from "./holder-sync";
import { nameKey, parseShareholderMap, shareholderName, type XbrlRow } from "../lib/products/japan-shareholder-map/parse";
import { japanShareholderMap, runShareholderMap, runShareholderMapSample, setHolderLoader } from "../lib/products/japan-shareholder-map/product";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};
const rows = (id: string): XbrlRow[] =>
  readFileSync(`scripts/fixtures/holder/${id}.txt`, "utf8")
    .split("\n")
    .filter(l => l.startsWith("@@ "))
    .map(l => {
      const [element, context, ...v] = l.slice(3).split(" | ");
      return { element, context, value: v.join(" | ") };
    });

async function main() {
  // 大株主
  const toyota = parseShareholderMap(rows("S100Y8NY"));
  expect("トヨタ: 上位10名・合計51.07%・1位12.8%", toyota.majorShareholders.length === 10 && toyota.top10Pct === 51.07 && toyota.majorShareholders[0].pct === 12.8);
  expect("トヨタ: 自己株式 17.64%", toyota.treasury.pct === 17.64);
  expect("トヨタ: 所有者別（外国 22.8%・個人 28.42%）", toyota.ownershipByType?.foreign === 22.8 && toyota.ownershipByType?.individuals === 28.42);
  // 政策保有株式
  const kddi = toyota.crossHoldings.find(h => h.name === "KDDI(株)");
  expect("トヨタ: KDDI を政策保有（株数・計上額・前期・増えた・相手も保有）", !!kddi && kddi.shares === 363365900 && kddi.bookValueYen === 989627000000 && kddi.priorShares === 203294600 && kddi.change === "increased" && kddi.mutual === true);
  expect("トヨタ: 政策保有は42銘柄（みなし保有を含む）", toyota.crossHoldings.length === 42 && toyota.crossHoldings.some(h => h.type === "deemed"));
  expect("トヨタ: 相手が持たない銘柄は mutual=false", toyota.crossHoldings.find(h => h.name.startsWith("Joby"))?.mutual === false);
  // 持株会社（最大保有会社＝子会社の政策保有株式）
  const mufg = parseShareholderMap(rows("S100YJQO"));
  expect("MUFG: 提出会社の政策保有は無く、子会社（銀行）の分が78銘柄", mufg.crossHoldings.length === 0 && mufg.largestSubsidiaryCrossHoldings.length === 78);
  expect("MUFG: 子会社はトヨタを保有（相手も保有）", mufg.largestSubsidiaryCrossHoldings[0].name === "トヨタ自動車株式会社" && mufg.largestSubsidiaryCrossHoldings[0].mutual === true);
  expect("MUFG: 常任代理人の注記を外す", mufg.majorShareholders[2].name === "THE BANK OF NEW YORK MELLON AS DEPOSITARY BANK FOR DR HOLDERS");
  // 個人は名前を出さない
  const nishio = parseShareholderMap(rows("S100ZOPE"));
  expect("ニシオ: 4位の個人は individual、社員持株会は名前を出す", nishio.majorShareholders[3].name === "individual" && nishio.majorShareholders[4].name.includes("持株会"));
  const rakuten = parseShareholderMap(rows("S100XTNW"));
  expect("楽天: 同順位で11名、3位の個人は individual", rakuten.majorShareholders.length === 11 && rakuten.majorShareholders[2].name === "individual");
  expect("名前の判定: 信託口・外国の銀行・政府は法人、漢字の氏名は individual", shareholderName("日本マスタートラスト信託銀行株式会社(信託口)") !== "individual" && shareholderName("GOVERNMENT OF NORWAY(常任代理人 シティバンク)") === "GOVERNMENT OF NORWAY" && shareholderName("西尾　公志") === "individual" && shareholderName("重田 光時(常任代理人 株式会社三菱UFJ銀行)") === "individual" && shareholderName("本田 武市") === "individual" && shareholderName("生田允紀 信託口") === "individual" && shareholderName("株式会社十六銀行") !== "individual");
  expect("銘柄名と社名の突き合わせ（㈱・株式会社・全角）", nameKey("トヨタ自動車㈱") === nameKey("トヨタ自動車株式会社") && nameKey("ＫＤＤＩ㈱") === nameKey("KDDI株式会社"));

  // 同期の記録と「誰に持たれているか」
  const state: HolderState = { version: 1, parser: 1, generatedAt: "2026-12-22T03:00:00Z", docs: {}, companies: {} };
  const doc = (docID: string, edinetCode: string, secCode: string, filerName: string, at: string) => ({ docID, edinetCode, secCode, filerName, docTypeCode: "120", ordinanceCode: "010", formCode: "030000", submitDateTime: at, csvFlag: "1", withdrawalStatus: "0" });
  addDoc(state, doc("S100Y8NY", "E02144", "72030", "トヨタ自動車株式会社", "2026-06-10 15:33"));
  addDoc(state, doc("S100YJQO", "E03606", "83060", "株式会社三菱ＵＦＪフィナンシャル・グループ", "2026-06-24 15:39"));
  addDoc(state, doc("S100OLD0", "E02144", "72030", "トヨタ自動車株式会社", "2025-06-10 15:33"));
  expect("同じ会社の古い報告書は足さない", !state.docs.S100OLD0 && Object.keys(state.docs).length === 2);
  expect("読む順は新しい順", toRead(state)[0] === "S100YJQO");
  storeDoc(state, "S100Y8NY", rows("S100Y8NY"));
  storeDoc(state, "S100YJQO", rows("S100YJQO"));
  buildHeldBy(state, new Map([["E02144", "トヨタ自動車株式会社"], ["E03606", "株式会社三菱ＵＦＪフィナンシャル・グループ"], ["E04425", "KDDI株式会社"]]));
  const t = state.companies.E02144;
  expect("トヨタの期末日と出典", t.asOf === "2026-03-31" && t.source?.docId === "S100Y8NY");
  expect("トヨタは MUFG（子会社経由）に政策保有されている", t.heldBy.some(h => h.edinetCode === "E03606" && h.via === "subsidiary" && h.shares === 156830000));
  expect("MUFG はトヨタに政策保有されている", state.companies.E03606.heldBy.some(h => h.edinetCode === "E02144" && h.via === "company"));
  expect("一覧は読めた2社", buildIndex(state).count === 2);

  // 窓口
  const now = Date.parse("2026-12-22T04:00:00Z");
  setHolderLoader({ index: async () => buildIndex(state), company: async e => state.companies[e] ?? null });
  const two = await runShareholderMap({ code: "7203,8306" }, now);
  const b = two.body as { count: number; linksAmongRequested: { holder: string; held: string }[]; notFound: string[] };
  expect("2社を1回で返す、照会した会社どうしの持ち合いも", two.status === 200 && b.count === 2 && b.linksAmongRequested.some(l => l.holder === "E03606" && l.held === "E02144") && b.linksAmongRequested.some(l => l.holder === "E02144" && l.held === "E03606"));
  // 30社を超える heldBy は先頭30件と件数
  const many = { ...state.companies.E02144, heldBy: Array.from({ length: 45 }, (_, i) => ({ ...state.companies.E02144.heldBy[0], edinetCode: `E9${String(i).padStart(4, "0")}` })) };
  setHolderLoader({ index: async () => buildIndex(state), company: async e => (e === "E02144" ? many : state.companies[e] ?? null) });
  const big = (await runShareholderMap({ code: "7203" }, now)).body as { companies: { heldBy: unknown[]; heldByCount: number }[] };
  expect("heldBy は先頭30件、heldByCount は全部の数", big.companies[0].heldBy.length === 30 && big.companies[0].heldByCount === 45);
  setHolderLoader({ index: async () => buildIndex(state), company: async e => state.companies[e] ?? null });
  const partial = (await runShareholderMap({ code: "7203,9999" }, now)).body as { count: number; notFound: string[] };
  expect("一部が見つからなければ notFound に入れて残りを返す", partial.count === 1 && partial.notFound[0] === "9999");
  expect("全部見つからなければ 404（課金なし）", (await runShareholderMap({ code: "9999" }, now)).status === 404);
  expect("11社以上は 400", (await runShareholderMap({ code: "1,2,3,4,5,6,7,8,9,10,11".split(",").map(() => "7203").join(",") + ",8306" }, now)).status === 400);
  expect("おかしな code・空は 400", (await runShareholderMap({ code: "abc" }, now)).status === 400 && (await runShareholderMap({}, now)).status === 400);
  const q = (await runShareholderMap({ q: "トヨタ" }, now)).body as { count: number };
  expect("社名で探す", q.count === 1);
  const s = await runShareholderMapSample("https://example/api/japan-shareholder-map", now);
  expect("見本: トヨタの上位3株主と件数", s.status === 200 && ((s.body as { example: { top3Shareholders: unknown[] } }).example.top3Shareholders.length === 3));
  setHolderLoader({ index: async () => ({ ...buildIndex(state), generatedAt: "2026-12-21T00:00:00Z" }), company: async () => null });
  expect("12時間より古ければ 503", (await runShareholderMap({ code: "7203" }, now)).status === 503);
  setHolderLoader({
    index: async () => {
      throw new Error("down");
    },
    company: async () => null,
  });
  expect("読めなければ 502", (await runShareholderMap({ code: "7203" }, now)).status === 502);
  setHolderLoader(null);
  expect("説明は500文字以内、価格は $0.01", japanShareholderMap.description.length <= 500 && japanShareholderMap.price() === "$0.01");

  if (failed) {
    console.log(`${failed} 件失敗`);
    process.exit(1);
  }
  console.log("すべて通過");
}
main();
