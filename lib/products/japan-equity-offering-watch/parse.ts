/**
 * 12号商品 Japan Equity Offering Watch の読み取り部分（外に接続しない純粋な関数）。
 * EDINET の有価証券届出書（上場会社の増資・自己株式の処分・新株予約権）の XBRL→CSV から、
 * 何を・どの方法で・何株（潜在株式）・いくら・誰に・希薄化は何％かを取り出す。判断はしない。
 * 届出書の中身はほぼ全部が文の塊（TextBlock）で、表の数字が続けて書かれる（「6,149,430,00024,300,0006,125,130,000」）。
 * 数字は「総額＝諸費用＋手取」「資本組入額は払込額の半分以上」のつり合いで分ける。
 */
import { normalize, type XbrlRow } from "../japan-ipo-facts/parse";

export type { XbrlRow };

export type Instrument = "new_shares" | "treasury_shares" | "warrants";
export type Method = "third_party_allotment" | "public_offering" | "rights_offering";

export interface Offering {
  instruments: Instrument[];
  method: Method | null;
  /** 譲渡制限付株式報酬など、役員・従業員への株式報酬 */
  equityCompensation: boolean;
  /** 新株・自己株式の処分の株数 */
  shares: number | null;
  /** 1株の払込金額（円、払込総額÷株数） */
  issuePriceYen: number | null;
  warrants: number | null;
  /** 新株予約権が全部行使されたときの株数 */
  potentialShares: number | null;
  grossProceedsYen: number | null;
  feesYen: number | null;
  netProceedsYen: number | null;
  /** 現物出資（お金の払込みがない） */
  inKind: boolean;
  /** 届出書に書かれた希薄化率（％、発行済株式数に対する割合） */
  dilutionPct: number | null;
  /** 大規模な第三者割当（希薄化25％以上か支配株主の異動）に当たると書かれている */
  largeAllotment: boolean;
  /** 割当予定先（法人・ファンド名。個人は "individual"） */
  allottees: string[];
  /** 手取金の使途（原文の頭の部分） */
  useOfProceeds: string | null;
  /** 売出し（既存株主の売り）もある */
  secondaryOffering: boolean;
}

/** 1通の届出書の記録（訂正は元の届出書にまとめる） */
export interface OfferingFiling extends Offering {
  /** 元の届出書の番号（訂正があってもこの番号でまとめる） */
  docId: string;
  filedAt: string;
  company: { name: string; nameEn: string | null; edinetCode: string; secCode: string | null };
  /** 届出書の種類（組込方式・参照方式・通常方式） */
  form: string;
  /** 訂正届出書が出ている */
  amended: boolean;
  lastAmendedAt: string | null;
  /** 数字を最後に読んだ書類（訂正で中身が出た場合はその訂正） */
  readFrom: string;
}

/** CSV の文に残る HTML の書き方（&amp; など）を元の文字に戻す */
export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}
const clean = (v: string) => normalize(decodeEntities(v)).replace(/％/g, "%").replace(/[―－‐─━—–]/g, "-");
function text(rows: XbrlRow[], local: string): string {
  return clean(rows.filter(x => x.element.split(":").pop() === local).map(x => x.value).join(" "));
}
function texts(rows: XbrlRow[], re: RegExp): string[] {
  return rows.filter(x => re.test(x.element.split(":").pop() ?? "")).map(x => clean(x.value));
}
const num = (s: string) => Number(s.replace(/,/g, ""));
const COMMA = /^\d{1,3}(,\d{3})*$/;
const none = (s: string) => !s || /該当事項はありません|該当事項はない/.test(s.slice(0, 80));

/** 続けて書かれた数字の並び（例 "6,149,430,00024,300,0006,125,130,000"）を k 個のコンマ区切りの数に分ける全通り */
export function splits(run: string, k: number): number[][] {
  if (k === 1) return COMMA.test(run) ? [[num(run)]] : [];
  const out: number[][] = [];
  for (let i = 1; i < run.length; i++) {
    const head = run.slice(0, i);
    if (!COMMA.test(head) || run[i] === ",") continue;
    for (const rest of splits(run.slice(i), k - 1)) out.push([num(head), ...rest]);
  }
  return out;
}

