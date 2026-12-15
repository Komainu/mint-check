/**
 * Japan Tender Offer Watch のテスト: npx tsx scripts/tob-test.ts
 * 外には接続しない。見本は 2026-12-15 に EDINET API で取った実物の公開買付の書類の一部（公開情報、PDL1.0）。
 * scripts/fixtures/tob/documents.txt は書類一覧（documents.json）の該当行、S100*.txt は CSV の使う項目だけ。
 */
import { readFileSync, readdirSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { classifyOpinion, delistingOf, isTenderOfferDoc, parseDoc, parsePeriod, parsePremium, parsePrice, type DocFacts, type DocMeta, type XbrlRow } from "../lib/products/japan-tender-offer-watch/parse";
import { buildCases, statusOf, type TobCase } from "../lib/products/japan-tender-offer-watch/cases";
import { setTobLoader, type TobData } from "../lib/products/japan-tender-offer-watch/data";
import { japanTenderOfferWatch, runTobSample, runTobWatch } from "../lib/products/japan-tender-offer-watch/product";
import { buildTobData, tobRowsFromZip, PARSER, type TobState } from "./tob-sync";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};

const DIR = "scripts/fixtures/tob/";
const KEYS = "docID,submitDateTime,filerName,edinetCode,secCode,subjectEdinetCode,issuerEdinetCode,docTypeCode,formCode,ordinanceCode,docDescription,csvFlag,xbrlFlag,withdrawalStatus,parentDocID,periodStart,periodEnd".split(",");
const metas = new Map<string, DocMeta>();
for (const line of readFileSync(DIR + "documents.txt", "utf8").split("\n").filter(Boolean)) {
  const v = line.split("|");
  const o: Record<string, string | null> = {};
  KEYS.forEach((k, i) => (o[k] = v[i] === "None" ? null : v[i]));
  metas.set(o.docID!, o as unknown as DocMeta);
}
const load = (id: string): XbrlRow[] =>
  readFileSync(`${DIR}${id}.txt`, "utf8").split("\n").filter(l => l.startsWith("@@ ")).map(l => {
    const [el, ctx, ...v] = l.slice(3).split(" | ");
    return { element: el.trim(), context: ctx.trim(), value: v.join(" | ") };
  });
const ids = readdirSync(DIR).filter(f => f.startsWith("S100")).map(f => f.replace(".txt", ""));
const facts: Record<string, DocFacts> = {};
for (const id of ids) facts[id] = parseDoc(metas.get(id)!, load(id));

