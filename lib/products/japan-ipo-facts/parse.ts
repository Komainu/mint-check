/**
 * 7号商品 Japan IPO Facts の読み取り部分（外に接続しない純粋な関数）。
 * EDINET の「有価証券届出書（新規公開時）」と訂正届出書の XBRL→CSV から、公開されている事実の数字だけを取り出す。
 * 評価（A〜E などの印）は付けない。数字の読み方は買い手に任せる（2026-12-14 Tarou 決定）。
 */

/** CSV の1行（要素ID・コンテキストID・値） */
export interface XbrlRow {
  element: string;
  context: string;
  value: string;
}

export interface IpoFacts {
  edinetCode: string;
  secCode: string | null;
  company: string;
  docId: string;
  docType: "initial" | "amendment";
  submittedAt: string;
  listing: { market: string | null; date: string | null };
  bookBuilding: { from: string | null; to: string | null };
  price: {
    status: "decided" | "range_set" | "assumed" | "unknown";
    offerPriceYen: number | null;
    rangeLowYen: number | null;
    rangeHighYen: number | null;
    assumedPriceYen: number | null;
    /** 決まった価格が仮条件のどこか（top・bottom・middle） */
    positionInRange: "top" | "bottom" | "middle" | null;
  };
  shares: {
    newIssue: number | null;
    secondary: number | null;
    overallotment: number | null;
    total: number | null;
    /** 公募＋売出のうち、売出（既存株主の売り）の割合 % */
    secondaryPct: number | null;
    /** 売出のうち、ファンド・組合（VC など）が売る株数 */
    secondaryByFunds: number | null;
    sellerCount: number | null;
  };
  amounts: {
    offeringYen: number | null;
    secondaryYen: number | null;
    overallotmentYen: number | null;
    /** 吸収金額（公募＋売出＋オーバーアロットメント）。届出時は見込額 */
    absorptionYen: number | null;
    estimated: boolean;
    netProceedsYen: number | null;
  };
  useOfProceeds: string | null;
  lockup: { days: number[]; excerpt: string | null };
  financials: {
    fiscalYearEnd: string | null;
    netSalesYen: number | null;
    netSalesPriorYen: number | null;
    /** 日本基準は経常利益、IFRS は税引前利益 */
    ordinaryIncomeYen: number | null;
    netIncomeYen: number | null;
  };
  notMeasured: { item: string; reason: string }[];
}

const toNum = (s: string | undefined | null): number | null => {
  if (!s) return null;
  const n = Number(s.replace(/[,，]/g, ""));
  return Number.isFinite(n) ? n : null;
};
/** 全角数字・記号を半角にそろえる（括弧・波線も） */
export function normalize(s: string): string {
  return s
    .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")")
    .replace(/[～〜]/g, "~")
    .replace(/[　\s]+/g, " ");
}
const NUM = String.raw`\d{1,3}(?:,\d{3})*(?:\.\d+)?`;