/** 「新規発行による手取金の額」: 払込総額・諸費用・差引手取。どれかが「-」のこともある */
export function parseProceeds(t: string): { gross: number | null; fees: number | null; net: number | null } {
  const r = parseProceedsRaw(t);
  // 1万円未満の払込総額は読み違い（注の番号などを拾った）とみなす
  return r.gross != null && r.gross < 10_000 ? { gross: null, fees: null, net: null } : r;
}
function parseProceedsRaw(t: string): { gross: number | null; fees: number | null; net: number | null } {
  const empty = { gross: null, fees: null, net: null };
  const m = t.match(/差引手取概算額\s*(?:\(円\))?\s*(.*?)(?:\(注|$)/);
  if (!m) return empty;
  const parts = m[1].split(/[\s\-円]+/).filter(Boolean).map(p => p.replace(/[^\d,]/g, "")).filter(Boolean);
  const dashes = m[1].trim().split(/\s+/).join("");
  // 「-1,000,000-」: 現物出資で払込みなし、諸費用だけ
  if (/^-[\d,]+-?$/.test(dashes) && parts.length === 1) return { gross: null, fees: num(parts[0]), net: null };
  if (parts.length >= 3 && parts.slice(0, 3).every(p => COMMA.test(p))) {
    const [g, f, n] = parts.slice(0, 3).map(num);
    return { gross: g, fees: f, net: n };
  }
  const run = parts.join("");
  const ok = splits(run, 3).filter(([g, f, n]) => g === f + n && f < g);
  if (ok.length) {
    // 諸費用が一番小さくなる分け方（手取が総額に近い）を選ぶ
    const [g, f, n] = ok.sort((a, b) => a[1] - b[1])[0];
    return { gross: g, fees: f, net: n };
  }
  const two = splits(run, 2).filter(([g, f]) => f < g);
  return two.length ? { gross: two[0][0], fees: two[0][1], net: null } : empty;
}

/** 「募集の方法」: 区分ごとの株数と払込総額（資本組入額は払込総額の半分以上という決まりで分ける） */
export function parseMethod(t: string): { method: Method; shares: number; amount: number | null } | null {
  const rowRe = /(株主割当|その他の者に対する割当|一般募集)\s*([\d,]+)株\s*([\d,\s-]*)/g;
  for (const m of t.matchAll(rowRe)) {
    const method: Method = m[1] === "株主割当" ? "rights_offering" : m[1] === "一般募集" ? "public_offering" : "third_party_allotment";
    const shares = num(m[2]);
    if (!shares) continue;
    const rest = m[3].trim();
    const pieces = rest.split(/[\s-]+/).filter(Boolean);
    let amount: number | null = null;
    if (pieces.length >= 2 && COMMA.test(pieces[0])) amount = num(pieces[0]);
    else if (pieces.length >= 1) {
      const run = pieces[0];
      const ok = splits(run, 2).filter(([a, c]) => c * 2 >= a - 1 && c <= a);
      if (ok.length) amount = ok[0][0];
      else if (COMMA.test(run)) amount = num(run); // 自己株式の処分は資本組入額が「-」
    }
    return { method, shares, amount };
  }
  return null;
}

/** 新株予約権の「募集の条件」: 発行数（個）と1個あたりの株数 */
export function parseWarrants(blocks: string[]): { warrants: number; potential: number } | null {
  let warrants = 0;
  let potential = 0;
  for (const b of blocks) {
    // 「(新株予約権1個につき100株)」「(新株予約権1個につき普通株式100株)」
    const m = b.match(/発行数\s*([\d,]+)\s*個\s*\(\s*(?:本)?(?:第\d+回)?新株予約権\s*1\s*個(?:につき|当たり|あたり)\s*(?:当社)?(?:普通株式|株式)?\s*([\d,]+)\s*株/);
    if (!m) continue;
    warrants += num(m[1]);
    potential += num(m[1]) * num(m[2]);
  }
  return warrants ? { warrants, potential } : null;
}

/** 希薄化率: 「希薄化率は62.15%」「に対して45.72%」「の11.11%」。「25%以上・未満」の決まり文句は除く */
export function parseDilution(blocks: string[]): number | null {
  const sentences = blocks.flatMap(b => b.split(/。/));
  // 1回目: 「希薄化率は X%」と名指しで書いた文
  for (const s of sentences) {
    const pref = s.match(/希薄化率(?:は|が)?\s*(?:合計\s*)?(\d{1,4}(?:\.\d+)?)\s*%(?!\s*(?:以上|未満|を超))/) ?? s.match(/希薄化率\s*\(\s*(\d{1,4}(?:\.\d+)?)\s*%/);
    if (pref) return +pref[1];
  }
  // 2回目: 発行済株式総数・総議決権数に対する割合を書いた文の最初の %
  for (const s of sentences) {
    if (!/希薄化/.test(s) || !/発行済株式総数|総議決権/.test(s)) continue;
    const c = [...s.matchAll(/(\d{1,4}(?:\.\d+)?)\s*%(?!\s*(?:以上|未満|を超))/g)].map(m => +m[1]).find(v => v > 0);
    if (c != null) return c;
  }
  return null;
}

const CORP = /株式会社|有限会社|合同会社|合資会社|組合|ファンド|FUND|Fund|Limited|LIMITED|Ltd|LTD|LLC|L\.L\.C|L\.P|LP\b|Inc|INC|Corporation|Corp|Co\.|Partners|PARTNERS|Capital|CAPITAL|Portfolio|Management|Holdings|銀行|信託|証券|財団|社団|機構|Trust|Bank|S\.A|AG\b|GmbH|Pte|PTE/;

/** 割当予定先の名前（「名称X本店の所在地」「氏名X住所」）。個人の名前は出さず "individual" にする */
export function parseAllottees(t: string): string[] {
  const out: string[] = [];
  for (const m of t.matchAll(/(名称|氏名)\s*(.{1,80}?)(?=\s*(?:本店の|主たる事務所|所在地|住所|国籍|代表者|業務執行組合員|\(2\)|\(2）|$))/g)) {
    let name = m[2]
      .replace(/\(2\).*$/, "")
      .replace(/本店$/, "")
      .replace(/\((?:[ァ-ヶー・\s]+|[^)]*商号変更[^)]*)\)/g, "") // 読み仮名・商号変更の注記
      .replace(/^[：:・、,\s]+/, "")
      .replace(/\((?:以下|コード)[^)]*\)/g, "") // 「(以下、「〇〇社」といいます。)」「(コード：9658 …)」
      .replace(/[①-⑳]+$/, "")
      .replace(/^(?:無限責任組合員|業務執行組合員|運営者)\s*/, "")
      .trim();
    // 「代表組合員 〇〇」「代表者 〇〇」は前の組合・会社の代表者（個人）で、別の割当先ではない
    if (/^(?:代表組合員|代表者|代表取締役|職務執行者)/.test(name)) continue;
    if ((name.match(/\)/g) ?? []).length > (name.match(/\(/g) ?? []).length) name = name.replace(/\)\s*$/, "").trim();
    if (!name || /^(及び|及|並びに|等)/.test(name) || name.length < 2) continue;
    if (!CORP.test(name)) name = "individual";
    if (!out.includes(name)) out.push(name);
    if (out.length >= 10) break;
  }
  return out;
}