async function main() {
  // --- 書類一覧の見分け ---
  const tobRows = [...metas.values()].filter(isTenderOfferDoc);
  expect("一覧の114行はすべて公開買付の書類（040/050）", tobRows.length === metas.size);
  expect("取下げられた書類は数えない", !isTenderOfferDoc({ ...metas.get("S100ZNBL")!, withdrawalStatus: "1" }));
  expect("大量保有報告書（350）は対象外", !isTenderOfferDoc({ ...metas.get("S100ZNBL")!, docTypeCode: "350" }));

  // --- 読み方の部品 ---
  expect("期間（曜日・営業日つき）", JSON.stringify(parsePeriod("買付け等の期間２０２６年１２月１１日（金曜日）から２０２７年２月２日（火曜日）まで（33営業日）")) === '{"from":"2026-12-11","to":"2027-02-02","businessDays":33}');
  expect("価格「１株につき、金」", parsePrice("普通株式　１株につき、金1,733円") === 1733 && parsePrice("投資口１口につき金98,000円") === 98000);
  expect("プレミアムが書かれていなければ null", parsePremium("特別委員会で慎重に検討した") === null);
  expect("意見: 推奨しない は推奨にしない", classifyOpinion("意見の内容】賛同するものの、応募を推奨することは困難であり、株主の判断に委ねる")?.stance === "shareholders-decide");
  expect("意見: 反対", classifyOpinion("意見の内容】本公開買付けに反対の意見を表明")?.stance === "oppose" && classifyOpinion("意見の内容】反対の意見")?.supports === false);
  expect("上場廃止: 企図しない は false、書いていなければ null", delistingOf("上場廃止を企図するものではなく") === false && delistingOf("株式を取得する") === null);

  // --- 実物の届出書（他社による TOB） ---
  const s = facts.S100ZNBL.terms!;
  expect("スバル興業: 完全子会社化・7,824円", s.purpose === "wholly-owned-subsidiary" && s.pricePerShareYen === 7824 && !s.mbo);
  expect("スバル興業: 2026-12-11〜2027-02-02（33営業日）", s.period.from === "2026-12-11" && s.period.to === "2027-02-02" && s.period.businessDays === 33);
  expect("スバル興業: 下限 1,796,000 株・上限なし", s.minShares === 1796000 && s.maxShares === null);
  expect("スバル興業: プレミアム 12/9 終値 5,890円に 32.84%", s.premium?.baseDate === "2026-12-09" && s.premium.baseCloseYen === 5890 && s.premium.premiumPct === 32.84);
  expect("スバル興業: 所有 53.02% → 全部買えれば 100%", s.ownershipBeforePct === 53.02 && s.ownershipAfterIfFullPct === 100);
  expect("スバル興業: 買付代金・決済日・代理人", s.totalPurchaseYen === 47705658576 && s.settlementDate === "2027-02-09" && s.tenderAgent === "株式会社SBI証券");
  const k = facts.S100ZIYG.terms!;
  expect("KeyHolder: 連結子会社化・下限と上限あり", k.purpose === "consolidated-subsidiary" && k.minShares === 7148690 && k.maxShares === 8850152);
  expect("KeyHolder: 上場は維持（上場廃止 false）", k.delistingExpected === false);
  const i = facts.S100ZJJD.terms!;
  expect("I-ne: MBO・非公開化・上場廃止の見込み", i.mbo && i.purpose === "take-private" && i.delistingExpected === true);
  expect("I-ne: 下限なし（－）", i.minShares === null && i.plannedShares === 7857969);
  expect("大黒屋: 下限=上限・プレミアムの書き方が違えば null", facts.S100ZE5V.terms!.minShares === 485055672 && facts.S100ZE5V.terms!.maxShares === 485055672 && facts.S100ZE5V.terms!.premium === null);

  // --- 自社株の TOB ---
  const j = facts.S100ZK8T.terms!;
  expect("ジェイテクト: 自社株 1,733円・1,100万株・20営業日", j.purpose === "share-buyback" && j.pricePerShareYen === 1733 && j.maxShares === 11000000 && j.period.businessDays === 20);
  expect("自社株はプレミアム・意見なし", j.premium === null && j.opinion === null);

  // --- 報告書・意見表明 ---
  expect("報告書: 成立・応募と買付の株数・所有割合", facts.S100ZO1O.result?.outcome === "succeeded" && facts.S100ZO1O.result.purchasedShares === 6453336 && facts.S100ZO1O.result.ownershipAfterPct === 90.55);
  expect("自社株の報告書: completed と株数", facts.S100ZO18.result?.outcome === "completed" && facts.S100ZO18.result.tenderedShares === 2385800);
  expect("意見表明: 推奨 / 中立", facts.S100ZNIC.opinion?.stance === "recommend" && facts.S100ZJMA.opinion?.stance === "shareholders-decide");

  // --- 1件ごとにまとめる ---
  const companies = { E01891: { secCode: "6993", name: "大黒屋ホールディングス株式会社" } };
  const cases = buildCases(Object.values(facts), companies);
  const by = (id: string) => cases.find(c => c.id === id)!;
  expect("届出書のある6件にまとまる", cases.length === 6);
  expect("意見表明は対象会社のものを使う（証券コードも）", by("S100ZNBL").targetOpinion?.source === "target-filing" && by("S100ZNBL").target.code === "9632");
  expect("報告書を元の届出書につなぐ", by("S100ZB0W").result?.outcome === "succeeded" && by("S100ZB0W").filings.length === 3);
  expect("会社コードの対応表から証券コードを引く", by("S100ZE5V").target.code === "6993");
  expect("意見表明がなければ届出書の記載（offer-document）", by("S100ZE5V").targetOpinion?.source === "offer-document");
  expect("状況: 受付中・成立・自社株完了前", statusOf(by("S100ZNBL"), "2026-12-15") === "open" && statusOf(by("S100ZB0W"), "2026-12-15") === "succeeded" && statusOf(by("S100ZK8T"), "2026-12-24") === "ended-awaiting-result");

  // 価格引き上げ・期間延長（訂正届出書）と撤回
  const base = facts.S100ZNBL;
  const raised: DocFacts = { ...base, docID: "S100TEST1", docTypeCode: "250", kind: "amendment", parentDocID: "S100ZNBL", submittedAt: "2027-01-10 15:00", terms: { ...base.terms!, pricePerShareYen: 8500, period: { from: "2026-12-11", to: "2027-02-16", businessDays: 43 } } };
  const wd: DocFacts = { ...base, docID: "S100TEST2", docTypeCode: "260", kind: "withdrawal", parentDocID: "S100ZNBL", submittedAt: "2027-01-20 15:00", terms: undefined };
  const c2 = buildCases([base, raised], {})[0];
  expect("訂正で価格引き上げ・期間延長を示す", c2.offer.pricePerShareYen === 8500 && c2.offer.originalPriceYen === 7824 && c2.offer.priceRaised && c2.offer.periodExtended);
  expect("撤回届出書があれば withdrawn", statusOf(buildCases([base, wd], {})[0], "2027-01-21") === "withdrawn");

  // --- zip から公開買付の CSV だけを読む ---
  const csv = (rows: string[][]) => {
    const t = "﻿" + rows.map(r => r.map(x => `"${x}"`).join("\t")).join("\r\n");
    const b = new Uint8Array(t.length * 2);
    for (let n = 0; n < t.length; n++) { b[n * 2] = t.charCodeAt(n) & 255; b[n * 2 + 1] = t.charCodeAt(n) >> 8; }
    return b;
  };
  const row = (el: string, v: string) => [el, "label", "FilingDateInstant", "0", "連結", "期間", "ユニット", "円", v];
  const zip = zipSync({
    "XBRL_TO_CSV/jptoo-ton-001_X.csv": csv([["要素ID", "項目名", "コンテキストID", "相対年度", "連結・個別", "期間・時点", "ユニットID", "単位", "値"], row("jptoo-ton_cor:PriceOfPurchaseEtcTextBlock", "１株につき金500円")]),
    "XBRL_TO_CSV/jpaud-x.csv": csv([row("jpaud:Other", "x")]),
    "other.txt": strToU8("x"),
  });
  const zr = tobRowsFromZip(zip);
  expect("zip: jpto の CSV だけを読む", zr.length === 1 && parsePrice(zr[0].value) === 500);

  // --- 店の窓口 ---
  const state: TobState = { version: 1, parser: PARSER, generatedAt: "", docs: facts, companies };
  const now = Date.parse("2026-12-15T12:00:00Z");
  const data: TobData = buildTobData(state, new Date(now - 3600_000));
  setTobLoader(async () => data);
  const body = <T>(r: { body: unknown }) => r.body as T;
  type L = { count: number; tenderOffers: (TobCase & { status: string; daysLeftInPeriod: number | null })[]; filter: { status: string } };
  const open = await runTobWatch({}, now);
  const ol = body<L>(open);
  expect("入力なし = 受付中だけ、期限の近い順", open.status === 200 && ol.count === 4 && ol.tenderOffers.every(t => t.status === "open") && ol.tenderOffers[0].id === "S100ZK8T");
  expect("残り日数（暦日）", ol.tenderOffers[0].daysLeftInPeriod === 8);
  expect("出典と注意書きを入れる", JSON.stringify(open.body).includes("PDL1.0") && JSON.stringify(open.body).includes("not the original"));
  const byCode = body<L>(await runTobWatch({ code: "96320" }, now));
  expect("5桁の証券コードで探せる（status は all に）", byCode.count === 1 && byCode.tenderOffers[0].id === "S100ZNBL" && byCode.filter.status === "all");
  expect("名前（買付者）で探せる", body<L>(await runTobWatch({ q: "ＨＹＢＥ" }, now)).tenderOffers[0]?.id === "S100ZIYG");
  expect("自社株だけ", body<L>(await runTobWatch({ kind: "issuer", status: "all" }, now)).count === 1);
  expect("recent は直近の書類で絞る", body<L>(await runTobWatch({ status: "recent", days: "3" }, now)).tenderOffers.every(t => t.updatedAt >= "2026-12-12"));
  expect("見つからなければ 404（課金なし）", (await runTobWatch({ code: "9999" }, now)).status === 404);
  expect("不正な入力は 400", (await runTobWatch({ code: "abc!" }, now)).status === 400 && (await runTobWatch({ days: "0" }, now)).status === 400 && (await runTobWatch({ status: "x" }, now)).status === 400);
  expect("6時間より古いデータは 503", (await runTobWatch({}, now + 7 * 3600_000)).status === 503);
  const sample = await runTobSample("https://example.com/api/japan-tender-offer-watch", now);
  const sb = body<{ openEndingSoonest: unknown[]; counts: { openNow: number }; fullData: { price: string } }>(sample);
  expect("無料の見本: 3件・件数・価格", sample.status === 200 && sb.openEndingSoonest.length === 3 && sb.counts.openNow === 4 && sb.fullData.price === "$0.01");
  setTobLoader(async () => { throw new Error("down"); });
  expect("データが読めなければ 502", (await runTobWatch({}, now)).status === 502);
  setTobLoader(null);

  const p = japanTenderOfferWatch;
  expect("説明文は500字以内、タグ5個以下（ASCII）", p.description.length <= 500 && p.tags.length <= 5 && p.tags.every(t => /^[ -~]+$/.test(t)));
  expect("サービス名は32字以内（ASCII）", p.serviceName.length <= 32 && /^[ -~]+$/.test(p.serviceName));

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  process.exit(failed ? 1 : 0);
}
void main();