function ymd(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

/** 要素ID（接頭辞を除いた名前）で、提出日時点の値を引く */
export function textOf(rows: XbrlRow[], name: string): string | null {
  const r = rows.find(x => x.element.endsWith(":" + name) && x.context.startsWith("FilingDateInstant"));
  return r ? normalize(r.value) : null;
}

/** 種類売出数(株)売出価額の総額(円) の表から、最初の「株数・金額」の組を読む */
function sharesAndAmount(text: string | null): { shares: number | null; amount: number | null } {
  if (!text) return { shares: null, amount: null };
  const m = new RegExp(`ブックビルディング方式\\s*(${NUM})\\s*(${NUM})`).exec(text);
  return m ? { shares: toNum(m[1]), amount: toNum(m[2]) } : { shares: null, amount: null };
}

const FUND = /(投資事業有限責任組合|有限責任事業組合|投資事業組合|ファンド|Fund|FUND|L\.?P\.?|LPS|キャピタル|ベンチャーズ|Ventures|VENTURES)/;

/** 売出人の一覧（住所＋名前＋株数）から、人数とファンド・組合の株数を数える。名前そのものは返さない */
function sellers(text: string | null): { count: number | null; byFunds: number | null } {
  if (!text) return { count: null, byFunds: null };
  const start = text.search(/ブックビルディング方式\s*\d/);
  const end = text.search(/計\s*\(総売出株式\)/);
  if (start < 0) return { count: null, byFunds: null };
  const body = text.slice(start, end > start ? end : undefined).replace(new RegExp(`^ブックビルディング方式\\s*${NUM}\\s*${NUM}`), "");
  const parts = [...body.matchAll(new RegExp(`(.+?)(${NUM})株`, "g"))];
  if (!parts.length) return { count: null, byFunds: null };
  let byFunds = 0;
  for (const p of parts) if (FUND.test(p[1])) byFunds += toNum(p[2]) ?? 0;
  return { count: parts.length, byFunds };
}

export function parseIpoFacts(
  rows: XbrlRow[],
  meta: { edinetCode: string; secCode: string | null; company: string; docId: string; docTypeCode: string; submittedAt: string },
): IpoFacts {
  const notMeasured: IpoFacts["notMeasured"] = [];
  const cover = textOf(rows, "AmountToRegisterForOfferingOrDistributionCoverPageTextBlock");
  const newIssue = textOf(rows, "NewIssuanceOfSharesTextBlock");
  const bbOffer = textOf(rows, "ParticularsOfBookBuildingTermsOfPublicOfferingTextBlock");
  const fcu = textOf(rows, "SecondaryDistributionOfSharesByFirmCommitmentUnderwritingTextBlock");
  const oa = textOf(rows, "SecondaryDistributionOfSharesByOverallotmentTextBlock");
  const special = textOf(rows, "SpecialDisclosureAboutPublicOfferingOrSecondaryDistributionTextBlock");
  const proceeds = textOf(rows, "AmountOfNetProceedsFromNewIssuanceTextBlock");
  const use = textOf(rows, "UseOfNetProceedsTextBlock");
  const all = [cover, bbOffer, fcu, oa, special, proceeds].filter(Boolean).join(" ");

  // 金額（表紙）
  const amt = (label: RegExp) => {
    if (!cover) return null;
    const m = new RegExp(label.source + `[^0-9]*?(${NUM})円`).exec(cover);
    return m ? toNum(m[1]) : null;
  };
  const offeringYen = amt(/募集金額/);
  const secondaryYen = amt(/引受人の買取引受による売出し\)/);
  const overallotmentYen = amt(/オーバーアロットメントによる売出し\)/);
  const estimated = /見込額/.test(cover ?? "") || /想定発行価格/.test(all);

  // 株数
  const newShares = newIssue ? toNum(new RegExp(`普通株式\\s*(${NUM})`).exec(newIssue)?.[1]) : null;
  const sec = sharesAndAmount(fcu);
  const oaSa = sharesAndAmount(oa);
  const sel = sellers(fcu);
  const secondaryShares = sec.shares ?? (fcu ? 0 : null);
  const total = newShares != null && secondaryShares != null ? newShares + secondaryShares + (oaSa.shares ?? 0) : null;

  // 価格
  const range = new RegExp(`仮条件\\s*\\(\\s*(${NUM})円\\s*~\\s*(${NUM})円`).exec(all);
  const decided = new RegExp(`(${NUM})円と決定いたしました`).exec(bbOffer ?? "") ?? new RegExp(`売出価格(${NUM})円`).exec(fcu ?? "");
  const assumed = new RegExp(`想定(?:発行|売出)価格\\s*\\(\\s*(${NUM})円`).exec(all);
  const offerPrice = decided ? toNum(decided[1]) : null;
  const lo = range ? toNum(range[1]) : null;
  const hi = range ? toNum(range[2]) : null;
  const status: IpoFacts["price"]["status"] = offerPrice != null ? "decided" : range ? "range_set" : assumed ? "assumed" : "unknown";
  const positionInRange =
    offerPrice != null && lo != null && hi != null ? (offerPrice >= hi ? "top" : offerPrice <= lo ? "bottom" : "middle") : null;

  // 日付と市場
  const listingDate = /株式受渡期日は、?\s*(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(all);
  const market =
    /(東京証券取引所(?:グロース|スタンダード|プライム)市場|名古屋証券取引所[^\s、。への]*市場|福岡証券取引所Q-Board市場|札幌証券取引所[^\s、。への]*)への上場/.exec(all)?.[1] ??
    null;
  const bb = /自\s*(\d{4})年(\d{1,2})月(\d{1,2})日[^至]{0,8}至\s*(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(bbOffer ?? "");

  // 手取金
  const net = proceeds ? new RegExp(`差引手取概算額\\(円\\)\\s*(${NUM})\\s*(${NUM})\\s*(${NUM})`).exec(proceeds) : null;

  // ロックアップ
  let lockup: IpoFacts["lockup"] = { days: [], excerpt: null };
  const li = special ? special.search(/ロックアップ/) : -1;
  if (special && li >= 0) {
    const ex = special.slice(li, li + 900);
    const days = [...new Set([...ex.matchAll(/(\d{2,3})日(?:間|目)/g)].map(m => Number(m[1])))].sort((a, b) => a - b);
    lockup = { days, excerpt: ex.slice(0, 600) };
  } else notMeasured.push({ item: "lockup", reason: "No lock-up section found in the special disclosure text." });

  // 業績（構造化された要素）。届出書では直近の決算期が Prior1YearDuration になることが多いので、新しい期から順に探す。
  // 連結（接尾辞なし）を優先し、なければ単体（_NonConsolidatedMember）。
  const PERIODS = ["CurrentYearDuration", "Prior1YearDuration", "Prior2YearDuration", "Prior3YearDuration", "Prior4YearDuration"];
  const series = (names: string[]) => {
    for (const suffix of ["", "_NonConsolidatedMember"]) {
      for (const n of names) {
        const vals = PERIODS.map(p => toNum(rows.find(x => x.element.endsWith(":" + n) && x.context === p + suffix)?.value));
        const i = vals.findIndex(v => v != null);
        if (i >= 0) return { latest: vals[i], prior: vals.slice(i + 1).find(v => v != null) ?? null, period: PERIODS[i] };
      }
    }
    return null;
  };
  const SALES = ["NetSalesSummaryOfBusinessResults", "RevenueIFRSSummaryOfBusinessResults", "OperatingRevenue1SummaryOfBusinessResults", "NetSalesIFRSSummaryOfBusinessResults"];
  const sales = series(SALES);
  const ord = series(["OrdinaryIncomeLossSummaryOfBusinessResults", "ProfitLossBeforeTaxIFRSSummaryOfBusinessResults"]);
  const ni = series([
    "ProfitLossAttributableToOwnersOfParentSummaryOfBusinessResults",
    "ProfitLossAttributableToOwnersOfParentIFRSSummaryOfBusinessResults",
    "NetIncomeLossSummaryOfBusinessResults",
  ]);
  const financials = {
    fiscalYearEnd: null as string | null,
    netSalesYen: sales?.latest ?? null,
    netSalesPriorYen: sales?.prior ?? null,
    ordinaryIncomeYen: ord?.latest ?? null,
    netIncomeYen: ni?.latest ?? null,
  };
  if (financials.netSalesYen == null) notMeasured.push({ item: "financials", reason: "Structured business-result figures were not found in this filing." });

  if (offerPrice == null && !range) notMeasured.push({ item: "price.range", reason: "The price range is not set yet in this filing." });
  if (sel.count == null && fcu) notMeasured.push({ item: "shares.secondaryByFunds", reason: "The seller table could not be read." });

  const useText = use ? use.replace(/^\(\d\)\s*【手取金の使途】\s*/, "").trim() : null;
  return {
    edinetCode: meta.edinetCode,
    secCode: meta.secCode,
    company: meta.company,
    docId: meta.docId,
    docType: meta.docTypeCode === "040" ? "amendment" : "initial",
    submittedAt: meta.submittedAt,
    listing: { market, date: listingDate ? ymd(listingDate[1], listingDate[2], listingDate[3]) : null },
    bookBuilding: { from: bb ? ymd(bb[1], bb[2], bb[3]) : null, to: bb ? ymd(bb[4], bb[5], bb[6]) : null },
    price: { status, offerPriceYen: offerPrice, rangeLowYen: lo, rangeHighYen: hi, assumedPriceYen: assumed ? toNum(assumed[1]) : null, positionInRange },
    shares: {
      newIssue: newShares,
      secondary: secondaryShares,
      overallotment: oaSa.shares,
      total,
      secondaryPct: newShares != null && secondaryShares != null && newShares + secondaryShares > 0 ? Math.round((secondaryShares / (newShares + secondaryShares)) * 1000) / 10 : null,
      secondaryByFunds: sel.byFunds,
      sellerCount: sel.count,
    },
    amounts: {
      offeringYen,
      secondaryYen,
      overallotmentYen,
      absorptionYen: offeringYen != null ? offeringYen + (secondaryYen ?? 0) + (overallotmentYen ?? 0) : null,
      estimated,
      netProceedsYen: net ? toNum(net[3]) : null,
    },
    useOfProceeds: useText ? useText.slice(0, 500) : null,
    lockup,
    financials,
    notMeasured,
  };
}
