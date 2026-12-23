/**
 * Japan Filing Feed のテスト: npx tsx scripts/filing-test.ts
 * 外には接続しない。書類一覧は EDINET API v2 の documents.json と同じ項目で作った見本（会社名・番号は架空、種類の組み合わせは実物どおり）。
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOC_TYPES, expand, toStored, TYPE_NAMES, type CompanyRow, type DocMeta, type FilingMeta, type StoredFiling } from "../lib/products/japan-filing-feed/feed";
import { japanFilingFeed, parseSince, runFilingFeed, runFilingSample, setFilingLoader } from "../lib/products/japan-filing-feed/product";
import { buildDays, byCompany, KEEP_DAYS, parseCodeList, writeFeed } from "./filing-sync";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};

const base: DocMeta = {
  docID: "",
  edinetCode: null,
  secCode: null,
  filerName: null,
  fundCode: null,
  ordinanceCode: "010",
  formCode: "030000",
  docTypeCode: null,
  periodStart: null,
  periodEnd: null,
  submitDateTime: null,
  docDescription: null,
  issuerEdinetCode: null,
  subjectEdinetCode: null,
  parentDocID: null,
  withdrawalStatus: "0",
  disclosureStatus: "0",
  xbrlFlag: "1",
  pdfFlag: "1",
  csvFlag: "1",
  englishDocFlag: "0",
};
const doc = (o: Partial<DocMeta>): DocMeta => ({ ...base, ...o });

// 上場会社: E10001（1001）・E10002（1002）・E10003（1003）。E20001 は非上場の運用会社、E30001 は投資信託の運用会社
const companies: Record<string, CompanyRow> = {
  E10001: ["1001", "架空自動車株式会社", "KAKU MOTOR CO.,LTD."],
  E10002: ["1002", "架空商事株式会社", "KAKU TRADING CO.,LTD."],
  E10003: ["1003", "架空電機株式会社", null],
};
const listed = (e: string) => e in companies;

const day1 = [
  doc({ docID: "S100A001", edinetCode: "E10001", secCode: "10010", filerName: "架空自動車株式会社", docTypeCode: "160", formCode: "043A00", periodStart: "2026-04-01", periodEnd: "2026-09-30", submitDateTime: "2026-12-22 15:00", docDescription: "半期報告書－第123期(2026/04/01－2027/03/31)" }),
  doc({ docID: "S100A002", edinetCode: "E10002", secCode: "10020", filerName: "架空商事株式会社", docTypeCode: "180", formCode: "053000", submitDateTime: "2026-12-22 16:10", docDescription: "臨時報告書" }),
  // 大量保有: 提出者は非上場の運用会社、発行者が上場会社
  doc({ docID: "S100A003", edinetCode: "E20001", filerName: "架空アセットマネジメント株式会社", ordinanceCode: "060", formCode: "010002", docTypeCode: "350", issuerEdinetCode: "E10003", submitDateTime: "2026-12-22 15:30", docDescription: "変更報告書" }),
  // 投資信託は外す
  doc({ docID: "S100A004", edinetCode: "E30001", filerName: "架空投信株式会社", fundCode: "G00001", ordinanceCode: "030", docTypeCode: "120", submitDateTime: "2026-12-22 15:00", docDescription: "有価証券報告書（内国投資信託受益証券）" }),
  // 上場会社の関わらない書類は外す
  doc({ docID: "S100A005", edinetCode: "E20001", filerName: "架空アセットマネジメント株式会社", docTypeCode: "120", submitDateTime: "2026-12-22 15:00", docDescription: "有価証券報告書" }),
  // 公開買付け: 提出者（買付者）も対象者も上場会社
  doc({ docID: "S100A006", edinetCode: "E10002", secCode: "10020", filerName: "架空商事株式会社", ordinanceCode: "040", formCode: "010000", docTypeCode: "240", subjectEdinetCode: "E10003", submitDateTime: "2026-12-22 15:31", docDescription: "公開買付届出書" }),
  // 訂正と取下げ
  doc({ docID: "S100A007", edinetCode: "E10001", secCode: "10010", filerName: "架空自動車株式会社", docTypeCode: "190", formCode: "053001", parentDocID: "S100A000", submitDateTime: "2026-12-22 17:00", docDescription: "訂正臨時報告書" }),
  doc({ docID: "S100A008", edinetCode: "E10003", secCode: "10030", filerName: "架空電機株式会社", docTypeCode: "220", formCode: "253000", withdrawalStatus: "2", submitDateTime: "2026-12-22 09:00", docDescription: "自己株券買付状況報告書（法２４条の６第１項に基づくもの）" }),
  // 個人の大量保有報告書
  doc({ docID: "S100A010", edinetCode: "E40001", filerName: "架空太郎", ordinanceCode: "060", docTypeCode: "350", issuerEdinetCode: "E10002", submitDateTime: "2026-12-22 14:04", docDescription: "大量保有報告書" }),
  // 非開示（項目が空）
  doc({ docID: "S100A009", docTypeCode: null }),
];
const day2 = [
  doc({ docID: "S100B001", edinetCode: "E10001", secCode: "10010", filerName: "架空自動車株式会社", docTypeCode: "220", formCode: "253000", submitDateTime: "2026-12-23 09:15", docDescription: "自己株券買付状況報告書（法２４条の６第１項に基づくもの）", englishDocFlag: "1" }),
  doc({ docID: "S100B002", edinetCode: "E20001", filerName: "架空アセットマネジメント株式会社", ordinanceCode: "060", docTypeCode: "350", issuerEdinetCode: "E10001", submitDateTime: "2026-12-23 10:00", docDescription: "大量保有報告書" }),
];

async function main() {
  // 1. 一覧の1行
  expect("書類種別コードの表に有報・半期・臨時・大量保有・公開買付け・自社株買い", ["120", "160", "180", "350", "240", "220"].every(c => !!DOC_TYPES[c]));
  expect("訂正の印は訂正の種別だけ", DOC_TYPES["130"][2] && DOC_TYPES["190"][2] && !DOC_TYPES["120"][2] && !DOC_TYPES["350"][2]);
  const isPerson = (e: string) => e === "E40001";
  const s = day1.map(d => toStored(d, listed, isPerson));
  expect("投資信託・上場会社の関わらない書類・非開示は外す", s[3] === null && s[4] === null && s[9] === null);
  expect("個人の提出者は名前も EDINET コードも残さない", s[8]?.f === "" && s[8]?.fn === "individual" && s[8]?.i === 1 && !JSON.stringify(s[8]).includes("架空太郎") && !JSON.stringify(s[8]).includes("E40001"));
  const px = expand(s[8]!, companies);
  expect("返事でも個人は individual、対象の会社は出す", px.filer.name === "individual" && px.filer.edinetCode === null && px.subject?.secCode === "1002");
  expect("非上場の運用会社の大量保有報告書は、発行者が上場なら残す", s[2]?.s === "E10003" && s[2]?.f === "E20001");
  expect("取り下げられた書類に印", s[7]?.w === 1);
  expect("元の書類（parentDocID）", s[6]?.p === "S100A000");
  const x = expand(s[2]!, companies);
  expect("返事の形: 種類・提出者・対象の会社・リンク", x.type === "large_holding_report" && x.filer.name === "架空アセットマネジメント株式会社" && x.filer.secCode === null && x.subject?.secCode === "1003" && x.url.endsWith("?S100A003,,"));
  const h = expand(s[0]!, companies);
  expect("半期報告書: 期間と英語名", h.type === "semiannual_report" && h.period?.end === "2026-09-30" && h.filer.nameEn === "KAKU MOTOR CO.,LTD.");

  // 2. 日ごと・会社ごとの組み立て
  const now = Date.parse("2026-12-23T02:00:00Z"); // 日本時間 12/23 11:00
  const old: Record<string, StoredFiling[]> = { "2026-11-01": [s[0]!], "2026-12-21": [s[1]!] };
  const days = buildDays(old, { "2026-12-22": day1, "2026-12-23": day2 }, listed, now, isPerson);
  expect(`${KEEP_DAYS}日より古い日は捨て、読めなかった日は前回のまま`, !("2026-11-01" in days) && days["2026-12-21"].length === 1);
  expect("12/22 は7通（外した3通を除く）、新しい順", days["2026-12-22"].length === 7 && days["2026-12-22"][0].id === "S100A007");
  const per = byCompany(days, listed);
  expect("公開買付けは買付者と対象者の両方の会社に入る", per.E10002.some(f => f.id === "S100A006") && per.E10003.some(f => f.id === "S100A006"));
  expect("非上場の提出者の会社の記録は作らない", !("E20001" in per));
  const dir = mkdtempSync(join(tmpdir(), "filing-"));
  const meta = writeFeed(dir, days, companies, listed, ["2026-12-22", "2026-12-23"], now);
  const read = (p: string) => JSON.parse(readFileSync(join(dir, p), "utf8"));
  expect("meta: 日ごとの件数（新しい順）・最新の提出日時", Object.keys(meta.days)[0] === "2026-12-23" && meta.days["2026-12-22"] === 7 && meta.latestFiledAt === "2026-12-23 10:00");
  expect("days・c・companies を書く", read("days/2026-12-23.json").filings.length === 2 && read("c/E10001.json").filings.length === 4 && read("companies.json").E10001[0] === "1001");

  // 3. 窓口
  const files = { meta: read("meta.json") as FilingMeta, companies: read("companies.json"), dir };
  setFilingLoader({
    meta: async () => files.meta,
    companies: async () => files.companies,
    day: async d => {
      try {
        return read(`days/${d}.json`).filings;
      } catch {
        return null;
      }
    },
    company: async e => {
      try {
        return read(`c/${e}.json`).filings;
      } catch {
        return null;
      }
    },
  });
  const at = now + 60_000;
  const all = await runFilingFeed({}, at);
  const ab = all.body as any;
  expect("既定は今日と昨日の全体、新しい順", all.status === 200 && ab.total === 9 && ab.filings[0].docId === "S100B002" && ab.window.from === "2026-12-22 00:00");
  expect("種類ごとの件数と cursor", ab.counts.large_holding_report === 3 && ab.cursor === "2026-12-23 10:00");
  const since = await runFilingFeed({ since: "2026-12-23T00:00:00Z" }, at); // 日本時間 9:00
  expect("since（ISO）は日本時間に直して、それ以後だけ", since.status === 200 && (since.body as any).total === 2);
  const since2 = await runFilingFeed({ since: "2026-12-23 09:30" }, at);
  expect("since（日本時間）", since2.status === 200 && (since2.body as any).filings.map((f: any) => f.docId).join() === "S100B002");
  const none = await runFilingFeed({ since: "2026-12-23 10:01" }, at);
  expect("新しい書類がなければ 404（課金なし）", none.status === 404 && /not charged/.test((none.body as any).error));
  const typ = await runFilingFeed({ type: "extraordinary_report,tender_offer" }, at);
  expect("type で絞る（訂正も同じ種類）", typ.status === 200 && (typ.body as any).total === 3);
  expect("知らない type は 400", (await runFilingFeed({ type: "rumor" }, at)).status === 400);
  const one = await runFilingFeed({ code: "1003" }, at);
  const ob = one.body as any;
  expect("code: 証券コードで会社の31日分（対象の会社として関わった書類も）", one.status === 200 && ob.total === 3 && ob.filings.some((f: any) => f.docId === "S100A003") && ob.companies[0].edinetCode === "E10003");
  const two = await runFilingFeed({ code: "1001,E10002" }, at);
  expect("code は複数（重ならずに）", two.status === 200 && (two.body as any).total === 7);
  expect("個人の提出者は会社の記録に入らないが、対象の会社には入る", !("" in per) && per.E10002.some(f => f.id === "S100A010"));
  expect("q で社名から", (await runFilingFeed({ q: "商事" }, at)).status === 200);
  expect("見つからない会社は 404", (await runFilingFeed({ code: "9999" }, at)).status === 404);
  expect("code の形が違えば 400", (await runFilingFeed({ code: "abc" }, at)).status === 400);
  expect("since の形が違えば 400", (await runFilingFeed({ since: "yesterday" }, at)).status === 400);
  expect("limit で切り、truncated", (await runFilingFeed({ limit: "2" }, at).then(r => (r.body as any).truncated === true && (r.body as any).count === 2)));
  expect("全体の days は7日まで", (await runFilingFeed({ days: "30" }, at).then(r => (r.body as any).window.from === "2026-12-17 00:00")));
  files.meta = { ...files.meta, generatedAt: "2026-12-22T10:00:00.000Z" };
  expect("古いデータは 503（課金なし）", (await runFilingFeed({}, at)).status === 503);
  files.meta = read("meta.json");
  const sample = await runFilingSample("https://example.com/api/japan-filing-feed", at);
  expect("見本: 日ごとの件数・新しい5件・価格", sample.status === 200 && (sample.body as any).latest.length === 5 && (sample.body as any).fullData.price === "$0.005");
  expect("parseSince: +09:00 も Z も同じ時刻", parseSince("2026-12-23T09:00:00+09:00") === "2026-12-23 09:00" && parseSince("2026-12-23T00:00:00Z") === "2026-12-23 09:00" && parseSince("2026-12-23") === "2026-12-23 00:00");

  const cl = parseCodeList("x\nhead\nE10001,内国法人・組合,上場,有,1,3月31日,架空自動車株式会社,KAKU MOTOR,,,,10010,\nE40001,個人（組合発行者を除く）,,,,,架空太郎,,,,,,\n");
  expect("コードリスト: 上場会社と個人の提出者", cl.companies.E10001[0] === "1001" && cl.individuals.has("E40001") && !("E40001" in cl.companies));

  // 4. 商品の定義
  expect("説明は500文字以内", japanFilingFeed.description.length <= 500);
  expect("タグは5個以内", japanFilingFeed.tags.length <= 5);
  expect("type の一覧は入力の説明に全部載る", TYPE_NAMES.every(t => String(japanFilingFeed.bazaar.inputSchema.properties.type.description).includes(t)));
  rmSync(dir, { recursive: true, force: true });

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  process.exit(failed ? 1 : 0);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
