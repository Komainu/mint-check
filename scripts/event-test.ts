/**
 * Japan Corporate Event Watch のテスト: npx tsx scripts/event-test.ts
 * 外には接続しない。見本は 2026-12-16 に EDINET API で取った実物の臨時報告書（公開情報、PDL1.0）。
 */
import { readFileSync } from "node:fs";
import { parseEvents, parseMeeting, typeOf, type EventFiling, type XbrlRow } from "../lib/products/japan-corporate-event-watch/parse";
import { japanCorporateEventWatch, runEventSample, runEventWatch, setEventLoader } from "../lib/products/japan-corporate-event-watch/product";
import { isCorporateEsr } from "./event-sync";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};
const load = (id: string): XbrlRow[] =>
  readFileSync(`scripts/fixtures/esr/${id}.txt`, "utf8").split("\n").filter(l => l.startsWith("@@ ")).map(l => {
    const [el, ctx, ...v] = l.slice(3).split(" | ");
    return { element: el.trim(), context: ctx.trim(), value: v.join(" | ") };
  });

async function main() {
  // 著しい影響を与える事象: 減損（連結）
  const imp = parseEvents(load("S100ZNQK"));
  expect("のれんの減損: 種類・日付・影響の段落", imp.length === 1 && imp[0].type === "significant_event_group" && imp[0].date === "2026-12-14" && /減損損失590百万円/.test(imp[0].impact ?? ""));
  // 固定資産の譲渡益（資生堂）
  const gain = parseEvents(load("S100ZNRI"));
  expect("固定資産売却益 126億円", gain[0].type === "significant_event" && /126億円/.test(gain[0].impact ?? ""));
  // 代表取締役の異動: 生年月日を日付にしない
  const ceo = parseEvents(load("S100ZNWD"));
  expect("代表取締役の異動の日付は生年月日ではない", ceo[0].type === "representative_director_change" && ceo[0].date! >= "2026-01-01");
  // 主要株主の異動と親会社の異動が1通に2つ
  const ms = parseEvents(load("S100ZNUN"));
  expect("1通に2つの出来事（親会社・主要株主）", ms.map(e => e.type).join() === "parent_or_subsidiary_change,major_shareholder_change" && ms[1].date === "2026-12-21");
  // 株主総会: 株主提案の否決と賛成割合
  const agm = parseEvents(load("S100ZO46"))[0];
  expect("株主総会: 株主提案3件が否決、割合つき", agm.type === "shareholder_meeting_result" && agm.shareholderProposal === true && agm.proposals!.filter(p => p.byShareholder && p.result === "rejected").length === 3);
  expect("株主提案の賛成割合 40.39%", agm.proposals![1].firstPct === 40.39 && agm.proposals![1].title === "取締役渡辺秀一の解任の件");
  expect("会社提案は株主提案と数えない", agm.proposals![0].byShareholder === false && agm.proposals![0].result === "approved" && agm.proposals![0].firstPct === 99.34);
  // 役員選任で候補者ごとの割合が続けて並ぶ様式
  const many = parseEvents(load("S100ZNI3"))[0];
  expect("候補者ごとの割合を切り分け、最も低い値を出す", many.proposals![2].firstPct === 99.11 && many.proposals![2].minPct === 99.11 && many.proposals![2].title === "取締役9名選任の件");
  const hks = parseEvents(load("S100ZL06"))[0].proposals!;
  expect("「可決可決…92.391.8…」の様式は1桁小数で切る", hks[1].firstPct === 92.3 && hks[1].minPct === 91.8 && hks[0].firstPct === 90);
  expect("議案の表がない文でも議案名は返す", parseMeeting("(2)決議事項の内容 第1号議案 剰余金処分の件 ").proposals[0].title === "剰余金処分の件");
  // 種類
  expect("株式売渡請求・監査人の異動・事業譲渡を見分ける", parseEvents(load("S100ZO12"))[0].type === "squeeze_out_request" && parseEvents(load("S100ZNOP"))[0].type === "auditor_change" && parseEvents(load("S100ZO1K"))[0].type === "business_transfer");
  expect("知らない要素名も落とさず snake_case の種類にする", typeOf("DecisionOnMergerTextBlock").type === "decision_on_merger");
  // 対象の書類
  expect("国内会社の臨時報告書と訂正だけ（投資信託・外国会社は外す）", isCorporateEsr({ docTypeCode: "180", formCode: "053000", csvFlag: "1", withdrawalStatus: "0" }) && isCorporateEsr({ docTypeCode: "190", formCode: "053001", csvFlag: "1", withdrawalStatus: "0" }) && !isCorporateEsr({ docTypeCode: "180", formCode: "995000", csvFlag: "1", withdrawalStatus: "0" }) && !isCorporateEsr({ docTypeCode: "180", formCode: "102000", csvFlag: "0", withdrawalStatus: "0" }));

  // 窓口
  const f = (docId: string, filedAt: string, secCode: string, name: string, id: string): EventFiling => ({
    docId,
    filedAt,
    company: { name, nameEn: null, edinetCode: "E0000" + secCode.slice(0, 1), secCode },
    amended: false,
    events: parseEvents(load(id)),
  });
  const now = Date.parse("2026-12-16T03:00:00Z");
  setEventLoader(async () => ({
    version: 1,
    generatedAt: "2026-12-16T02:41:00Z",
    source: "EDINET",
    filings: {
      a: f("S100ZO46", "2026-12-15 15:30", "1111", "テスト株式会社", "S100ZO46"),
      b: f("S100ZNQK", "2026-12-14 15:00", "2222", "べつの会社", "S100ZNQK"),
      c: f("S100ZNRT", "2026-11-20 15:00", "3333", "古い会社", "S100ZNRT"),
    },
  }));
  const all = await runEventWatch({}, now);
  const body = all.body as { count: number; days: number; events: { docId: string }[]; counts: Record<string, number> };
  expect("既定は直近3日、新しい順", all.status === 200 && body.days === 3 && body.count === 2 && body.events[0].docId === "S100ZO46");
  expect("種類ごとの件数", body.counts.shareholder_meeting_result === 1 && body.counts.significant_event_group === 1);
  const byCode = await runEventWatch({ code: "3333" }, now);
  expect("証券コードなら31日さかのぼる", byCode.status === 200 && (byCode.body as { count: number }).count === 1);
  expect("種類で絞る", ((await runEventWatch({ type: "shareholder_meeting_result", days: "31" }, now)).body as { count: number }).count === 1);
  expect("社名で探す", ((await runEventWatch({ q: "べつ" }, now)).body as { count: number }).count === 1);
  expect("見つからなければ 404", (await runEventWatch({ code: "9999" }, now)).status === 404);
  expect("おかしな入力は 400", (await runEventWatch({ code: "abc" }, now)).status === 400 && (await runEventWatch({ days: "x" }, now)).status === 400);
  expect("12時間より古ければ 503", (await runEventWatch({}, Date.parse("2026-12-17T00:00:00Z"))).status === 503);
  const sample = await runEventSample("https://example/api/japan-corporate-event-watch", now);
  expect("無料の見本は件数と新しい3件だけ（要約なし）", sample.status === 200 && !JSON.stringify((sample.body as { latest: unknown }).latest).includes("summary"));
  setEventLoader(async () => {
    throw new Error("down");
  });
  expect("読めなければ 502", (await runEventWatch({}, now)).status === 502);
  setEventLoader(null);
  expect("説明文は500字以内、タグ5個", japanCorporateEventWatch.description.length <= 500 && japanCorporateEventWatch.tags.length === 5);

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  if (failed) process.exit(1);
}
main();
