/**
 * US IPO Pipeline のテスト: npx tsx scripts/us-ipo-test.ts
 * 外には接続しない。提出の一覧は SEC の submissions JSON と同じ形で作り、表紙の文は実際の目論見書の言い方
 * （2026年の Quantinuum・ITG・Star Integratia・SPAC など）に合わせた短い見本。Quantinuum の番号・日付・値段は実物、ほかの会社は架空。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildDeal, classify, coverOf, finalPriceInBody, htmlToText, listingInBody, readDates, readDoc, readListing, readLockup, readPrice, readSize, readSubmissions, readUnderwriters, registrations, sizeInBody, stageOf, vsRange,
  type Brief, type Deal, type DocFacts, type PipelineMeta, type Submissions,
} from "../lib/products/us-ipo-pipeline/parse";
import { parseSince, runUsIpo, runUsIpoSample, setUsIpoLoader, usIpoPipeline } from "../lib/products/us-ipo-pipeline/product";
import { emptyState, enqueue, mainDocument, migrate, PARSER, parseCurrent, parseMaster, quartersOf, readCompany, slim, writePipeline, type Fetcher, type State } from "./us-ipo-sync";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};
const eq = (label: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  expect(ok ? label : `${label}\n      got  ${JSON.stringify(a)}\n      want ${JSON.stringify(b)}`, ok);
};

// ---------- 見本の書類 ----------
const p = (s: string) => `<p style="margin:0">${s}</p>\n`;
const row = (...c: string[]) => `<table><tr>${c.map(x => `<td>${x}</td><td>&#160;</td>`).join("")}</tr></table>`;
const html = (...body: string[]) => `<html><head><title>x</title><style>.a{}</style></head><body><ix:header><ix:hidden>999,999,999 Shares</ix:hidden></ix:header>${body.join("")}${p("TABLE OF CONTENTS")}${p("Page")}${p("Prospectus Summary")}`;
const SUMMARY = p("We have agreed with the underwriters, subject to certain exceptions, not to sell any shares for a period of 180 days after the date of this prospectus. See &#8220;Lock-up agreements.&#8221;");

const S1_BLANK = html(
  p("As filed with the Securities and Exchange Commission on May 8, 2026"), p("Registration No. 333-295701"), p("FORM S-1"),
  p("The information in this preliminary prospectus is not complete and may be changed."),
  p("SUBJECT TO COMPLETION, DATED MAY 8, 2026"), p("Shares"), p("Class A Common Stock"),
  p("This is the initial public offering of shares of Class A common stock of Quantinuum Inc. We are offering &nbsp;&nbsp;&nbsp; shares of our Class A common stock."),
  p("Prior to this offering, there has been no public market for our Class A common stock. It is currently estimated that the initial public offering price per share will be between $ &nbsp; and $ &nbsp; per share. We have applied to list our Class A common stock on the Nasdaq Global Market under the symbol &#8220;QNT.&#8221;"),
  row("Initial public offering price", "$", "", "$", ""),
  p("The underwriters expect to deliver the shares against payment in New York, New York on or about &nbsp; , 2026."),
  row("J.P. Morgan", "Morgan Stanley"),
) + SUMMARY;
const S1A_RANGE = (lo: string, hi: string) => html(
  p("SUBJECT TO COMPLETION, DATED JUNE 1, 2026"), p("28,000,000 Shares"), p("Class A Common Stock"),
  p("This is the initial public offering of shares of Class A common stock of Quantinuum Inc. We are offering 28,000,000 shares of our Class A common stock."),
  p(`Prior to this offering, there has been no public market for our Class A common stock. It is currently estimated that the initial public offering price will be between $${lo} and $${hi} per share. We have applied to list our Class A common stock on the Nasdaq Global Market under the symbol &#8220;QNT.&#8221;`),
  p("We have granted the underwriters an option for a period of 30 days to purchase up to an additional 4,200,000 shares of Class A common stock."),
  p("The underwriters expect to deliver the shares against payment in New York, New York on or about June &nbsp;, 2026."),
  p("<i>Joint Lead Active Book-Running Managers</i>"), row("J.P. Morgan", "Morgan Stanley"),
) + SUMMARY;
const F424 = html(
  p("Filed Pursuant to Rule 424(b)(4)"), p("Registration No. 333-295701"), p("PROSPECTUS"), p("28,000,000 Shares"), p("Class A Common Stock"),
  p("This is the initial public offering of shares of Class A common stock of Quantinuum Inc. We are offering 28,000,000 shares of our Class A common stock. The initial public offering price is $60.00 per share."),
  p("Prior to this offering, there has been no public market for our Class A common stock. Our Class A common stock has been approved for listing on the Nasdaq Global Market under the symbol &#8220;QNT.&#8221;"),
  `<table><tr><td></td><td>Per Share</td><td></td><td>Total</td></tr><tr><td>Initial public offering price</td><td>$</td><td>60.00</td><td></td><td>$</td><td>1,680,000,000</td></tr><tr><td>Underwriting discounts and commissions<sup>(1)</sup></td><td>$</td><td>2.85</td><td></td><td>$</td><td>79,800,000</td></tr><tr><td>Proceeds, before expenses</td><td>$</td><td>57.15</td><td></td><td>$</td><td>1,600,200,000</td></tr></table>`,
  p("We have granted the underwriters an option for a period of 30 days to purchase up to an additional 4,200,000 shares of Class A common stock at the initial public offering price less the underwriting discounts and commissions."),
  p("The underwriters expect to deliver the shares against payment in New York, New York on or about June 5, 2026."),
  p("<i>Joint Lead Active Book-Running Managers</i>"), row("J.P. Morgan", "Morgan Stanley"),
  p("<i>Active Book-Running Managers</i>"), row("Jefferies", "Evercore ISI"),
  p("<i>Joint Book-Running Managers</i>"), row("BofA Securities", "UBS Investment Bank"),
  p("<i>Co-Managers</i>"), row("Craig-Hallum", "Rosenblatt"),
  p("Prospectus dated June 3, 2026"),
) + SUMMARY;

const QNT = { sic: "7373", name: "Quantinuum Inc." };
const raw = (rows: [string, string, string, string, string][]) => ({
  cik: "2110105", name: "Quantinuum Inc.", sic: "7373", sicDescription: "Services-Computer Integrated Systems Design", tickers: ["QNT"], exchanges: ["Nasdaq"], category: "<br>Emerging growth company",
  stateOfIncorporation: "DE", addresses: { business: { stateOrCountry: "CO" } },
  filings: { recent: { form: rows.map(r => r[0]), filingDate: rows.map(r => r[1]), acceptanceDateTime: rows.map(r => r[2]), fileNumber: rows.map(r => r[3]), accessionNumber: rows.map(r => r[4]), primaryDocument: rows.map(r => `${r[4]}.htm`) } },
});
const QROWS: [string, string, string, string, string][] = [
  ["10-Q", "2026-08-13", "2026-08-13T20:18:49.000Z", "001-43328", "0001628280-26-056743"],
  ["424B4", "2026-06-05", "2026-06-05T00:02:32.000Z", "333-295701", "0001628280-26-041003"],
  ["S-8", "2026-06-04", "2026-06-04T13:21:33.000Z", "333-296479", "0001628280-26-040644"],
  ["CERT", "2026-06-04", "2026-06-04T12:06:25.000Z", "001-43328", "0001354457-26-000528"],
  ["8-A12B", "2026-06-04", "2026-06-04T10:00:59.000Z", "001-43328", "0001628280-26-040609"],
  ["EFFECT", "2026-06-03", "2026-06-04T04:15:13.000Z", "333-295701", "9999999995-26-001867"],
  ["S-1MEF", "2026-06-03", "2026-06-04T00:05:03.000Z", "333-296475", "0001628280-26-040591"],
  ["S-1/A", "2026-06-01", "2026-06-01T12:33:26.000Z", "333-295701", "0001628280-26-039286"],
  ["S-1/A", "2026-05-26", "2026-05-26T10:40:36.000Z", "333-295701", "0001628280-26-037917"],
  ["S-1", "2026-05-08", "2026-05-08T20:04:30.000Z", "333-295701", "0001628280-26-032836"],
  ["DRS/A", "2026-04-23", "2026-04-23T21:24:38.000Z", "377-09078", "0001628279-26-000511"],
  ["DRS", "2026-02-17", "2026-02-17T20:10:26.000Z", "377-09078", "0001628279-26-000199"],
];
const upto = (acc: string) => QROWS.slice(QROWS.findIndex(r => r[4] === acc));

async function main() {
  // 1. 本文
  const t424 = htmlToText(F424);
  expect("隠れた XBRL と style は本文に入らない", !t424.includes("999,999,999") && !t424.includes(".a{"));
  expect("表の1行は1行になる", t424.includes("Initial public offering price | $ | 60.00 | $ | 1,680,000,000"));
  const c424 = coverOf(t424)!;
  expect("表紙は目次の前まで", c424.includes("Prospectus dated June 3, 2026") && !c424.includes("Lock-up agreements"));
  expect("表紙の印がない書類は null", coverOf("Exhibit 5.1 opinion of counsel") === null);

  // 2. 値段
  eq("公開価格 60.00", readPrice(c424, true).terms, { status: "final", price: 60 });
  eq("仮条件 45〜50", readPrice(coverOf(htmlToText(S1A_RANGE("45.00", "50.00")))!, false).terms, { status: "range", low: 45, high: 50 });
  eq("空欄の仮条件は not_set", readPrice(coverOf(htmlToText(S1_BLANK))!, false).terms, { status: "not_set" });
  const pr = (s: string, final = false) => readPrice(s, final).terms;
  eq("US$[4] and US$[6] の仮の括弧", pr("We anticipate that the initial public offering price of the shares will be between US$[4] and US$[6] per share."), { status: "range", low: 4, high: 6 });
  eq("種類つきの単位", pr("The initial public offering price will be between $19.00 and $22.00 per share of Class A common stock."), { status: "range", low: 19, high: 22 });
  eq("ADS・to でつなぐ", pr("We expect the initial public offering price to be US$12.00 to US$14.00 per ADS."), { status: "range", low: 12, high: 14 });
  eq("per share のない仮条件", pr("We anticipate the initial public offering price to be between $4.00 and $6.00."), { status: "range", low: 4, high: 6 });
  eq("想定の値段と仮条件が両方あれば仮条件", pr("The assumed initial public offering price is $5.00 per ordinary share, the midpoint of the estimated price range of $4.00 to $6.00 per share."), { status: "range", low: 4, high: 6 });
  eq("値段でない金額の幅は読まない", pr("We estimate our revenue will be between $4.00 and $6.00 million."), { status: "not_set" });
  eq("想定の値段1つ", pr("We expect that the initial public offering price will be $4.00 per share."), { status: "expected", price: 4 });
  eq("SPAC の1ユニット10ドル", pr("Each unit that we are offering has a price of $10.00 per unit and consists of one Class A ordinary share."), { status: "expected", price: 10 });
  eq("仮条件が2つ違えば unclear", pr("The initial public offering price will be between $4.00 and $5.00 per share. The public offering price will be between $6.00 and $7.00 per share."), { status: "unclear" });
  eq("額面や手数料は値段にしない", pr("common stock, par value $0.0001 per share. We will pay a fee of $0.35 per share."), { status: "not_set" });
  eq("表だけでも公開価格", pr("| Per ADS | Total\nPublic offering price | $ | 17.00 | $ | 446,250,000\nUnderwriting discounts | $ | 1.19 | $ | 31,237,500", true), { status: "final", price: 17 });
  eq("公開価格が割れたら表", pr("The initial public offering price is $17.00 per share. Dealers may allow a concession at a price of $0.71 per share.\nInitial public offering price | $17.00 | $446,250,000", true), { status: "final", price: 17 });
  expect("根拠の文が付く", /60\.00/.test(readPrice(c424, true).evidence ?? ""));

  // 3. 株数
  eq("株数と追加分", readSize(c424), { security: "common_shares", total: 28_000_000, byCompany: 28_000_000, byHolders: null, overallotment: 4_200_000 });
  eq("売出しもある", readSize("20,000,000 Shares\nCommon Stock\nThis is an initial public offering of common stock of Example Inc. We are offering 15,000,000 shares of common stock. The selling stockholders identified in this prospectus are offering 5,000,000 shares of common stock."), { security: "common_shares", total: 20_000_000, byCompany: 15_000_000, byHolders: 5_000_000, overallotment: null });
  expect("題名と文が食い違えば total は null", readSize("20,000,000 Shares\nCommon Stock\nWe are offering 15,000,000 shares of common stock.").total === null);
  eq("ユニット", { ...readSize("7,500,000 Units\nThis is an initial public offering of our securities. We have granted the underwriters a 45-day option to purchase up to an additional 1,125,000 units") }, { security: "units", total: 7_500_000, byCompany: 7_500_000, byHolders: null, overallotment: 1_125_000 });
  expect("売り出す株主がいて内訳が読めなければ byCompany は null", readSize("3,750,000 Shares\nCommon Stock\nThe selling stockholders have not engaged any underwriter.").byCompany === null);

  // 4. 市場・記号・日付・引受・売却制限
  eq("承認済みの市場と記号", readListing(c424), { exchange: "Nasdaq", tier: "Nasdaq Global Market", symbol: "QNT", approved: true });
  eq("NYSE American", readListing("We intend to apply to list our common stock on the New York Stock Exchange, or NYSE, American under the symbol “EIRB.” Other text."), { exchange: "NYSE American", tier: null, symbol: "EIRB", approved: false });
  eq("NYSE", readListing("We have applied to list our common stock on the New York Stock Exchange under the symbol “ABCD”."), { exchange: "NYSE", tier: null, symbol: "ABCD", approved: false });
  eq("空欄の記号は null", readListing("We have applied to list our Ordinary Shares on the Nasdaq Capital Market under the symbol “ ”.").symbol, null);
  eq("値決め日と受け渡し日", readDates(c424), { prospectusDate: "2026-06-03", deliveryDate: "2026-06-05" });
  eq("最後の行が日付だけ", readDates("The underwriters expect to deliver the shares to purchasers on or about September 28, 2026.\nJ.P. Morgan\nSeptember 24, 2026"), { prospectusDate: "2026-09-24", deliveryDate: "2026-09-28" });
  eq("引受会社（役割の見出しと日付は入れない）", readUnderwriters(c424), ["J.P. Morgan", "Morgan Stanley", "Jefferies", "Evercore ISI", "BofA Securities", "UBS Investment Bank", "Craig-Hallum", "Rosenblatt"]);
  eq("売却制限 180日", readLockup(t424), [180]);
  eq("ディーラーの25日は売却制限ではない", readLockup("Until 25 days after the date of this prospectus, all dealers must deliver a prospectus. Lock-up: see Underwriting."), []);

  // 5. 種類（S-1・F-1 は新規上場以外にも使う）
  const kind = (s: string, sub = QNT) => classify(s, sub, readListing(s));
  eq("引受のない売出し登録と同時の上場は direct_listing", kind("This prospectus relates to the registration of the resale of up to 7,074,016 shares by shareholders identified in this prospectus (the “Registered Shareholders”). Unlike an initial public offering, the resale is not being underwritten by any investment bank. No established public trading market currently exists. Our common stock has been approved for listing on Nasdaq under the symbol “GBC.”"), "direct_listing");
  eq("市場のない株主の売出しは resale", kind("This prospectus relates to the resale from time to time of up to 821,917 shares which may be offered by the selling shareholders. Unlike an initial public offering, the resale is not being underwritten. There is no public market for our shares."), "resale");
  eq("株主に買う権利を配る募集は other", kind("We are distributing non-transferable subscription rights to purchase Class A shares (the “Rights Offering”). There is no public market for our shares. We have applied to list them on NYSE Texas under the symbol “PBT”."), "other");
  eq("国外で取引中の会社の米国初の上場は ipo", kind("We are offering 1,154,000 American Depositary Shares. We intend to apply to have the ADSs listed on the NYSE American exchange, under the symbol “STNF”. Our ordinary shares are admitted to trading on the BME Growth market."), "ipo");
  eq("ナスダックで取引中の会社の公募は follow_on", kind("We are offering 125,000 Class A Ordinary Shares. Our Class A Ordinary Shares currently trade on The Nasdaq Capital Market under the symbol “NIVF.” The last reported closing price was $0.3448. We have applied to list the new shares on Nasdaq."), "follow_on");
  eq("新規上場", kind(c424), "ipo");
  eq("SPAC", kind("SCAT is a blank check company incorporated in the Cayman Islands. This is an initial public offering of our securities. Each unit has a price of $10.00. We have applied to list our units on Nasdaq under the symbol “SCATU”. Funds will be placed in a trust account for our initial business combination."), "spac");
  eq("売出しの登録", kind("This prospectus relates to the resale from time to time by the selling stockholders of up to 5,000,000 shares of common stock. Our common stock is listed on the Nasdaq Capital Market under the symbol “OLD”. The last reported sale price was $3.10."), "resale");
  eq("上場している会社の追加の公募", kind("We are offering 5,000,000 shares of common stock. Our common stock is listed on the Nasdaq Capital Market under the symbol “OLD”. On May 1, 2026 the last reported sale price of our common stock was $3.10 per share."), "follow_on");
  eq("上場後に「IPO のあと」と書く会社は ipo にしない", kind("Since the completion of our initial public offering, we have issued shares. We are offering 5,000,000 shares. Our common stock is traded on NYSE under the symbol “OLD”."), "follow_on");
  eq("現物ETFなどの信託", kind("The Trust issues Shares in Baskets to Authorized Participants at net asset value. The Shares will be listed on NYSE Arca under the symbol “COIN”.", { sic: "6221", name: "Example Bitcoin Trust" }), "fund");
  eq("取引所のない小さな公募", kind("This is our initial public offering. We are offering 2,000,000 shares at a fixed price of $0.02 per share. There is no public market for our common stock. We intend to have our stock quoted on the OTC Markets."), "unlisted");
  eq("直接上場", kind("This prospectus relates to the registered stockholders identified in this prospectus. This is a direct listing of our Class A common stock on the New York Stock Exchange under the symbol “DIRX”. Prior to the listing, no public market existed."), "direct_listing");
  eq("売出しの目論見書が付いた新規上場", kind("This is an initial public offering of shares of common stock of EIR. We intend to apply to list our common stock on the NYSE American. Prior to this offering there has been no public market. The selling stockholders may sell shares from time to time."), "ipo");

  // 5b. 12/25 に実際の書類で見つかった取り違え（文は実物の言い方）
  const spacCover = "Each unit has an offering price of $10.00 and consists of one Class A ordinary share and one-half of one redeemable warrant. Each whole warrant entitles the holder thereof to purchase one Class A ordinary share at a price of $8.00 per share. Our sponsor will purchase private units at a price of $10.05 per unit for an aggregate purchase price of $5,975,000. The purchase price per Class B ordinary share was $0.003.";
  eq("SPAC: 行使価格や私募の値段と混ざらない", readPrice(spacCover, true).terms, { status: "final", price: 10 });
  eq("SPAC の見出し Price to the Public", readPrice("Price to the Public | $10.00 | $360,000,000\nUnderwriting commissions(1) | $0.58 | $20,500,000", true).terms, { status: "final", price: 10 });
  eq("私募の値段は公開価格にしない", pr("We issued Preferred Shares to accredited investors in a private placement at a price of $8.00 per share."), { status: "not_set" });
  eq("買収の値段は公開価格にしない", pr("adjustments related to the Merger with Primary Bank at a price of $31.00 per share for the stock Merger consideration"), { status: "not_set" });
  eq("購入価格の計算は公開価格にしない", pr("the lowest implied cash and fair-value purchase price was approximately $0.29 per share"), { status: "not_set" });
  eq("自社での公募の固定価格", pr("We are offering 300,000 Class A Ordinary Shares at a price of $1.00 per Class A Ordinary Share on a self-underwritten basis."), { status: "expected", price: 1 });
  eq("題名の下の値段だけの行", readPrice("43,478,261 Shares\nJersey Mike’s Subs Inc.\nClass A Common Stock\n$23.00 per share\nThis is the initial public offering", true).terms, { status: "final", price: 23 });
  eq("値引きの額は値段にしない", pr("dealers at the initial public offering price less a concession of $0.42 per share", true), { status: "not_set" });
  eq("Offered Shares", pr("initial public offering price for our Offered Shares will be between $6.00 and $8.00 per Offered Share."), { status: "range", low: 6, high: 8 });
  eq("本文の公開価格（1通りのときだけ）", [finalPriceInBody("assumes the initial public offering price of $17.50 per share of our common stock; and an initial public offering price of $17.50 per share"), finalPriceInBody("initial public offering price of $17.50 per share; public offering price of $18.00 per share")], [17.5, null]);
  // 12/25 に2回目の読み取りで見つかったもの
  expect("別紙だけの訂正（Part II の「filed pursuant to Rule 424」）は表紙ではない", coverOf("As filed with the SEC\nPART II\nINFORMATION NOT REQUIRED IN PROSPECTUS\nany preliminary prospectus or prospectus of the undersigned registrant relating to the offering required to be filed pursuant to Rule 424;") === null);
  expect("文中の「subject to completion of …」は表紙の印ではない", !coverOf(`PROSPECTUS\n1,000 Shares\n${"Our bank. ".repeat(80)}\nWe expect our stock will be listed on Nasdaq, subject to completion of the conversion.`)?.startsWith("Our bank"));
  expect("つづりの誤り（SUBJET TO COMPLETION）でも表紙", coverOf("Cover\nThe information in this prospectus is not complete and may be changed.\nPRELIMINARY PROSPECTUS\nSUBJET TO COMPLETION, DATED AUGUST 11, 2025\n1,250,000 Shares")?.includes("1,250,000 Shares") === true);
  const tail = coverOf(`Form S-1\nPROSPECTUS\nLuvulis Corp\n4,000,000 Shares at $0.03 per share\n${"Our stock is risky. ".repeat(60)}\nSUBJECT TO COMPLETION, DATED July 7, 2026\n5\nTABLE OF CONTENTS\nPROSPECTUS SUMMARY | 7`)!;
  expect("印が表紙の最後にある書類は題名までさかのぼる", tail.includes("4,000,000 Shares at $0.03") && !tail.includes("SUMMARY"));
  eq("題名が元の株で売るのが ADS のときは ADS の数", readSize("17,790,000 Common Shares\nRepresented by American Depositary Shares\nWe are offering 177,900,000 ADSs. Each ADS represents one-tenth of a share."), { security: "ads", total: 177_900_000, byCompany: 177_900_000, byHolders: null, overallotment: null });
  eq("「firm commitment basis」を挟む会社と株主の株数を合わせる", (z => [z.total, z.byCompany, z.byHolders])(readSize("4,000,000 Ordinary Shares being offered by the Company\n1,000,000 Ordinary Shares being offered by the Selling Shareholder\nWe are offering, on a firm commitment basis, 4,000,000 ordinary shares and the Selling Shareholder (as defined) is offering, on a firm commitment basis, 1,000,000 ordinary shares.")), [5_000_000, 4_000_000, 1_000_000]);
  eq("題名が会社の分だけのとき", readSize("3,750,000 Shares of Class A Common Stock\n1,250,000 Shares of Class A Common Stock being offered by the Selling Stockholders\nWe are offering 3,750,000 shares of Class A Common Stock, and the Selling Stockholders (as defined) are offering an aggregate of 1,250,000 shares of Class A Common Stock.").total, 5_000_000);
  eq("株主の分が読めなければ合計は null", readSize("4,000,000 Ordinary Shares\n1,000,000 Ordinary Shares offered by the Selling Shareholder\nWe are offering 4,000,000 ordinary shares.").total, null);
  eq("仮の括弧の株数", readSize("[ 5,000,000 ] Ordinary Shares\nWe are offering on a firm commitment basis [_5,000,000_] ordinary shares").total, 5_000_000);
  eq("役員の新株予約権は追加の売出しではない", readSize("7,500,000 Shares\nWe are offering 7,500,000 shares. Each director gets a one-time grant of a 10-year option to acquire 10,000 Class A ordinary shares from the underwriting date.").overallotment, null);
  eq("引用符のない記号", readListing("We have applied to list our units on The Nasdaq Global Market, or Nasdaq, under the symbol IPHXU, on or promptly after the date of this prospectus.").symbol, "IPHXU");
  eq("空欄の記号は null", readListing("We have applied to list our units on Nasdaq under the symbol “[●]” on the date of this prospectus.").symbol, null);
  eq("本文の市場と記号", (l => [l?.exchange, l?.symbol])(listingInBody("THE OFFERING\nWe have been approved to list our units on Nasdaq under the symbol “SXGCU”. Our shares will be listed on Nasdaq under the symbols “SXGC” and “SXGCW”.")), ["Nasdaq", "SXGCU"]);
  eq("本文の市場が2通りなら null", listingInBody("Our stock is listed on Nasdaq under the symbol “AAA”.\nTheir stock is listed on the NYSE under the symbol “BBB”."), null);
  eq("本文の株数（会社と株主）", sizeInBody("The Offering\nCommon stock offered by us | 10,000,000 shares.\nCommon stock offered by the selling stockholders | 2,500,000 shares\nCommon stock offered by us | 10,000,000 shares"), { security: "shares", total: 12_500_000, byCompany: 10_000_000, byHolders: 2_500_000 });
  eq("題名のページが絵だけの目論見書は本文の株数を読む", readDoc("<p>Filed Pursuant to Rule 424(b)(4)</p><p>Table of Contents</p><p>TABLE OF CONTENTS</p><p>PROSPECTUS SUMMARY</p><p>THE OFFERING</p><p>Common stock offered by us</p><p>5,714,286 shares of common stock.</p><p>Common stock offered by the selling stockholders</p><p>11,285,714 shares of common stock (or 13,835,714 shares if the underwriters exercise in full their option).</p>", { acc: "a", form: "424B4", date: "2026-08-19" }, QNT).size.total, 17_000_000);
  eq("株主の分が読めなければ null", sizeInBody("Common stock offered by us | 10,000,000 shares.\nCommon stock offered by the selling stockholders | shares"), null);
  eq("つながった引受会社名を分け、見出しは入れない", readUnderwriters("The underwriters expect to deliver the units on or about July 1, 2026.\nSole Book-Running Manager:\nGlobal Leads and Joint Bookrunning Managers\nJ.P. MorganJefferies\nWolfe | Nomura Alliance\nThe date of this prospectus is June 29, 2026"), ["J.P. Morgan", "Jefferies", "Wolfe Nomura Alliance"]);
  eq("&ocirc; などの文字", htmlToText("<p>Rim&ocirc;n &Eacute;cole &sect;230</p>"), "Rimôn École §230");
  expect("「Filed Pursuant to 424(b)(4)」（Rule なし）でも表紙", coverOf("PROSPECTUS | Filed Pursuant to 424(b)(4)\n6,250,000 Shares\nCommon Stock", true)?.includes("6,250,000 Shares") === true);
  eq("株だけの SPAC", kind("Fairmount is a blank check company. We are offering 7,500,000 Class A ordinary shares at $10.00 per share. We will have 24 months to complete our initial business combination. listed on Nasdaq under the symbol “FFM”.", { sic: "6770", name: "x" }), "spac");
  eq("国外で取引され、米国では初めての公募", kind("This is our initial public offering in the United States. Our common shares are listed on the TSX Venture Exchange under the symbol “LIB”. The last reported sale price was C$9.10. We have applied to list our common shares on Nasdaq under the symbol “LSTM”."), "ipo");
  eq("NYSE の記号（PORT.U,）", readListing("Our units have been approved for listing on NYSE under the symbol “PORT.U,” and will begin trading."), { exchange: "NYSE", tier: null, symbol: "PORT.U", approved: true });
  eq("アルファベット順の断り書きは引受会社ではない", readUnderwriters("The underwriters expect to deliver the ADSs on or about July 13, 2026.\n(in alphabetical order)\nGlobal Coordinators\nBofA Securities | Citigroup\nThe date of this prospectus is July 9, 2026"), ["BofA Securities", "Citigroup"]);
  const idx = `<table><tr><th>Seq</th></tr><tr><td>1</td><td>S-1</td><td><a href="/ix?doc=/Archives/edgar/data/1/2/d38775ds1.htm">d38775ds1.htm</a> iXBRL</td><td>S-1</td><td>1</td></tr><tr><td>9</td><td>FEES</td><td><a href="/Archives/edgar/data/1/2/fees.htm">fees.htm</a></td><td>EX-FILING FEES</td><td>1</td></tr></table>`;
  eq("提出の目次から本体", [mainDocument(idx, "S-1"), mainDocument(idx, "S-1/A")], ["d38775ds1.htm", null]);

  // 6. 段階
  const full = readSubmissions(raw(QROWS));
  const regs = registrations(full);
  expect("S-1MEF と S-8 は別の案件にしない", regs.length === 1 && regs[0].file === "333-295701");
  eq("出来事の順", regs[0].events.map(e => e.event), ["confidential_submission", "registration_filed", "amended", "amended", "effective", "exchange_registration", "priced"]);
  expect("上場後の 10-Q は「前から開示」にしない", !regs[0].alreadyReporting);
  eq("値決め", stageOf(regs[0], true), "priced");
  const st = (rows: typeof QROWS, terms: boolean) => stageOf(registrations(readSubmissions(raw(rows)))[0], terms);
  eq("届出だけ", st(upto("0001628280-26-032836"), false), "filed");
  eq("仮条件あり", st(upto("0001628280-26-039286"), true), "price_range");
  eq("効力発生（値決めはまだ）", st(upto("9999999995-26-001867"), true), "effective");
  const rw = (form: string, day: string): (typeof QROWS)[number] => [form, day, `${day}T15:00:00.000Z`, "333-295701", `0000000000-26-${day.slice(5, 7)}${day.slice(8)}00`];
  eq("取り下げ", st([rw("RW", "2026-06-10"), ...upto("0001628280-26-039286")], true), "withdrawn");
  eq("取り下げの取り消し", st([rw("RW WD", "2026-06-12"), rw("RW", "2026-06-10"), ...upto("0001628280-26-039286")], true), "price_range");
  eq("訂正だけの取り下げ（AW）は取り下げではない", st([rw("AW", "2026-06-10"), ...upto("0001628280-26-039286")], true), "price_range");
  eq("売出しの 424B3 は値決めではない", st([rw("424B3", "2026-06-10"), ...upto("9999999995-26-001867")], true), "effective");
  const rep = registrations(readSubmissions(raw([...upto("0001628280-26-032836"), ["10-K", "2025-03-01", "2025-03-01T12:00:00.000Z", "000-1", "0000000000-25-000001"]])));
  expect("届出の前から 10-K がある会社は外す印", rep[0].alreadyReporting);
  const two = registrations(readSubmissions(raw([["S-1", "2026-10-01", "2026-10-01T12:00:00.000Z", "333-300000", "0000000000-26-300000"], ...QROWS])));
  expect("上場後の新しい S-1 は別の登録で、前から開示の印", two.length === 2 && !two[0].alreadyReporting && two[1].alreadyReporting);
  expect("8-A12B は前の登録にだけ付く", two[1].events.every(e => e.event !== "exchange_registration"));

  const late = registrations(readSubmissions(raw([["EFFECT", "2026-10-28", "2026-10-28T04:15:00.000Z", "333-295701", "9999999995-26-009999"], rw("424B4", "2026-09-10"), rw("S-1/A", "2026-09-01"), ...QROWS])))[0];
  eq("値決めの後の効力発生・別の目論見書は入れない", late.events.at(-1)!.acc, "0001628280-26-041003");

  const lapsed = registrations(readSubmissions(raw([["8-A12B", "2027-02-01", "2027-02-01T10:00:00.000Z", "001-9", "0000000000-27-000001"], ...upto("0001628280-26-039286")])))[0];
  expect("止まった届出に、半年あとの 8-A12B は付けない", lapsed.events.every(e => e.event !== "exchange_registration"));

  // 7. 1社の読み取りからまとめまで（取得は代役）
  const pages: Record<string, string> = {
    "0001628280-26-041003": F424, "0001628280-26-039286": S1A_RANGE("50.00", "55.00"), "0001628280-26-037917": S1A_RANGE("45.00", "50.00"), "0001628280-26-032836": S1_BLANK,
  };
  const calls: string[] = [];
  const fetcher = (rows: typeof QROWS): Fetcher => ({
    json: async u => { calls.push(u); return raw(rows); },
    text: async u => { calls.push(u); const a = /\/([^/]+)\.htm$/.exec(u)![1]; if (!pages[a]) throw new Error("HTTP 404"); return pages[a]; },
  });
  const now = Date.parse("2026-06-06T12:00:00Z");
  const r = await readCompany("0002110105", {}, fetcher(QROWS), now);
  expect("一覧と書類4通を読む", calls.length === 5 && calls[1] === "https://www.sec.gov/Archives/edgar/data/2110105/000162828026041003/0001628280-26-041003.htm");
  const deal = buildDeal(r.sub, r.regs[0], r.docs, "")!;
  eq("値段のまとめ", { ...deal.price, evidence: null }, { status: "final", low: 50, high: 55, expected: null, final: 60, vsRange: "above", history: [{ date: "2026-05-26", form: "S-1/A", low: 45, high: 50 }, { date: "2026-06-01", form: "S-1/A", low: 50, high: 55 }], evidence: null });
  eq("規模は公開価格×株数", [deal.dealSizeUsd, deal.dealSizeBasis], [1_680_000_000, "final_price"]);
  eq("日付", [deal.confidentialAt, deal.filedAt, deal.effectiveAt, deal.exchangeRegisteredAt, deal.pricedAt, deal.stageDate, deal.deliveryDate], ["2026-02-17", "2026-05-08", "2026-06-03", "2026-06-04", "2026-06-03", "2026-06-03", "2026-06-05"]);
  eq("会社", [deal.company, deal.symbol, deal.exchange, deal.kind, deal.stage, deal.amendments, deal.emergingGrowth, deal.foreignIssuer], ["Quantinuum Inc.", "QNT", "Nasdaq", "ipo", "priced", 2, true, false]);
  calls.length = 0;
  await readCompany("0002110105", r.docs, fetcher(QROWS), now);
  expect("読んだ書類は二度読まない", calls.length === 1);
  const r2 = await readCompany("0002110105", {}, fetcher(upto("0001628280-26-037917")), now);
  const d2 = buildDeal(r2.sub, r2.regs[0], r2.docs, "")!;
  eq("値決め前: 規模は仮条件の真ん中", [d2.stage, d2.price.status, d2.price.final, d2.dealSizeUsd, d2.dealSizeBasis, d2.pricedAt], ["price_range", "range", null, 1_330_000_000, "range_midpoint", null]);
  // 主な書類が手数料の別紙のとき
  const feeRows = QROWS.map(x => [...x] as typeof x);
  const feeSub = { ...raw(feeRows) };
  feeSub.filings.recent.primaryDocument = feeRows.map(x => (x[0] === "S-1/A" ? "ex-filingfees.htm" : `${x[4]}.htm`));
  const feeCalls: string[] = [];
  const rf = await readCompany("0002110105", {}, {
    json: async () => feeSub,
    text: async u => {
      feeCalls.push(u);
      const a = /\/(\d{18})\//.exec(u)![1].replace(/^(\d{10})(\d{2})(\d{6})$/, "$1-$2-$3");
      return u.endsWith("-index.htm") ? `<tr><td>1</td><td>x</td><td><a href="/Archives/x/main.htm">main.htm</a></td><td>S-1/A</td><td>1</td></tr>` : pages[a];
    },
  }, now);
  expect("別紙は読まず、目次から本体を読む", !feeCalls.some(u => u.includes("filingfees")) && buildDeal(rf.sub, rf.regs[0], rf.docs, "")!.price.history.length === 2);
  const gone: Record<string, DocFacts> = { ...r.docs, "0001628280-26-041003": { ...r.docs["0001628280-26-041003"], kind: "unlisted", listing: { exchange: null, tier: null, symbol: null, approved: false } } };
  // 直接上場: 最終の目論見書が出ても priced にしない
  const direct = Object.fromEntries(Object.entries(r.docs).map(([k, v]) => [k, { ...v, kind: "direct_listing" as const, price: { status: "not_set" as const } }]));
  const dl = buildDeal(r.sub, r.regs[0], direct, "")!;
  eq("直接上場の最後の段階は effective で、値決めの日も公開価格もない", [dl.kind, dl.stage, dl.stageDate, dl.pricedAt, dl.price.final], ["direct_listing", "effective", dl.effectiveAt ?? deal.pricedAt, null, null]);
  expect("直接上場の 424B4 は final_prospectus", dl.events.some(e => e.event === "final_prospectus") && !dl.events.some(e => e.event === "priced"));
  const dg = buildDeal(r.sub, r.regs[0], gone, "")!;
  eq("上場をやめて小さな公募に変えた会社", [dg.kind, dg.exchange, dg.symbol], ["unlisted", null, null]);
  const noPrice: Record<string, DocFacts> = { ...r.docs, "0001628280-26-041003": { ...r.docs["0001628280-26-041003"], price: { status: "not_set" } } };
  const d3 = buildDeal(r.sub, r.regs[0], noPrice, "")!;
  eq("公開価格が読めなければ空（仮条件で埋めない）", [d3.price.final, d3.price.vsRange, d3.dealSizeUsd, d3.price.low], [null, null, null, 50]);
  let threw = false;
  try { await readCompany("0002110105", {}, { ...fetcher(QROWS), text: async () => { throw new Error("HTTP 503"); } }, now); } catch { threw = true; }
  expect("書類が読めないときは例外（次の回に回す）", threw);
  const slimmed = slim(full);
  expect("覚える一覧は小さく、判定は同じ", slimmed.filings.length < full.filings.length && JSON.stringify(registrations(slimmed)) === JSON.stringify(regs));
  eq("仮条件のどこか", [vsRange(9, 10, 12), vsRange(10, 10, 12), vsRange(11, 10, 12), vsRange(12, 10, 12), vsRange(13, 10, 12)], ["below", "bottom", "within", "top", "above"]);

  // 8. 新着の一覧と順番待ち
  const rows = parseMaster("Description: Master Index\nCIK|Company Name|Form Type|Date Filed|File Name\n-----\n2110105|Quantinuum Inc.|S-1|2026-05-08|edgar/data/x.txt\n320193|Apple Inc.|10-Q|20260508|edgar/data/y.txt\n1000|Old Co|424B4|20260508|edgar/data/z.txt\n");
  eq("索引は見る書類だけ", rows, [{ cik: "0002110105", form: "S-1", date: "2026-05-08" }, { cik: "0000001000", form: "424B4", date: "2026-05-08" }]);
  eq("新着一覧（Atom）", parseCurrent(`<feed><entry><title>S-1/A - Example &amp; Co (0001234567) (Filer)</title><updated>2026-12-23T17:20:01-05:00</updated><category scheme="x" label="form type" term="S-1/A"/></entry><entry><title>S-1MEF - B (0001234568) (Filer)</title><category term="S-1MEF"/></entry></feed>`), [{ cik: "0001234567", form: "S-1/A", date: "2026-12-23" }]);
  const s0 = emptyState();
  s0.skipped["0000000005"] = "reporting";
  s0.tracked["0000000006"] = { sub: full, docs: {} };
  const row1 = (cik: string, form: string) => ({ cik, form, date: "2026-06-01" });
  enqueue(s0, [...rows, row1("0000000005", "S-1/A"), row1("0000000006", "EFFECT"), row1("0000000007", "EFFECT"), row1("0000000008", "RW")]);
  eq("順番待ち: 新しい S-1・知らない会社の値決め・追っている会社の書類・取り下げ", Object.keys(s0.queue), ["0002110105", "0000001000", "0000000006", "0000000008"]);
  enqueue(s0, [row1("0000000005", "F-1")]);
  expect("外した会社も新しい届出なら読み直す", "0000000005" in s0.queue);
  eq("四半期（年またぎ）", quartersOf(Date.parse("2027-01-05T00:00:00Z"), 180), ["2027/QTR1", "2026/QTR4", "2026/QTR3"]);

  // 9. 書き出しと変わった時刻
  const dir = mkdtempSync(join(tmpdir(), "usipo-"));
  const state: State = emptyState();
  state.tracked["0002110105"] = { sub: r2.sub, docs: r2.docs };
  const t0 = Date.parse("2026-05-26T11:41:00Z");
  const w1 = writePipeline(dir, state, t0);
  expect("初めて見た新しい案件は今の時刻", w1.deals.length === 1 && w1.deals[0].changedAt === new Date(t0).toISOString());
  const w2 = writePipeline(dir, state, t0 + 3600_000);
  expect("変わらなければ時刻も変わらない", w2.deals[0].changedAt === w1.deals[0].changedAt);
  state.tracked["0002110105"] = { sub: r.sub, docs: r.docs };
  const w3 = writePipeline(dir, state, Date.parse("2026-06-05T00:41:00Z"));
  expect("値決めで時刻が変わる", w3.deals[0].stage === "priced" && w3.deals[0].changedAt === "2026-06-05T00:41:00.000Z");
  const other = emptyState();
  other.tracked["0002110105"] = { sub: r.sub, docs: r.docs };
  expect("初回に見つけた古い案件は書類の受付時刻", writePipeline(dir, other, Date.parse("2026-08-01T00:00:00Z")).deals[0].changedAt === "2026-06-05T00:02:32.000Z");
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as PipelineMeta;
  expect("会社ごとのファイルと一覧", existsSync(join(dir, "c", "0002110105.json")) && meta.kinds.ipo === 1 && (JSON.parse(readFileSync(join(dir, "deals.json"), "utf8")) as { deals: Brief[] }).deals.length === 1);
  const lateDeals = writePipeline(dir, other, Date.parse("2027-02-01T00:00:00Z")).deals;
  expect("180日動きがなければ外れる", lateDeals.length === 0 && other.skipped["0002110105"] === "none");
  const mig = migrate({ ...emptyState(), parser: PARSER - 1, tracked: { "0002110105": { sub: r.sub, docs: r.docs } }, changed: { a: ["x", "y"] } });
  expect("読み方が変われば読み直し、時刻の記録は残す", mig.parser === PARSER && !mig.seeded && "0002110105" in mig.queue && Object.keys(mig.tracked["0002110105"].docs).length === 0 && mig.changed.a[1] === "y");
  rmSync(dir, { recursive: true, force: true });

  // 10. 窓口
  const T = Date.parse("2026-06-10T00:00:00Z");
  const mk = (o: Partial<Deal>): Deal => ({ ...deal, changedAt: "2026-06-05T00:41:00.000Z", ...o });
  const D: Deal[] = [
    mk({}),
    mk({ id: "333-2", cik: "0000000002", company: "Alpha Bio, Inc.", symbol: "ALFA", exchange: "NYSE", stage: "price_range", lastFilingAt: "2026-06-08T12:00:00.000Z", changedAt: "2026-06-08T12:41:00.000Z" }),
    mk({ id: "333-3", cik: "0000000003", company: "Beta Acquisition Corp", symbol: "BETAU", kind: "spac", stage: "filed", lastFilingAt: "2026-06-09T12:00:00.000Z", changedAt: "2026-06-09T12:41:00.000Z" }),
    mk({ id: "333-4", cik: "0000000004", company: "Alpha Old Inc.", symbol: null, stage: "withdrawn", lastFilingAt: "2026-02-01T12:00:00.000Z", changedAt: "2026-02-01T12:00:00.000Z" }),
    mk({ id: "333-5", cik: "0000000005", company: "Gamma Ltd", symbol: "GAMA", stage: "filed", lastFilingAt: "2026-06-08T12:10:00.000Z", changedAt: "2026-06-08T12:41:00.000Z" }),
  ];
  const { briefOf } = await import("../lib/products/us-ipo-pipeline/parse");
  const m: PipelineMeta = { ...meta, generatedAt: "2026-06-09T23:41:00.000Z", pending: 0 };
  let metaNow = m;
  setUsIpoLoader({ meta: async () => metaNow, list: async () => D.map(briefOf), company: async c => D.filter(d => d.cik === c) });
  const run = async (i: Record<string, string>) => (await runUsIpo(i, T)) as { status: number; body: any };
  const a = await run({});
  eq("既定: 直近30日の ipo、新しい順", [a.status, a.body.deals.map((d: Brief) => d.id), a.body.stages], [200, ["333-5", "333-2", "333-295701"], { filed: 1, price_range: 1, effective: 0, priced: 1, withdrawn: 0 }]);
  expect("一覧に履歴と根拠の文は入らない", !("history" in a.body.deals[0].price) && !("evidence" in a.body.deals[0].price));
  eq("段階と市場", (await run({ stage: "price_range,priced", exchange: "nyse" })).body.deals.map((d: Brief) => d.id), ["333-2"]);
  eq("SPAC", (await run({ kind: "spac" })).body.deals.map((d: Brief) => d.id), ["333-3"]);
  eq("days を広げると古い取り下げも", (await run({ stage: "withdrawn", days: "180" })).body.count, 1);
  const s1 = await run({ since: "2026-06-06", limit: "1" });
  eq("since: 古い順で、同じ時刻は切らない", [s1.body.deals.map((d: Brief) => d.id), s1.body.cursor], [["333-2", "333-5"], "2026-06-08T12:41:00.000Z"]);
  const s2 = await run({ since: a.body.cursor, kind: "all" });
  expect("新しいものがなければ 404（課金なし）", s2.status === 404 && /not charged/.test(s2.body.error));
  const one = await run({ symbol: "qnt" });
  expect("記号で全部の項目", one.status === 200 && one.body.deals[0].price.history.length === 2 && one.body.deals[0].events.length === 7 && one.body.deals[0].underwriters.length === 8);
  eq("cik と社名", [(await run({ cik: "2" })).body.deals[0].company, (await run({ q: "alpha" })).body.count], ["Alpha Bio, Inc.", 2]);
  eq("見つからない会社は 404", (await run({ cik: "99" })).status, 404);
  for (const [k, v] of [["stage", "listed"], ["kind", "x"], ["exchange", "TSE"], ["since", "2026-12-24T06:00"], ["days", "x"], ["limit", "x"], ["cik", "abc"], ["symbol", "TOOLONG1"], ["q", "a"]]) {
    const b = await run({ [k]: v });
    expect(`おかしい ${k} は 400（課金なし）`, b.status === 400 && /not charged/.test(b.body.error));
  }
  eq("since の形", [parseSince("2026-12-24"), parseSince("2026-12-24T15:00:00+09:00"), parseSince("yesterday")], ["2026-12-24T00:00:00.000Z", "2026-12-24T06:00:00.000Z", null]);
  metaNow = { ...m, generatedAt: "2026-06-09T10:00:00.000Z" };
  eq("8時間より古ければ 503", (await run({})).status, 503);
  metaNow = m;
  const sample = (await runUsIpoSample("https://x/api/us-ipo-pipeline", T)) as { status: number; body: any };
  expect("無料の見本は件数と3社の値段だけ", sample.status === 200 && sample.body.ipo.priced === 1 && sample.body.latestPriced[0].finalPrice === 60 && !JSON.stringify(sample.body.latestPriced).includes("vsRange"));
  setUsIpoLoader({ meta: async () => m, list: async () => { throw new Error("x"); }, company: async () => null });
  eq("読めなければ 502", (await run({})).status, 502);
  setUsIpoLoader(null);
  expect("説明は500文字以内", usIpoPipeline.description.length <= 500);
  console.log(`      説明 ${usIpoPipeline.description.length} 文字`);

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