const EMPTY: Offering = {
  instruments: [], method: null, equityCompensation: false, shares: null, issuePriceYen: null, warrants: null, potentialShares: null,
  grossProceedsYen: null, feesYen: null, netProceedsYen: null, inKind: false, dilutionPct: null, largeAllotment: false, allottees: [], useOfProceeds: null, secondaryOffering: false,
};

export function parseOffering(rows: XbrlRow[], description = ""): Offering {
  const newShares = text(rows, "NewIssuanceOfSharesTextBlock");
  const methodT = texts(rows, /^MethodOfPublicOffering\d*TextBlock$/).join(" ");
  const warrantT = texts(rows, /^TermsOfPublicOfferingNewIssuanceOfNewShareSubscriptionRights\d*TextBlock$/);
  const proceedsT = text(rows, "AmountOfNetProceedsFromNewIssuanceTextBlock");
  const useT = text(rows, "UseOfNetProceedsTextBlock");
  const allotT = text(rows, "InformationAboutPartiesToBeAllottedToTextBlock");
  const termsT = text(rows, "InformationAboutTermsOfIssuanceTextBlock");
  const largeT = text(rows, "InformationAboutLargeVolumeThirdPartyAllotmentTextBlock");
  const secT = text(rows, "ParticularsOfSecondaryDistributionTextBlock");
  const all = [newShares, methodT, useT, proceedsT].join(" ");

  const instruments: Instrument[] = [];
  // 株式交付（買収の対価として株を渡す）は資金調達ではないので対象にしない
  if (/株式交付によ/.test(methodT)) return { ...EMPTY };
  const m = parseMethod(methodT);
  const treasury = /(本|当該)?自己株式(の)?処分/.test(all) && !/新株式の発行|新株の発行|第三者割当増資|による新株式/.test(newShares.slice(0, 400));
  if (m || newShares) instruments.push(treasury ? "treasury_shares" : "new_shares");
  const w = parseWarrants(warrantT);
  if (w) instruments.push("warrants");

  const p = parseProceeds(proceedsT);
  let method: Method | null = m?.method ?? null;
  if (!method && /無償割当/.test(all + warrantT.join(" "))) method = "rights_offering";
  if (!method && allotT && !none(allotT)) method = "third_party_allotment";

  const large = !!largeT && !none(largeT) && !/該当(し|いたし)ません|該当しない/.test(largeT);
  const useClean = useT.replace(/^\s*\(?\d?\)?\s*【手取金の使途】\s*/, "").trim();
  return {
    instruments,
    method,
    equityCompensation: /譲渡制限付株式報酬|株式報酬制度|業績連動型株式報酬|株式交付信託/.test(newShares + useT),
    shares: m?.shares ?? null,
    issuePriceYen: m?.shares && m.amount ? Math.round((m.amount / m.shares) * 100) / 100 : null,
    warrants: w?.warrants ?? null,
    potentialShares: w?.potential ?? null,
    grossProceedsYen: p.gross,
    feesYen: p.fees,
    netProceedsYen: p.net,
    inKind: /現物出資/.test(proceedsT),
    dilutionPct: parseDilution([termsT, largeT]),
    largeAllotment: large,
    allottees: none(allotT) ? [] : parseAllottees(allotT),
    useOfProceeds: useClean ? useClean.slice(0, 300) : null,
    secondaryOffering: !!secT && !none(secT.replace(/^.*?【売出要項】\s*/, "")),
  };
}

/** 対象の書類: 上場会社の有価証券届出書と訂正（新規公開・組織再編成・少額募集は除く） */
export function isEquityOffering(d: { docTypeCode: string; ordinanceCode: string; secCode: string | null; csvFlag: string; withdrawalStatus: string; docDescription: string | null }): boolean {
  if (!(d.docTypeCode === "030" || d.docTypeCode === "040")) return false;
  if (d.ordinanceCode !== "010" || !d.secCode || d.csvFlag !== "1" || d.withdrawalStatus === "1") return false;
  return !/新規公開|組織再編成|少額募集/.test(d.docDescription ?? "");
}
