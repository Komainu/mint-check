/**
 * Japan Company Financials のテスト: npx tsx scripts/fin-test.ts
 * 外には接続しない。見本は 2026-12-20 に EDINET API で取った実物の有価証券報告書・半期報告書の一部（公開情報、PDL1.0）。
 */
import { readFileSync } from "node:fs";
import { growthOf, parseFinancials, yearsBefore, type CompanyFinancials, type XbrlRow } from "../lib/products/japan-company-financials/parse";
import { japanCompanyFinancials, runFinancials, runFinancialsSample, setFinLoader } from "../lib/products/japan-company-financials/product";
import { addDoc, buildIndex, kindOf, storeDoc, toRead, type FinState } from "./fin-sync";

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

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  if (failed) process.exit(1);
}
main();
