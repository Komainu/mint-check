/**
 * Japan Company Financials のテスト: npx tsx scripts/fin-test.ts
 * 外には接続しない。見本は 2026-12-20 に EDINET API で取った実物の有価証券報告書・半期報告書の一部（公開情報、PDL1.0）。
 */
import { readFileSync } from "node:fs";
import { growthOf, parseFinancials, usgaapOperatingIncome, yearsBefore, type CompanyFinancials, type XbrlRow } from "../lib/products/japan-company-financials/parse";
import { japanCompanyFinancials, runFinancials, runFinancialsSample, setFinLoader } from "../lib/products/japan-company-financials/product";
import { addDoc, applyFixes, buildIndex, kindOf, storeDoc, toRead, type FinState } from "./fin-sync";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};
const load = (id: string): XbrlRow[] =>
  readFileSync(`scripts/fixtures/fin/${id}.txt`, "utf8").split("\n").filter(l => l.startsWith("@@ ")).map(l => {
    const [el, ctx, ...v] = l.slice(3).split(" | ");
    return { element: el.trim(), context: ctx.trim(), value: v.join(" | ") };
  });

async function main() {
  // 有価証券報告書（日本基準・連結）: 5期分
  const a = parseFinancials(load("S100ZOPE"));
  expect("5期分、古い順、期末日つき", a.annual.length === 5 && a.annual[0].periodEnd === "2022-09-30" && a.annual[4].periodEnd === "2026-09-30");
  const y = a.annual[4].values;
  expect("売上・経常利益・純利益（連結）", a.annual[4].basis === "consolidated" && y.revenue === 215328000000 && y.ordinaryIncome === 18560000000 && y.netIncome === 12532000000);
  expect("自己資本比率・ROE は % に", y.equityRatio === 47 && y.roe === 8.8);
  expect("EPS・BPS・配当（単体にしかない配当は単体から）・従業員", y.eps === 452.02 && y.bps === 5400.61 && y.dividendPerShare === 136 && y.employees === 5015);
  expect("キャッシュフローと現金", y.operatingCashFlow === 30529000000 && y.investingCashFlow === -8477000000 && y.cash === 67492000000);
  expect("前期比", JSON.stringify(growthOf(a.annual)) === JSON.stringify({ revenuePct: 0.2, netIncomePct: 3.5 }));
  // 赤字の年（ROE が「－」）
  const b = parseFinancials(load("S100ZOCC"));
  expect("赤字の年は純利益がマイナス、ROE は空", b.annual[1].values.netIncome === -352280000 && b.annual[1].values.roe === null);
  // 半期報告書（IFRS）
  const h = parseFinancials(load("S100ZOBD"));
  expect("IFRS の半期: 売上収益・税引前利益・親会社の所有者に帰属する利益", h.accountingStandard === "IFRS" && h.interim?.current.revenue === 1534941000000 && h.interim.current.profitBeforeTax === 150761000000 && h.interim.current.netIncome === 96181000000);
  expect("前年同期と、前期の通期", h.interim?.priorYearSame.revenue === 1304898000000 && h.annual.length === 1 && h.annual[0].periodEnd === "2026-03-31" && h.annual[0].values.netIncome === -388975000000);
  // 連結の売上が「－」で、単体の売上が会社独自の要素にある年（ストライク）
  const st2 = parseFinancials(load("S100ZO9B"));
  expect("連結が空の年は単体（会社独自の要素）の売上", st2.annual[0].values.revenue === 10727244000 && st2.annual[4].values.revenue === 27077100000);
  // 銀行の半期: 売上の代わりに経常収益
  const bank = parseFinancials(load("S100ZJOD"));
  expect("銀行は経常収益を売上として読む", (bank.interim?.current.revenue ?? 0) > 0 && (bank.interim?.current.ordinaryIncome ?? 0) > 0 && bank.interim!.current.revenue !== bank.interim!.current.ordinaryIncome);
  // 2026-12-22 の直し（PARSER 3）: 原本（EDINET）と照らし合わせた値
  const toyota = parseFinancials(load("S100Y8NY"));
  const t = toyota.annual[4];
  expect("トヨタ: 5期とも連結・IFRS", toyota.annual.length === 5 && toyota.annual.every(y => y.basis === "consolidated" && y.standard === "IFRS"));
  expect("トヨタ: 営業収益（会社独自の要素）50兆6,849億円", t.values.revenue === 50684952000000 && toyota.annual[0].values.revenue === 31379507000000);
  expect("トヨタ: 親会社所有者帰属持分比率 37.8%（1株当たりの持分を比率にしない）", t.values.equityRatio === 37.8 && toyota.annual.every(y => (y.values.equityRatio ?? 0) < 100));
  expect("トヨタ: 1株当たり親会社所有者帰属持分 3,062.82円", t.values.bps === 3062.82);
  expect("トヨタ: 純利益・総資産・持分は連結", t.values.netIncome === 3848098000000 && t.values.totalAssets === 105522331000000 && t.values.equity === 39918854000000);
  expect("トヨタ: 経常利益は IFRS に無いので空（単体の値を入れない）", toyota.annual.every(y => y.values.ordinaryIncome === null));
  expect("トヨタ: 従業員は5期とも連結（372,817→390,927）", toyota.annual[0].values.employees === 372817 && toyota.annual[3].values.employees === 383853 && t.values.employees === 390927);
  expect("トヨタ: 1株配当は提出会社の値", t.values.dividendPerShare === 95);
  expect("トヨタ: 売上の前期比も連結で 5.5%", growthOf(toyota.annual).revenuePct === 5.5);
  const kddi = parseFinancials(load("S100YKG2")).annual[4];
  expect("KDDI: 比率 26.6%・1株当たりの持分 1,333.5円・売上収益", kddi.values.equityRatio === 26.6 && kddi.values.bps === 1333.5 && kddi.values.revenue === 6071915000000);
  const casy = parseFinancials(load("S100XMVS"));
  expect("CaSy: 初めて連結した年だけ連結、前の年は単体だけ（混ぜない）", casy.annual[4].basis === "consolidated" && casy.annual[4].values.revenue === 1922120000 && casy.annual[3].basis === "non_consolidated" && casy.annual[3].values.revenue === 1761029000 && casy.annual[3].values.employees === 34);
  expect("CaSy: 連結と単体をまたぐ前期比は出さない", growthOf(casy.annual).revenuePct === null);
  const mg = parseFinancials(load("S100ZJMQ"));
  expect("マテリアルグループ: IFRS に移った年は IFRS だけ、前は日本基準だけ", mg.annual[4].standard === "IFRS" && mg.annual[4].values.equityRatio === 30.6 && mg.annual[4].values.bps === 247.54 && mg.annual[4].values.ordinaryIncome === null && mg.annual[2].standard === "Japan GAAP" && mg.annual[2].values.equityRatio === 62.1);
  expect("比率はどの会社も100%以下", [toyota, casy, mg, parseFinancials(load("S100YKG2"))].every(f => f.annual.every(y => (y.values.equityRatio ?? 0) <= 100)));
  expect("期末日の年をさかのぼる（うるう年の2月）", yearsBefore("2024-02-29", 1) === "2023-02-28" && yearsBefore("2026-09-30", 4) === "2022-09-30");

  // 書類の振り分けと記録
  const base = { ordinanceCode: "010", csvFlag: "1", withdrawalStatus: "0", secCode: "96990" };
  expect("有報・訂正・半期・訂正だけ。投資信託や非上場は外す", kindOf({ ...base, docTypeCode: "120", formCode: "030000" }) === "annual" && kindOf({ ...base, docTypeCode: "170", formCode: "043A01" }) === "interim" && kindOf({ ...base, docTypeCode: "120", formCode: "07A000", ordinanceCode: "030" }) === null && kindOf({ ...base, docTypeCode: "120", formCode: "030000", secCode: null }) === null);
  const st: FinState = { version: 1, parser: 1, generatedAt: "", docs: {}, companies: {} };
  const meta = (id: string, t: string, f: string, at: string) => ({ docID: id, edinetCode: "E04848", secCode: "96990", filerName: "ニシオホールディングス株式会社", docTypeCode: t, ordinanceCode: "010", formCode: f, submitDateTime: at, csvFlag: "1", withdrawalStatus: "0" });
  addDoc(st, meta("OLD", "120", "030000", "2025-12-18 10:00"));
  addDoc(st, meta("S100ZOPE", "120", "030000", "2026-12-18 10:00"));
  expect("同じ会社の古い有報は読まない", !st.docs.OLD && !!st.docs.S100ZOPE && addDoc(st, meta("OLDER", "120", "030000", "2024-12-18 10:00")) === false);
  addDoc(st, meta("HALF", "160", "043A00", "2026-05-15 10:00"));
  expect("新しい順に読む", toRead(st).join() === "S100ZOPE,HALF");
  storeDoc(st, "S100ZOPE", load("S100ZOPE"));
  const c = st.companies.E04848;
  expect("会社の記録に5期分と出どころ", c.annual.length === 5 && c.annualSource?.docId === "S100ZOPE" && c.secCode === "9699");
  // 半期報告書しかない会社: 前の読み方で入った通期を、半期報告書の通期で入れ替える
  const hs: FinState = { version: 1, parser: 3, generatedAt: "", docs: {}, companies: {} };
  addDoc(hs, { ...meta("S100ZOBD", "160", "043A00", "2026-11-13 10:00"), edinetCode: "E99999", secCode: "99990", filerName: "半期だけ株式会社" });
  hs.companies.E99999.annual = [{ periodEnd: "2026-03-31", basis: "non_consolidated", standard: "Japan GAAP", values: { equityRatio: 306282 } } as never];
  hs.docs.S100ZOBD.status = "ok";
  const refixed = applyFixes(hs, false);
  const back = (hs.docs.S100ZOBD.status as string) === "pending";
  expect("直しは有報のない会社の半期報告書だけを読み直しに戻す（一度だけ）", refixed === 1 && back && applyFixes(hs, false) === 0 && !!hs.fixes?.includes("interim-only-annual"));
  // 営業利益の補い（2026-12-24）: 読めた書類をすべて読み直しに戻す（一度だけ、すでに当てた直しは当てない）
  const os: FinState = { version: 1, parser: 3, generatedAt: "", docs: {}, companies: {}, fixes: ["interim-only-annual"] };
  addDoc(os, meta("S100ZOPE", "120", "030000", "2026-12-18 10:00"));
  addDoc(os, { ...meta("FAILED", "120", "030000", "2026-12-18 10:00"), edinetCode: "E88888", secCode: "88880" });
  os.docs.S100ZOPE.status = "ok";
  os.docs.FAILED.status = "failed";
  expect(
    "営業利益の直しは読めた書類をすべて読み直しに戻す（一度だけ）",
    applyFixes(os, false) === 1 && (os.docs.S100ZOPE.status as string) === "pending" && os.docs.FAILED.status === "failed" && applyFixes(os, false) === 0 && !!os.fixes?.includes("operating-income-statement"),
  );
  // 損益計算書の営業利益で補う（日本基準・IFRS・単体・米国基準）
  const R = (element: string, context: string, value: string) => ({ element, context, value });
  const dei = [R("jpdei_cor:CurrentFiscalYearEndDateDEI", "FilingDateInstant", "2026-03-31"), R("jpdei_cor:TypeOfCurrentPeriodDEI", "FilingDateInstant", "FY")];
  const jg = parseFinancials([
    ...dei,
    R("jpcrp_cor:NetSalesSummaryOfBusinessResults", "CurrentYearDuration", "1000"),
    R("jpcrp_cor:NetSalesSummaryOfBusinessResults", "Prior1YearDuration", "900"),
    R("jpcrp_cor:NetSalesSummaryOfBusinessResults", "Prior2YearDuration", "800"),
    R("jppfs_cor:OperatingIncome", "CurrentYearDuration", "120"),
    R("jppfs_cor:OperatingIncome", "Prior1YearDuration", "-30"),
    R("jppfs_cor:OperatingIncome", "CurrentYearDuration_NonConsolidatedMember", "70"),
  ]);
  expect(
    "日本基準: 主要な経営指標にない営業利益を損益計算書で補う（当期・前期、連結の値）",
    jg.annual.map(y => y.values.operatingIncome).join() === ",-30,120",
  );
  const jgNon = parseFinancials([...dei, R("jpcrp_cor:NetSalesSummaryOfBusinessResults", "CurrentYearDuration_NonConsolidatedMember", "500"), R("jppfs_cor:OperatingIncome", "CurrentYearDuration_NonConsolidatedMember", "40")]);
  expect("単体だけの会社は単体の営業利益", jgNon.annual[0].basis === "non_consolidated" && jgNon.annual[0].values.operatingIncome === 40);
  const ifrs = parseFinancials([...dei, R("jpcrp_cor:RevenueIFRSSummaryOfBusinessResults", "CurrentYearDuration", "2000"), R("jpigp_cor:OperatingProfitLossIFRS", "CurrentYearDuration", "300"), R("jppfs_cor:OperatingIncome", "CurrentYearDuration", "999")]);
  expect("IFRS は IFRS の営業利益（日本基準の要素は使わない）", ifrs.annual[0].standard === "IFRS" && ifrs.annual[0].values.operatingIncome === 300);
  const kept = parseFinancials([...dei, R("jpcrp_cor:NetSalesSummaryOfBusinessResults", "CurrentYearDuration", "1000"), R("jpcrp_cor:OperatingIncomeLossSummaryOfBusinessResults", "CurrentYearDuration", "111"), R("jppfs_cor:OperatingIncome", "CurrentYearDuration", "222")]);
  expect("主要な経営指標に営業利益があればそちらを使う", kept.annual[0].values.operatingIncome === 111);
  const half = parseFinancials([
    R("jpdei_cor:CurrentFiscalYearEndDateDEI", "FilingDateInstant", "2027-03-31"),
    R("jpdei_cor:TypeOfCurrentPeriodDEI", "FilingDateInstant", "HY"),
    R("jpdei_cor:CurrentPeriodEndDateDEI", "FilingDateInstant", "2026-09-30"),
    R("jpcrp_cor:NetSalesSummaryOfBusinessResults", "InterimDuration", "600"),
    R("jpcrp_cor:NetSalesSummaryOfBusinessResults", "Prior1InterimDuration", "500"),
    R("jppfs_cor:OperatingIncome", "InterimDuration", "60"),
    R("jppfs_cor:OperatingIncome", "Prior1InterimDuration", "50"),
  ]);
  expect("半期報告書も当中間・前中間の営業利益を補う", half.interim?.current.operatingIncome === 60 && half.interim?.priorYearSame.operatingIncome === 50);
  expect("読み方を変えて全部読み直すときは直しの印だけ付ける", applyFixes({ version: 1, parser: 3, generatedAt: "", docs: {}, companies: {} }, true) === 0);
  storeDoc(hs, "S100ZOBD", load("S100ZOBD"));
  const hc = hs.companies.E99999;
  expect("半期報告書の通期で入れ替わる（古い比率が残らない）", hc.annual.length === 1 && hc.annual[0].values.netIncome === -388975000000 && hc.annual[0].values.equityRatio !== 306282 && !!hc.interim);
  storeDoc(st, "HALF", load("S100ZOBD"));
  expect("有報のある会社は半期報告書で5期分を上書きしない", st.companies.E04848.annual.length === 5 && st.companies.E04848.annualSource?.docId === "S100ZOPE");
  st.generatedAt = "2026-12-20T00:00:00Z";
  const idx = buildIndex(st);
  expect("一覧は [EDINET, 証券コード, 社名, 英語名]", idx.count === 1 && idx.companies[0][0] === "E04848" && idx.companies[0][1] === "9699");

  // 窓口
  const now = Date.parse("2026-12-20T03:00:00Z");
  setFinLoader({ index: async () => idx as never, company: async e => (e === "E04848" ? (c as CompanyFinancials) : null) });
  const one = await runFinancials({ code: "9699" }, now);
  expect("証券コードで5期分", one.status === 200 && (one.body as { annual: unknown[] }).annual.length === 5);
  expect("EDINET コードでも", (await runFinancials({ code: "E04848" }, now)).status === 200);
  const q = await runFinancials({ q: "ニシオ" }, now);
  expect("社名で探すとコードの一覧", q.status === 200 && (q.body as { companies: { code: string }[] }).companies[0].code === "9699");
  expect("見つからなければ 404", (await runFinancials({ code: "1234" }, now)).status === 404 && (await runFinancials({ q: "存在しない会社" }, now)).status === 404);
  expect("入力なし・おかしな入力は 400", (await runFinancials({}, now)).status === 400 && (await runFinancials({ code: "abc" }, now)).status === 400 && (await runFinancials({ q: "a" }, now)).status === 400);
  expect("12時間より古ければ 503", (await runFinancials({ code: "9699" }, Date.parse("2026-12-21T00:00:00Z"))).status === 503);
  const s = await runFinancialsSample("https://example/api/japan-company-financials", now);
  expect("無料の見本は社数と1社の直近期だけ", s.status === 200 && (s.body as { coverage: number }).coverage === 1 && !JSON.stringify(s.body).includes("operatingCashFlow\":"));
  setFinLoader({ index: async () => { throw new Error("down"); }, company: async () => null });
  expect("読めなければ 502", (await runFinancials({ code: "9699" }, now)).status === 502);
  setFinLoader(null);
  expect("説明文は500字以内、タグ5個", japanCompanyFinancials.description.length <= 500 && japanCompanyFinancials.tags.length === 5);

  // 米国基準の営業利益（本表の文章から、2026-12-25 の原本照合の4社）
  const us = JSON.parse(readFileSync("scripts/fixtures/fin/usgaap-pl.json", "utf8")).docs as Record<string, { text: string }>;
  const usRows = (code: string): XbrlRow[] => [{ element: "jpcrp_cor:ConsolidatedStatementOfIncomeUSGAAPTextBlock", context: "CurrentYearDuration", value: us[code].text }];
  expect("米国基準: 富士フイルムの営業利益（当期・前期）", usgaapOperatingIncome(usRows("4901"), "CurrentYear") === 350210e6 && usgaapOperatingIncome(usRows("4901"), "Prior1Year") === 330155e6);
  expect("米国基準: 小松の営業利益（百分比の列が間に入る）", usgaapOperatingIncome(usRows("6301"), "CurrentYear") === 567323e6 && usgaapOperatingIncome(usRows("6301"), "Prior1Year") === 657125e6);
  expect("米国基準: キヤノンの営業利益（百分比の列が間に入る）", usgaapOperatingIncome(usRows("7751"), "CurrentYear") === 455390e6 && usgaapOperatingIncome(usRows("7751"), "Prior1Year") === 279754e6);
  expect("米国基準: 営業利益の行がないオムロンは空のまま", usgaapOperatingIncome(usRows("6645"), "CurrentYear") === null);
  expect("米国基準: 中間・2期前は読まない", usgaapOperatingIncome(usRows("4901"), "Interim") === null && usgaapOperatingIncome(usRows("4901"), "Prior2Year") === null);
  expect("米国基準: 単位が読めなければ空", usgaapOperatingIncome([{ element: "jpcrp_cor:ConsolidatedStatementOfIncomeUSGAAPTextBlock", context: "CurrentYearDuration", value: "【連結損益計算書】 営業利益 100 200" }], "CurrentYear") === null);
  expect("米国基準: 数字が2つでなければ空", usgaapOperatingIncome([{ element: "jpcrp_cor:ConsolidatedStatementOfIncomeUSGAAPTextBlock", context: "CurrentYearDuration", value: "（単位：百万円）営業利益 1,000 2,000 3,000 税引前" }], "CurrentYear") === null);
  const usSt: FinState = { version: 1, parser: 3, generatedAt: "", docs: {
    A: { edinetCode: "E1", kind: "annual", docType: "120", submittedAt: "2026-06-01 10:00", status: "ok", attempts: 0 },
    B: { edinetCode: "E2", kind: "annual", docType: "120", submittedAt: "2026-06-01 10:00", status: "ok", attempts: 0 },
    C: { edinetCode: "E1", kind: "interim", docType: "160", submittedAt: "2026-11-01 10:00", status: "ok", attempts: 0 },
  }, companies: { E1: { accountingStandard: "US GAAP" } as never, E2: { accountingStandard: "IFRS" } as never }, fixes: ["interim-only-annual", "operating-income-statement"] } as never;
  expect("直し operating-income-usgaap は米国基準の有報だけ読み直す", applyFixes(usSt, false) === 1 && (usSt.docs.A.status as string) === "pending" && usSt.docs.B.status === "ok" && usSt.docs.C.status === "ok" && applyFixes(usSt, false) === 0);

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  if (failed) process.exit(1);
}
main();
