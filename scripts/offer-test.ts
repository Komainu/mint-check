/**
 * Japan Equity Offering Watch のテスト: npx tsx scripts/offer-test.ts
 * 外には接続しない。見本は 2026-12-20 に EDINET API で取った実物の有価証券届出書・訂正届出書（公開情報、PDL1.0）。
 */
import { readFileSync } from "node:fs";
import { rowsFromZip } from "./ipo-sync";
import { apply, type OfferData } from "./offer-sync";
import { decodeEntities, isEquityOffering, parseAllottees, parseDilution, parseMethod, parseOffering, parseProceeds, parseWarrants, splits, type Offering } from "../lib/products/japan-equity-offering-watch/parse";
import { japanEquityOfferingWatch, runOfferSample, runOfferWatch, setOfferLoader } from "../lib/products/japan-equity-offering-watch/product";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};
const parse = (id: string): Offering => parseOffering(rowsFromZip(new Uint8Array(readFileSync(`scripts/fixtures/offer/${id}.zip`))));
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  // 続けて書かれた数字の分け方
  expect("総額＝諸費用＋手取で分ける", eq(parseProceeds("差引手取概算額(円)6,149,430,00024,300,0006,125,130,000 (注)1."), { gross: 6149430000, fees: 24300000, net: 6125130000 }));
  expect("「円」付きの並びも読む", eq(parseProceeds("払込金額の総額発行諸費用の概算額差引手取概算額2,394,797,468円180,765,761円2,214,031,707円 (注)"), { gross: 2394797468, fees: 180765761, net: 2214031707 }));
  expect("現物出資で「-1,000,000-」は諸費用だけ", eq(parseProceeds("差引手取概算額(円)-1,000,000- (注)1."), { gross: null, fees: 1000000, net: null }));
  expect("1万円未満の払込総額は読み違いとして空にする", eq(parseProceeds("差引手取概算額(円)303 (注)"), { gross: null, fees: null, net: null }));
  expect("資本組入額は払込額の半分以上で分ける", eq(parseMethod("その他の者に対する割当2,262,000株900,276,000450,138,000一般募集---"), { method: "third_party_allotment", shares: 2262000, amount: 900276000 }));
  expect("分け方の全通りを出す", splits("1,0002,000", 2).length === 1);

  // 新株だけ（大規模な第三者割当、個人の割当先は名前を出さない）
  const muscat = parse("S100ZMOC");
  expect("MUSCAT: 新株 2,262,000株・1株398円・希薄化65.27%・大規模", eq(muscat.instruments, ["new_shares"]) && muscat.shares === 2262000 && muscat.issuePriceYen === 398 && muscat.dilutionPct === 65.27 && muscat.largeAllotment);
  expect("MUSCAT: 割当先は法人名と individual", eq(muscat.allottees, ["ANSHIN INVESTMENT L.L.C", "individual"]));
  // 新株＋新株予約権（2本）
  const ureru = parse("S100ZMTY");
  expect("売れるネット広告社: 新株と予約権2本で潜在350万株・希薄化62.15%", eq(ureru.instruments, ["new_shares", "warrants"]) && ureru.warrants === 35000 && ureru.potentialShares === 3500000 && ureru.dilutionPct === 62.15);
  expect("売れるネット広告社: 手取 17.03億円", ureru.grossProceedsYen === 1795635000 && ureru.netProceedsYen === 1703095750);
  // 新株予約権だけ（行使価額修正型）
  const mbk = parse("S100ZMUQ");
  expect("マーチャント・バンカーズ: 予約権15万個＝潜在1,500万株・45.72%", eq(mbk.instruments, ["warrants"]) && mbk.potentialShares === 15000000 && mbk.dilutionPct === 45.72 && mbk.method === "third_party_allotment");
  expect("マーチャント・バンカーズ: 使途の原文の頭", /AIデータセンター|ＡＩデータセンター/.test(mbk.useOfProceeds ?? ""));
  const sekido = parse("S100ZMVU");
  expect("セキド: 希薄化 275.61%（25%以上の決まり文句は拾わない）", sekido.dilutionPct === 275.61 && sekido.warrants === 99000);
  // 自己株式の処分（株式報酬）
  const adv = parse("S100ZMI9");
  expect("アドバンテスト: 自己株式の処分・株式報酬・現物出資・1株27,780円", eq(adv.instruments, ["treasury_shares"]) && adv.equityCompensation && adv.inKind && adv.issuePriceYen === 27780 && adv.dilutionPct === null);
  const keio = parse("S100ZM1I");
  expect("京王電鉄: 自己株式の処分（株式報酬）", eq(keio.instruments, ["treasury_shares"]) && keio.equityCompensation && keio.shares === 247400);
  // 現物出資（DES）を含む
  const kaihan = parse("S100ZJ6C");
  expect("海帆: DES を含む新株と予約権、希薄化297.74%", kaihan.inKind && kaihan.dilutionPct === 297.74 && kaihan.grossProceedsYen === 2394797468 && kaihan.issuePriceYen === 15);
  // 株主への新株予約権の無償割当（ライツ・オファリング）
  const erth = parse("S100ZMUB");
  expect("ERTH: 無償割当は rights_offering", erth.method === "rights_offering" && erth.potentialShares === 22424494);
  // 新株と3回分の新株予約権の組み合わせ（「1個につき普通株式100株」の書き方、1株3円の有利発行）
  const ort = parse("S100ZGUE");
  expect("オルトプラス: 新株2,300万株・1株3円と新株予約権272.5万個（2億7,250万株）", ort.shares === 23000000 && ort.issuePriceYen === 3 && ort.warrants === 2725000 && ort.potentialShares === 272500000 && ort.instruments.includes("warrants"));
  // 株式交付（買収の対価）は資金調達ではない
  expect("株式交付の届出書は対象にしない", parse("S100YO8H").instruments.length === 0);
  // 社債だけの届出書は対象にしない
  expect("社債だけの届出書は株の話がない", parse("S100ZG2J").instruments.length === 0);
  expect("割当先の名前から「本店」を外す", eq(parseAllottees("名称伊藤忠商事株式会社本店の所在地東京都"), ["伊藤忠商事株式会社"]));
  expect("割当先の名前から読み仮名・商号変更の注記・はみ出た括弧を外す", eq(parseAllottees("名称EVO FUND(エボ ファンド)本店の所在地 名称株式会社A(2026年3月1日に株式会社Bから商号変更しております。)所在地 名称：Convano Inc.)所在地"), ["EVO FUND", "株式会社A", "Convano Inc."]));
  expect("組合の代表者（個人）の名前は割当先に出さない", eq(parseAllottees("名称GAD有限責任事業組合所在地東京都 氏名代表組合員 立川 光昭住所 名称EVO FUND所在地"), ["GAD有限責任事業組合", "EVO FUND"]));
  expect("割当先の名前から「以下、…」「コード：…」の注記と丸数字を外し、&amp; を戻す", eq(parseAllottees(decodeEntities("名称株式会社ティーネット(以下、「ティーネット社」といいます。)所在地 名称株式会社ビジネスブレイン太田昭和(コード：9658 東証プライム市場)所在地 名称日本アジア投資株式会社②所在地 名称合同会社M&amp;Pキャピタル所在地")), ["株式会社ティーネット", "株式会社ビジネスブレイン太田昭和", "日本アジア投資株式会社", "合同会社M&Pキャピタル"]));
  expect("新株予約権の「1個につき普通株式100株」も読む", eq(parseWarrants(["発行数1,545,000個(新株予約権1個につき普通株式100株)発行価額の総額15,450円", "発行数380,000個(新株予約権1個につき普通株式100株)"]), { warrants: 1925000, potential: 192500000 }));
  expect("希薄化率は名指しの文を先に見る", parseDilution(["議決権数は10%です。発行済株式総数を分母とする希薄化率は16.55%(議決権ベース)"]) === 16.55);

  // 対象の書類
  const base = { docTypeCode: "030", ordinanceCode: "010", secCode: "31210", csvFlag: "1", withdrawalStatus: "0", docDescription: "有価証券届出書（組込方式）" };
  expect("上場会社の届出書と訂正は対象", isEquityOffering(base) && isEquityOffering({ ...base, docTypeCode: "040", docDescription: "訂正有価証券届出書（組込方式）" }));
  expect("新規公開・組織再編成・少額募集・非上場・取下げは対象外",
    !isEquityOffering({ ...base, docDescription: "有価証券届出書（新規公開時）" }) && !isEquityOffering({ ...base, docDescription: "有価証券届出書（組織再編成・上場）" }) &&
    !isEquityOffering({ ...base, docDescription: "有価証券届出書（少額募集等）" }) && !isEquityOffering({ ...base, secCode: null }) && !isEquityOffering({ ...base, withdrawalStatus: "1" }));

  // 訂正は元の届出書にまとめる
  const data: OfferData = { version: 1, parser: 1, generatedAt: "", source: "", filings: {}, seen: [] };
  const meta = (docID: string, docTypeCode: string, parentDocID: string | null, at: string) => ({ docID, parentDocID, edinetCode: "E03451", secCode: "33580", filerName: "Trailhead Global Holdings株式会社", docTypeCode, ordinanceCode: "010", docDescription: docTypeCode === "030" ? "有価証券届出書（組込方式）" : "訂正有価証券届出書（組込方式）", submitDateTime: at, csvFlag: "1", withdrawalStatus: "0" });
  apply(data, meta("S100ZN8K", "030", null, "2026-12-11 15:30"), parse("S100ZN8K"), "Trailhead");
  apply(data, meta("S100ZO84", "040", "S100ZN8K", "2026-12-18 09:00"), parse("S100ZO84"), "Trailhead");
  const th = data.filings.S100ZN8K;
  expect("訂正は元の届出書の記録にまとめ、訂正の日と読んだ書類を残す", Object.keys(data.filings).length === 1 && th.amended && th.lastAmendedAt === "2026-12-18 09:00" && th.readFrom === "S100ZO84" && th.form === "組込方式");
  expect("Trailhead: 新株375万株・予約権500万株・23.46%（大規模ではない）", th.shares === 3750000 && th.potentialShares === 5000000 && th.dilutionPct === 23.46 && !th.largeAllotment);
  apply(data, meta("S100ZXXX", "040", "S100ZZZZ", "2026-12-18 09:00"), parse("S100ZO84"), null);
  expect("元が記録にない訂正は入れない", Object.keys(data.filings).length === 1);
  apply(data, { ...meta("S100ZG2J", "030", null, "2026-12-10 10:00"), secCode: "87050" }, parse("S100ZG2J"), null);
  expect("社債だけの届出書は記録に入れない", !data.filings.S100ZG2J);

  // 窓口
  const now = Date.parse("2026-12-20T03:00:00Z");
  const add = (id: string, at: string, sec: string, name: string, edinet: string) =>
    apply(data, { ...meta(id, "030", null, at), secCode: sec + "0", edinetCode: edinet, filerName: name }, parse(id), null);
  add("S100ZMUQ", "2026-12-10 15:00", "3121", "マーチャント・バンカーズ株式会社", "E00545");
  add("S100ZMI9", "2026-12-08 15:00", "6857", "株式会社アドバンテスト", "E01950");
  add("S100ZMOC", "2026-12-08 16:00", "195A", "株式会社MUSCAT GROUP", "E39662");
  add("S100ZJ6C", "2026-07-01 16:00", "3133", "株式会社海帆", "E00000");
  setOfferLoader(async () => ({ ...data, generatedAt: "2026-12-20T02:00:00Z" }));
  const all = await runOfferWatch({}, now);
  const b = all.body as { count: number; offerings: { docId: string }[]; largeAllotments: number };
  expect("既定は直近30日、新しい順（180日より古い海帆は出ない）", all.status === 200 && b.count === 4 && b.offerings[0].docId === "S100ZN8K" && !b.offerings.some(o => o.docId === "S100ZJ6C"));
  expect("readFrom は返さない", !("readFrom" in (b.offerings[0] as object)));
  const big = (await runOfferWatch({ minDilution: "25" }, now)).body as { count: number };
  expect("minDilution=25 で 25%以上だけ", big.count === 2);
  const noComp = (await runOfferWatch({ compensation: "exclude" }, now)).body as { count: number };
  expect("compensation=exclude で株式報酬を外す", noComp.count === 3);
  const one = await runOfferWatch({ code: "3121" }, now);
  expect("code=3121 で1件", one.status === 200 && (one.body as { count: number }).count === 1);
  expect("社名で探す", ((await runOfferWatch({ q: "muscat" }, now)).body as { count: number }).count === 1);
  expect("見つからない code は 404（課金なし）", (await runOfferWatch({ code: "7203" }, now)).status === 404);
  expect("おかしな入力は 400", (await runOfferWatch({ code: "abc" }, now)).status === 400 && (await runOfferWatch({ method: "ipo" }, now)).status === 400 && (await runOfferWatch({ minDilution: "x" }, now)).status === 400);
  const s = await runOfferSample("https://example/api/japan-equity-offering-watch", now);
  const sb = s.body as { highestDilution: { dilutionPct: number }[]; last30Days: { filings: number } };
  expect("見本: 希薄化の大きい順に3件", s.status === 200 && sb.highestDilution[0].dilutionPct === 65.27 && sb.highestDilution.length === 3 && sb.last30Days.filings === 4);
  setOfferLoader(async () => ({ ...data, generatedAt: "2026-12-19T00:00:00Z" }));
  expect("12時間より古ければ 503", (await runOfferWatch({}, now)).status === 503);
  setOfferLoader(async () => {
    throw new Error("down");
  });
  expect("読めなければ 502", (await runOfferWatch({}, now)).status === 502);
  setOfferLoader(null);
  expect("説明は500文字以内、価格は $0.01", japanEquityOfferingWatch.description.length <= 500 && japanEquityOfferingWatch.price() === "$0.01");

  if (failed) {
    console.log(`${failed} 件失敗`);
    process.exit(1);
  }
  console.log("すべて通過");
}
main();
