/**
 * Japan Tender Offer Watch のテスト: npx tsx scripts/tob-test.ts
 * 外には接続しない。見本は 2026-12-15 に EDINET API で取った実物の公開買付けの書類の一部（公開情報、PDL1.0）。
 */
import { readFileSync } from "node:fs";
import { classifyOpinion, opinionOf, parseResult, parseTerms, statusOf, type TenderOffer, type XbrlRow } from "../lib/products/japan-tender-offer-watch/parse";
import { japanTenderOfferWatch, runTenderSample, runTenderWatch, setTobLoader } from "../lib/products/japan-tender-offer-watch/product";
import { csvLine, pairKey, unread } from "./tob-sync";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};
const load = (id: string): XbrlRow[] =>
  readFileSync(`scripts/fixtures/tob/${id}.txt`, "utf8").split("\n").filter(l => l.startsWith("@@ ")).map(l => {
    const [el, ctx, ...v] = l.slice(3).split(" | ");
    return { element: el.trim(), context: ctx.trim(), value: v.join(" | ") };
  });

async function main() {
  // 届出書（前田道路→スバル興業）
  const a = parseTerms(load("S100ZNBL"));
  expect("公開買付者・対象者・目的", a.offeror === "前田道路株式会社" && a.target === "スバル興業株式会社" && a.purpose === "完全子会社化" && !a.mbo);
  expect("期間 12/11〜2/2（33営業日）", a.period.from === "2026-12-11" && a.period.to === "2027-02-02" && a.period.businessDays === 33);
  expect("価格 7,824 円、下限 1,796,000 株、上限なし", a.priceYen === 7824 && a.shares.minimum === 1796000 && a.shares.maximum === null && a.shares.planned === 6097349);
  expect("買付け後の所有割合 100%、買付代金", a.ownershipAfterPct === 100 && a.plannedVotingPct === 47.25 && a.purchaseAmountYen === 47705658576);
  expect("決済の開始日 2/9", a.settlementDate === "2027-02-09");
  expect("プレミアムは公表日の前営業日の終値基準（噂の前ではなく）", a.premium?.baseDate === "2026-12-09" && a.premium.closeYen === 5890 && a.premium.pct === 32.84 && a.premium.avg1mPct === 38.36 && a.premium.avg6mPct === 82.68);
  expect("概要欄の意見は賛同・応募推奨", classifyOpinion(a.targetOpinionText) === "support_and_recommend");

  // 訂正届出書（HYBE JAPAN→KeyHolder）: 上限あり、意見は株主の判断に委ねる
  const b = parseTerms(load("S100ZNT3"));
  expect("上限あり（連結子会社化）", b.purpose === "連結子会社化" && b.shares.minimum === 7148690 && b.shares.maximum === 8850152 && b.ownershipAfterPct === 51.42);
  expect("賛同・応募は株主の判断に委ねる", classifyOpinion(b.targetOpinionText) === "support_leave_to_holders");

  // MBO（Wisdom→ワタミ）
  const c = parseTerms(load("S100ZNU0"));
  expect("MBO を見分ける", c.mbo && c.priceYen === 1284 && c.target === "ワタミ株式会社");

  // 価格の引上げがあった訂正（カカクコム）: 価格は訂正後の値
  const d = parseTerms(load("S100ZNTN"));
  expect("訂正後の価格 3,750 円・期間 156 営業日", d.priceYen === 3750 && d.period.businessDays === 156 && d.target === "株式会社カカクコム");
  expect("プレミアムが確かに読めないときは null（推測しない）", d.premium === null || d.premium.closeYen > 0);

  // 意見表明報告書
  expect("意見表明報告書: 賛同・応募推奨", classifyOpinion(opinionOf(load("S100ZNIC"))) === "support_and_recommend");
  expect("反対・中立・留保も見分ける", classifyOpinion("本公開買付けに反対の意見を表明いたします") === "oppose" && classifyOpinion("中立の立場をとる") === "neutral" && classifyOpinion("現時点では意見の表明を留保する") === "reserved");

  // 公開買付報告書
  const r = parseResult(load("S100ZO1B"));
  expect("報告書: 成立・応募数・買付け後 55.88%", r.outcome === "succeeded" && r.tenderedShares === 169544 && r.acquiredShares === 169544 && r.ownershipAfterPct === 55.88);
  expect("下限に満たなければ不成立", parseResult([{ element: "jptoo-tor_cor:SuccessOrFailureOfTenderOfferTextBlock", context: "FilingDateInstant", value: "応募株券等の総数が買付予定数の下限に満たなかったため、応募株券等の全部の買付け等を行いません。" }]).outcome === "failed");

  // 自社株の公開買付け（ジェイテクト、府令050・CSV は jptoi）
  const j = parseTerms(load("S100ZK8T"), true);
  expect("自社株: 1,733円・期間20営業日・予定数=上限 1,100万株・下限なし", j.priceYen === 1733 && j.period.to === "2026-12-23" && j.period.businessDays === 20 && j.shares.planned === 11000000 && j.shares.maximum === 11000000 && j.shares.minimum === null);
  expect("自社株: 目的・買付代金・決済日、プレミアムと MBO はなし", j.purpose === "自己株式の取得" && j.purchaseAmountYen === 19063000000 && j.settlementDate === "2027-01-21" && j.premium === null && !j.mbo);
  const jr = parseResult(load("S100ZO18"), true);
  expect("自社株の報告書: completed・応募 2,385,800 株", jr.outcome === "completed" && jr.tenderedShares === 2385800 && jr.acquiredShares === 2385800);
  expect("投資法人の価格「1口につき」も読む", parseTerms([{ element: "jptoo-ton_cor:PriceOfPurchaseEtcTextBlock", context: "FilingDateInstant", value: "投資証券 投資口１口につき金98,500円" }]).priceYen === 98500);
  expect("状態: 自社株の決済は completed", statusOf({ documents: [], result: jr, period: { from: "2026-11-01", to: "2026-11-28", businessDays: 20 } }, "2026-12-15") === "completed");

  // 書類の振り分け
  expect("届出書は 公開買付者>対象者", pairKey({ docTypeCode: "240", edinetCode: "E00061", subjectEdinetCode: "E04599", ordinanceCode: "040", withdrawalStatus: "0" })?.key === "E00061>E04599");
  expect("意見表明報告書は向きを入れ替えて同じ組に", pairKey({ docTypeCode: "290", edinetCode: "E04599", subjectEdinetCode: "E00061", ordinanceCode: "040", withdrawalStatus: "0" })?.key === "E00061>E04599");
  const own = pairKey({ docTypeCode: "270", edinetCode: "E05233", subjectEdinetCode: "E05233", ordinanceCode: "050", withdrawalStatus: "0" });
  expect("自社株の公開買付け（府令050）は 自社>自社 の組", own?.key === "E05233>E05233" && own.issuer === true);
  expect("大量保有報告書は対象外", pairKey({ docTypeCode: "350", edinetCode: "E1", subjectEdinetCode: "E2", ordinanceCode: "060", withdrawalStatus: "0" }) === null);
  const base = { documents: [] as TenderOffer["documents"], result: null, period: { from: "2026-12-01", to: "2026-12-20", businessDays: 14 } };
  expect("状態: 期間中→open、終了後→結果待ち、撤回", statusOf(base, "2026-12-15") === "open" && statusOf(base, "2026-12-21") === "closed_awaiting_result" && statusOf({ ...base, documents: [{ docId: "x", docType: "withdrawal", submittedAt: "" }] }, "2026-12-15") === "withdrawn");

  expect("コード一覧の CSV: 引用符の中のカンマで切らない", csvLine('"E04599","内国法人・組合","上場","有","1000","3月31日","スバル興業株式会社","SUBARU ENTERPRISE CO.,LTD.","ヨミ","東京都","サービス業","96320","1"')[11] === "96320");

  // 窓口
  const t: TenderOffer = {
    id: "S100ZNBL",
    kind: "third-party",
    offeror: { name: "前田道路株式会社", edinetCode: "E00061" },
    target: { name: "スバル興業株式会社", nameEn: "SUBARU ENTERPRISE CO.,LTD.", edinetCode: "E04599", secCode: "9632" },
    status: "open",
    ...{ purpose: a.purpose, mbo: a.mbo, period: a.period, priceYen: a.priceYen, shares: a.shares, plannedVotingPct: a.plannedVotingPct, ownershipAfterPct: a.ownershipAfterPct, purchaseAmountYen: a.purchaseAmountYen, settlementDate: a.settlementDate, premium: a.premium },
    originalPriceYen: 7824,
    priceRaised: false,
    periodExtended: false,
    amendments: 0,
    targetOpinion: { stance: "support_and_recommend", text: null, from: "opinion_report" },
    result: null,
    documents: [{ docId: "S100ZNBL", docType: "tender_offer_registration", submittedAt: "2026-12-11 14:00" }],
    parsed: { terms: "S100ZNBL", original: "S100ZNBL", opinion: "S100ZNIC", result: null, originalTo: "2027-02-02" },
  };
  const now = Date.parse("2026-12-15T12:00:00Z");
  expect("読み終えた組は読み直さない", !unread(t));
  expect("読み残した書類がある組は、見直す日数の外でも次の回で読む", unread({ ...t, documents: [...t.documents, { docId: "S100ZZZZ", docType: "tender_offer_report", submittedAt: "2027-02-03 15:00" }] }));
  const own2: TenderOffer = { ...t, id: "S100ZK8T", kind: "issuer", offeror: { name: "株式会社ジェイテクト", edinetCode: "E01602" }, target: { name: "株式会社ジェイテクト", nameEn: null, edinetCode: "E01602", secCode: "6473" }, period: j.period, priceYen: 1733, premium: null };
  setTobLoader(async () => ({ version: 1, generatedAt: "2026-12-15T11:00:00Z", source: "EDINET", tenders: { "E00061>E04599": t, "E01602>E01602": own2 } }));
  const list = await runTenderWatch({}, now);
  expect("一覧は期間中のものを返す（自社株も含む）", list.status === 200 && (list.body as { count: number }).count === 2);
  expect("kind で絞れる", ((await runTenderWatch({ kind: "issuer" }, now)).body as { count: number }).count === 1 && (await runTenderWatch({ kind: "x" }, now)).status === 400);
  const sample = await runTenderSample("https://example.com/api/japan-tender-offer-watch", now);
  const sb = sample.body as { openEndingSoonest: { id: string }[]; counts: Record<string, number>; fullData: { url: string } };
  expect("無料の見本: 期限の近い順・件数・有料の窓口", sample.status === 200 && sb.openEndingSoonest[0].id === "S100ZK8T" && sb.counts.open === 2 && sb.fullData.url.endsWith("/api/japan-tender-offer-watch") && !JSON.stringify(sb).includes('"parsed"'));
  const one = await runTenderWatch({ code: "9632" }, now);
  expect("証券コードで1件、内部の記録は返さない", one.status === 200 && !JSON.stringify(one.body).includes('"parsed"'));
  expect("社名で探せる", ((await runTenderWatch({ q: "スバル" }, now)).body as { count: number }).count === 1);
  expect("見つからなければ 404", (await runTenderWatch({ code: "1234" }, now)).status === 404);
  expect("おかしな入力は 400", (await runTenderWatch({ code: "abc" }, now)).status === 400 && (await runTenderWatch({ status: "x" }, now)).status === 400);
  expect("データが12時間より古ければ 503", (await runTenderWatch({}, Date.parse("2026-12-16T00:00:00Z"))).status === 503);
  setTobLoader(async () => {
    throw new Error("down");
  });
  expect("データが読めなければ 502", (await runTenderWatch({}, now)).status === 502);
  setTobLoader(null);
  expect("説明文は500字以内、タグ5個", japanTenderOfferWatch.description.length <= 500 && japanTenderOfferWatch.tags.length === 5);

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  if (failed) process.exit(1);
}
main();
