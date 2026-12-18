/**
 * Japan Share Buyback Watch のテスト: npx tsx scripts/buyback-test.ts
 * 外には接続しない。見本は 2026-12-15 に EDINET API で取った実物の自己株券買付状況報告書の一部（公開情報、PDL1.0）。
 */
import { readFileSync } from "node:fs";
import { pairAfter, parseReport, splitPair, type XbrlRow } from "../lib/products/japan-share-buyback-watch/parse";
import { companyDetail, indexRow, programStatus, type CompanyRecord } from "../lib/products/japan-share-buyback-watch/data";
import { japanShareBuybackWatch, runBuybackSample, runBuybackWatch, setBuybackLoader } from "../lib/products/japan-share-buyback-watch/product";
import { addDoc, buildIndex, prune, storeReport, toRead, type BuybackState } from "./buyback-sync";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};
const load = (id: string): XbrlRow[] =>
  readFileSync(`scripts/fixtures/buyback/${id}.txt`, "utf8").split("\n").filter(l => l.startsWith("@@ ")).map(l => {
    const [el, ctx, ...v] = l.slice(3).split(" | ");
    return { element: el.trim(), context: ctx.trim(), value: v.join(" | ") };
  });
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  // JR東海: 数字が続けて書かれた表（"2,319,0009,999,923,200"）を株数と金額に分ける
  const jr = parseReport(load("S100ZNGU"));
  const p = jr.programs[0];
  expect("JR東海: 決議日・期間・上限", p.resolvedOn === "2026-10-28" && eq(p.period, { from: "2026-11-02", to: "2026-11-30" }) && eq(p.limit, { shares: 3600000, amountYen: 10000000000 }));
  expect("JR東海: 当月と累計 2,319,000株・9,999,923,200円", eq(p.month, { shares: 2319000, amountYen: 9999923200 }) && eq(p.cumulative, p.month));
  expect("JR東海: 発行済・自己株式・報告期間", jr.issuedShares === 995385200 && jr.treasuryShares === 47228793 && jr.disposedShares === 0 && eq(jr.reportingPeriod, { from: "2026-11-01", to: "2026-11-30" }));
  expect("続けて書かれた数字の分け方: 1株の値段が近い方", eq(splitPair("2,319,0009,999,923,200", 4312), [2319000, 9999923200]));

  // GMO: 決議が2つ
  const gmo = parseReport(load("S100ZGQ4"));
  expect("GMO: 決議2つを別々に読む", gmo.programs.length === 2 && gmo.programs[1].limit.shares === 16000000 && gmo.programs[1].month.shares === 2800100 && gmo.programs[1].cumulative.amountYen === 29999716700);

  // TBS: 「(注)3」の注記の数字を株数に混ぜない（届出の進捗率と照らす）
  const tbs = parseReport(load("S100ZN5H"));
  expect("TBS: 累計 4,732,800株・28,821,019,700円", eq(tbs.programs[0].cumulative, { shares: 4732800, amountYen: 28821019700 }) && tbs.programs[0].limit.shares === 6500000);

  // トヨタ: 金額が1兆円を超える
  const toyota = parseReport(load("S100ZNA2"));
  expect("トヨタ: 上限 6.1億株・1.3兆円、累計 3,299億円", eq(toyota.programs[0].limit, { shares: 610000000, amountYen: 1300000000000 }) && toyota.programs[0].cumulative.amountYen === 329999973850 && toyota.programs[0].month.shares === 0);
  expect("トヨタ: 決議の日が2つ並ぶときは最初の日（8/4）、後の決議は amendedOn（11/5）", toyota.programs[0].resolvedOn === "2026-08-04" && eq(toyota.programs[0].amendedOn, ["2026-11-05"]));
  expect("JR東海: 決議の日が1つなら amendedOn は付かない", p.amendedOn === undefined);

  // TOKAI: 期間の終わりの年の書き誤り（始めより前）を翌年と読む
  const tokai = parseReport(load("S100ZFY6"));
  expect("TOKAI: 期間の年の誤りを直し、その旨を残す", tokai.programs[0].period.to === "2027-02-26" && tokai.programs[0].periodYearFixed === true);

  // ニッチツ: 1日だけの取得（立会外）
  const nt = parseReport(load("S100ZLYA"));
  expect("ニッチツ: 1日だけの期間", eq(nt.programs[0].period, { from: "2026-11-16", to: "2026-11-16" }) && nt.programs[0].cumulative.shares === 15000);

  // 投資法人（REIT）: 投資口
  const reit = parseReport(load("S100ZN29"));
  expect("REIT: 投資口も読む・処分（消却）10,333口", reit.programs[0].cumulative.shares === 10333 && reit.issuedShares === 717167 && reit.treasuryShares === 0 && reit.disposedShares === 10333);

  // 当月の取得なし（アリアケ・ブシロード）、処分あり（TOKAI 1,600株）
  expect("当月の取得なしは 0", parseReport(load("S100ZD8M")).programs[0].month.shares === 0 && parseReport(load("S100ZLCP")).programs[0].month.amountYen === 0);
  expect("処分した自己株式", tokai.disposedShares === 1600 && parseReport(load("S100ZEM0")).programs[0].month.shares === 891500);
  expect("数字の後が % なら株数にしない", pairAfter("累計取得自己株式 64.4%", /累計取得自己株式/) === null);

  // 期間の括弧の中に別の括弧がある（日清製粉）、「取得日」で書いた立会外の取得（オカムラ）
  const ns = parseReport(load("S100ZLX3"));
  expect("日清製粉: 入れ子の括弧の後の上限 1,400万株・200億円", eq(ns.programs[0].limit, { shares: 14000000, amountYen: 20000000000 }) && ns.programs[0].period.to === "2027-06-23");
  const ok = parseReport(load("S100ZLTD"));
  expect("オカムラ: 「取得日」の1日だけの取得", eq(ok.programs[0].period, { from: "2026-11-09", to: "2026-11-09" }) && ok.programs[0].limit.shares === 4500000 && ok.programs[0].cumulative.shares === 4100000);
  // 注記の中の「…での決議状況」は決議として数えない（東京海上）
  const tm = parseReport(load("S100ZMZ2"));
  expect("東京海上: 決議は2つ（注記の言及を数えない）", tm.programs.length === 2 && tm.programs.every(x => x.period.to && x.limit.shares));
  // 報告期間の書き誤り（あいちFG: 取得期間を書いた）は、表の「…現在」の日を記録の月にする
  const ai = parseReport(load("S100ZL0S"));
  expect("あいちFG: 記録の日は表の 11/30 現在、取得なしは 0", ai.asOf === "2026-11-30" && ai.reportingPeriod.to === "2027-03-31" && eq(ai.programs[0].cumulative, { shares: 0, amountYen: 0 }));

  // 状態
  const prog = { period: { from: "2026-11-01", to: "2026-12-31" }, limit: { shares: 100, amountYen: 1000 }, cumulative: { shares: 10, amountYen: 100 } };
  expect("状態: 期間前・期間中・期間後・上限に達した", programStatus(prog, "2026-10-31") === "upcoming" && programStatus(prog, "2026-12-15") === "active" && programStatus(prog, "2027-01-01") === "ended" && programStatus({ ...prog, cumulative: { shares: 10, amountYen: 999 } }, "2026-12-15") === "completed");

  // 同期: 書類の記録と、訂正で置き換え・取下げ
  const state: BuybackState = { version: 1, parser: 1, generatedAt: "", docs: {}, companies: {} };
  const meta = { docID: "S100ZNGU", edinetCode: "E04149", secCode: "90220", filerName: "東海旅客鉄道株式会社", docTypeCode: "220", submitDateTime: "2026-12-15 09:00", csvFlag: "1", withdrawalStatus: "0" };
  expect("報告書は記録に足す・他の書類は足さない", addDoc(state, meta) && !addDoc(state, { ...meta, docID: "X", docTypeCode: "350" }) && !addDoc(state, meta));
  expect("読む書類に並ぶ", eq(toRead(state), ["S100ZNGU"]));
  storeReport(state, "S100ZNGU", load("S100ZNGU"));
  state.docs.S100ZNGU.status = "ok";
  addDoc(state, { ...meta, docID: "S100ZZZZ", docTypeCode: "230", submitDateTime: "2026-12-16 10:00" });
  storeReport(state, "S100ZZZZ", load("S100ZNGU"));
  const c = state.companies.E04149;
  expect("同じ報告期間の訂正は後の方を残す", Object.keys(c.reports).length === 1 && c.reports["2026-11-30"].docType === "amended_status_report" && c.secCode === "9022");
  addDoc(state, { ...meta, docID: "S100ZZZZ", docTypeCode: "230", withdrawalStatus: "1" });
  expect("取下げられた書類は外す", !state.docs.S100ZZZZ && Object.keys(c.reports).length === 0);
  storeReport(state, "S100ZNGU", load("S100ZNGU"));
  prune(state, Date.parse("2026-12-20T00:00:00Z"));
  expect("新しい記録は残す", !!state.companies.E04149 && !!state.docs.S100ZNGU);
  state.generatedAt = "2026-12-15T11:00:00.000Z";
  const index = buildIndex(state);
  expect("一覧の1行", index.companies.length === 1 && index.companies[0].s === "9022" && index.companies[0].p[0][4] === 2319000);

  // 窓口
  const rec = (id: string, e: string, s: string, name: string): CompanyRecord => {
    const r = parseReport(load(id));
    return { edinetCode: e, secCode: s, name, nameEn: null, reports: { [r.reportingPeriod.to!]: { docId: id, docType: "status_report", submittedAt: "2026-12-15 09:00", report: r } } };
  };
  const recs = [rec("S100ZNGU", "E04149", "9022", "東海旅客鉄道株式会社"), rec("S100ZGQ4", "E05041", "9449", "GMOインターネットグループ株式会社"), rec("S100ZNA2", "E02144", "7203", "トヨタ自動車株式会社")];
  recs[0].nameEn = "Central Japan Railway Company";
  const idx = { version: 1 as const, generatedAt: "2026-12-15T11:00:00.000Z", source: "EDINET", companies: recs.map(r => indexRow(r)!) };
  setBuybackLoader({ index: async () => idx, company: async e => recs.find(r => r.edinetCode === e) ?? null });
  const now = Date.parse("2026-12-15T12:00:00Z");
  const list = await runBuybackWatch({}, now);
  const lb = list.body as { count: number; programs: { name: string; status: string; acquiredInReportMonth: { amountYen: number } }[] };
  expect("一覧: 入力なしは期間中の決議だけ（トヨタ）", list.status === 200 && lb.count === 1 && lb.programs[0].name.startsWith("トヨタ"));
  const done = (await runBuybackWatch({ status: "completed" }, now)).body as typeof lb;
  expect("上限に達した決議を、報告月の取得額の大きい順（GMO→JR東海）", done.count === 3 && done.programs[0].name.startsWith("GMO") && done.programs[1].name.startsWith("東海"));
  expect("status=all で上限に達したもの（JR東海）も", ((await runBuybackWatch({ status: "all" }, now)).body as { count: number }).count === 4);
  expect("社名で探せる（日本語・英語）", ((await runBuybackWatch({ q: "トヨタ" }, now)).body as { count: number }).count === 1 && ((await runBuybackWatch({ q: "central japan", status: "all" }, now)).body as { count: number }).count === 1);
  const one = await runBuybackWatch({ code: "9022" }, now);
  const ob = one.body as ReturnType<typeof companyDetail>;
  expect("証券コードで1社: 進み具合・平均価格・自己株式の割合", one.status === 200 && ob.programs[0].status === "completed" && ob.programs[0].progressPct.amount === 100 && ob.programs[0].avgPriceYen === 4312 && ob.treasury.treasuryPct === 4.74);
  expect("EDINET コードでも引ける・5桁の証券コードも", (await runBuybackWatch({ code: "E02144" }, now)).status === 200 && (await runBuybackWatch({ code: "72030" }, now)).status === 200);
  expect("見つからなければ 404", (await runBuybackWatch({ code: "1234" }, now)).status === 404);
  expect("おかしな入力は 400", (await runBuybackWatch({ code: "abc" }, now)).status === 400 && (await runBuybackWatch({ status: "x" }, now)).status === 400 && (await runBuybackWatch({ sort: "x" }, now)).status === 400);
  const sample = await runBuybackSample("https://example.com/api/japan-share-buyback-watch", now);
  const sb = sample.body as { latestReportMonth: string; companies: number; activePrograms: number; topBuyersLatestMonth: { code: string }[]; fullData: { url: string } };
  expect("無料の見本: 件数と取得額の大きい3社（短い形）", sample.status === 200 && sb.companies === 3 && sb.activePrograms === 1 && sb.latestReportMonth === "2026-11" && sb.topBuyersLatestMonth.length === 2 && sb.topBuyersLatestMonth[0].code === "9022" && sb.fullData.url.endsWith("/api/japan-share-buyback-watch"));
  expect("データが12時間より古ければ 503", (await runBuybackWatch({}, Date.parse("2026-12-16T00:00:00Z"))).status === 503);
  setBuybackLoader({
    index: async () => {
      throw new Error("down");
    },
    company: async () => null,
  });
  expect("データが読めなければ 502", (await runBuybackWatch({}, now)).status === 502);
  setBuybackLoader(null);
  expect("説明文は500字以内、タグ5個", japanShareBuybackWatch.description.length <= 500 && japanShareBuybackWatch.tags.length === 5);

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  if (failed) process.exit(1);
}
main();
