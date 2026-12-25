/**
 * 17号 US IPO Pipeline の共通部分: SEC EDGAR の提出の一覧（submissions JSON）から登録（333- 番号）ごとの段階を決め、
 * 目論見書の表紙から仮条件・公開価格・株数・市場・銘柄記号などを読む。外には繋がない。
 * 書いてないもの・読み方が2つ以上に割れたものは null。推測で埋めない。
 */

// ---------- 提出の一覧 ----------

export type Filing = { form: string; date: string; accepted: string; file: string; doc: string; acc: string };

export type Submissions = {
  cik: string;
  name: string;
  sic: string | null;
  sicDescription: string | null;
  tickers: string[];
  exchanges: string[];
  state: string | null;
  country: string | null;
  emergingGrowth: boolean;
  /** 新しい順 */
  filings: Filing[];
};

/** data.sec.gov/submissions/CIK##########.json を使う形に直す */
export function readSubmissions(j: any): Submissions {
  const r = j?.filings?.recent ?? {};
  const n = (r.form ?? []).length;
  const filings: Filing[] = [];
  for (let i = 0; i < n; i++) {
    filings.push({
      form: String(r.form[i] ?? ""),
      date: String(r.filingDate[i] ?? ""),
      accepted: String(r.acceptanceDateTime[i] ?? ""),
      file: String(r.fileNumber?.[i] ?? ""),
      doc: String(r.primaryDocument?.[i] ?? ""),
      acc: String(r.accessionNumber[i] ?? ""),
    });
  }
  const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    cik: String(j.cik ?? "").padStart(10, "0"),
    name: s(j.name) ?? "",
    sic: s(j.sic),
    sicDescription: s(j.sicDescription),
    tickers: (j.tickers ?? []).filter(Boolean),
    exchanges: (j.exchanges ?? []).filter(Boolean),
    state: s(j.stateOfIncorporationDescription) ?? s(j.stateOfIncorporation),
    country: s(j.addresses?.business?.stateOrCountryDescription) ?? s(j.addresses?.business?.stateOrCountry),
    emergingGrowth: /emerging growth/i.test(String(j.category ?? "")),
    filings,
  };
}

/** 新規上場の届出の最初の書類 */
export const INITIAL = new Set(["S-1", "F-1"]);
export const AMENDED = new Set(["S-1/A", "F-1/A"]);
/** 値決め後の目論見書。424B3・424B5 は売出しや既に上場した会社の募集に使われるので、値決めとみなさない */
export const PRICED = new Set(["424B4", "424B1"]);
/** この商品が見る書類（新着の見回りで使う） */
export const WATCH = new Set([...INITIAL, ...AMENDED, ...PRICED, "RW", "RW WD", "EFFECT", "8-A12B", "8-A12B/A"]);
/** 届出より前にこれがあれば、既に開示している会社（＝新規上場ではない） */
export const REPORTS = /^(10-K|10-KT|10-K405|10-Q|10-QT|20-F|40-F|8-K|8-K12B|8-K12G3|6-K|N-CSR|N-CSRS|N-1A|N-2|497|485BPOS)(\/A)?$/;

export type EventType =
  | "confidential_submission"
  | "registration_filed"
  | "amended"
  | "exchange_registration"
  | "effective"
  | "priced"
  | "withdrawal_requested"
  | "withdrawal_cancelled";

export type DealEvent = { date: string; accepted: string; form: string; event: EventType; acc: string; doc: string };

export type Registration = {
  file: string;
  form: "S-1" | "F-1";
  filedAt: string;
  confidentialAt: string | null;
  /** 古い順 */
  events: DealEvent[];
  /** 届出の前から開示書類を出している会社の届出（新規上場ではない） */
  alreadyReporting: boolean;
};

const byTime = (a: { accepted: string; date: string }, b: { accepted: string; date: string }) =>
  (a.accepted || a.date).localeCompare(b.accepted || b.date);

/** 登録番号（333-）ごとにまとめる。S-1・F-1 の最初の書類がないもの（S-1MEF など）は登録として数えない */
export function registrations(sub: Submissions): Registration[] {
  const asc = [...sub.filings].sort(byTime);
  const out: Registration[] = [];
  let prevStart = "";
  for (const f of asc) {
    if (!INITIAL.has(f.form) || !f.file || out.some(r => r.file === f.file)) continue;
    const start = f.accepted || f.date;
    const events: DealEvent[] = [];
    const push = (x: Filing, event: EventType) => events.push({ date: x.date, accepted: x.accepted, form: x.form, event, acc: x.acc, doc: x.doc });
    const drs = asc.find(x => x.form === "DRS" && (x.accepted || x.date) < start && (x.accepted || x.date) > prevStart);
    if (drs) push(drs, "confidential_submission");
    const next = asc.find(x => INITIAL.has(x.form) && x.file !== f.file && (x.accepted || x.date) > start);
    for (const x of asc) {
      const t = x.accepted || x.date;
      if (x.file === f.file) {
        if (INITIAL.has(x.form)) push(x, x.acc === f.acc ? "registration_filed" : "amended");
        else if (AMENDED.has(x.form)) push(x, "amended");
        else if (x.form === "EFFECT") push(x, "effective");
        else if (PRICED.has(x.form)) push(x, "priced");
        else if (x.form === "RW") push(x, "withdrawal_requested");
        else if (x.form === "RW WD") push(x, "withdrawal_cancelled");
      } else if (x.form === "8-A12B" && t >= start && (!next || t < (next.accepted || next.date))) {
        push(x, "exchange_registration");
      }
    }
    // 上場の登録（8-A12B）は、この届出の書類から120日以内のものだけ。止まった届出のあとに別の手続き（Regulation A など）で上場した会社がある
    const own = events.filter(e => e.event !== "exchange_registration").map(e => Date.parse(`${e.date}T00:00:00Z`));
    const near = events.filter(e => e.event !== "exchange_registration" || own.some(d => Math.abs(Date.parse(`${e.date}T00:00:00Z`) - d) <= 120 * 86_400_000));
    events.splice(0, events.length, ...near);
    events.sort(byTime);
    // 値決めの後の訂正・効力発生・別の目論見書（売出しの更新など）はこの新規上場の出来事ではない
    const firstPriced = events.findIndex(e => e.event === "priced");
    const kept = firstPriced < 0 ? events : events.filter((e, i) => i <= firstPriced || e.event === "exchange_registration");
    out.push({
      file: f.file,
      form: f.form as "S-1" | "F-1",
      filedAt: f.date,
      confidentialAt: drs?.date ?? null,
      events: kept,
      alreadyReporting: asc.some(x => REPORTS.test(x.form) && (x.accepted || x.date) < start),
    });
    prevStart = start;
  }
  return out;
}

export type Stage = "filed" | "price_range" | "effective" | "priced" | "withdrawn";
export const STAGES: Stage[] = ["filed", "price_range", "effective", "priced", "withdrawn"];

/** 段階。取り下げの取り消し（RW WD）があれば取り下げとみなさない。値決めの後の書類で段階は戻らない */
export function stageOf(r: Registration, hasPriceTerms: boolean): Stage {
  if (r.events.some(e => e.event === "priced")) return "priced";
  const w = r.events.filter(e => e.event === "withdrawal_requested" || e.event === "withdrawal_cancelled").at(-1);
  if (w?.event === "withdrawal_requested") return "withdrawn";
  if (r.events.some(e => e.event === "effective")) return "effective";
  return hasPriceTerms ? "price_range" : "filed";
}

// ---------- 書類の本文 ----------

const NAMED: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", ndash: "–", mdash: "—", bull: "•", reg: "®", trade: "™", copy: "©", emsp: " ", ensp: " ", thinsp: " ", sect: "§", para: "¶", middot: "·", dagger: "†", deg: "°", euro: "€", pound: "£", yen: "¥", shy: "", zwj: "", zwnj: "" };

const MARKS: Record<string, string> = { grave: "\u0300", acute: "\u0301", circ: "\u0302", tilde: "\u0303", uml: "\u0308", ring: "\u030a", cedil: "\u0327", caron: "\u030c" };
/** &eacute; のような、印の付いた文字 */
function accent(n: string): string | null {
  const m = /^([a-z])(grave|acute|circ|tilde|uml|ring|cedil|caron)$/i.exec(n);
  return m ? (m[1] + MARKS[m[2].toLowerCase()]).normalize("NFC") : null;
}

/** HTML を行のある文章に。表の1行は1行、欄の間は " | " */
export function htmlToText(html: string): string {
  return html
    .replace(/<ix:header[\s\S]*?<\/ix:header>/gi, " ")
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<(br|hr|\/p|\/div|\/tr|\/h[1-6]|\/li|\/title)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>?/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => cp(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => cp(+d))
    .replace(/&([a-z]+);/gi, (m, n) => NAMED[n.toLowerCase()] ?? accent(n) ?? m)
    .replace(/[\u00a0\u2002-\u200b\u202f]/g, " ")
    .split("\n")
    .map(l => l.replace(/(\s*\|\s*)+/g, " | ").replace(/\s+/g, " ").replace(/^[\s|]+|[\s|]+$/g, ""))
    .filter(Boolean)
    .join("\n");
}
function cp(n: number): string {
  if (n === 145 || n === 146) return "’";
  if (n === 147) return "“";
  if (n === 148) return "”";
  if (n === 150 || n === 151) return "–";
  try {
    return String.fromCodePoint(n);
  } catch {
    return " ";
  }
}

/**
 * 目論見書の表紙。届出は「Subject to Completion」から、値決め後の目論見書（final）は書類の最初から、目次か要約の前まで。
 * 長さの上限はふつう16,000字、SPAC は表紙に報酬と希薄化の表が入り長いので45,000字
 */
export function coverOf(text: string, final = false): string | null {
  // 冒頭の「説明」に同じ語が出ることがあるので、日付のある Subject to Completion を先に探す
  const m =
    /subject\s+to\s+completion\W{0,6}(?:preliminary\s+prospectus\W{0,4})?dated?\b/i.exec(text) ??
    /preliminary\s+prospectus\W{0,6}(?:\(?subject\s+to\s+completion\)?\W{0,6})?dated?\b/i.exec(text) ??
    // 別紙だけの訂正（Part II）にも「filed pursuant to Rule 424」はあるので、それは目印にしない
    /information\s+(?:contained\s+)?in\s+this\s+(?:preliminary\s+)?prospectus\s+is\s+not\s+complete/i.exec(text) ??
    /(?:^|\n|\|)\s*subject\s+to\s+completion/i.exec(text) ??
    /(?:^|\n)(?:preliminary\s+)?prospectus\s*\n/i.exec(text.slice(0, 20_000));
  if (!m && !(final && /prospectus/i.test(text.slice(0, 20_000)))) return null;
  // 「Subject to Completion」の行が表紙の題名より後ろに来る書類もあるので少し手前から
  let from = final ? 0 : Math.max(0, m!.index - 300);
  // 表紙の最後にこの行を置く小さな会社もある（すぐ後ろが目次）。そのときは手前の題名「PROSPECTUS」までさかのぼる
  if (!final && /^[^]{0,220}?\n\s*table\s+of\s+contents/i.test(text.slice(m!.index, m!.index + 300))) {
    const back = text.slice(Math.max(0, m!.index - 12_000), m!.index);
    const title = [...back.matchAll(/(?:^|\n)(?:preliminary\s+)?prospectus\s*(?=\n)/gi)].at(-1);
    from = Math.max(0, m!.index - (title ? back.length - title.index! : 5000));
  }
  const max = /blank\s+check\s+company/i.test(text.slice(from, from + 9000)) ? 45_000 : 16_000;
  const body = text.slice(from, from + max);
  const head = Math.min(body.length, Math.max(600, final ? 0 : m!.index - from + 10));
  const end = body.slice(head).search(/\n(table of contents\s*\n(?:page|prospectus summary|about this prospectus|summary)|prospectus summary|about this prospectus)\b/i);
  return end >= 0 ? body.slice(0, head + end) : body;
}

const num = (s: string) => {
  const v = Number(s.replace(/[,\s]/g, ""));
  return Number.isFinite(v) ? v : null;
};
const flat = (s: string) => s.replace(/\s*\n\s*/g, " ").replace(/\s\|\s/g, " ").replace(/\s+/g, " ");
/** "US$[4.00]" のような仮の括弧も読む */
const USD = String.raw`(?:US|U\.S\.)?\s?\$\s?\[?\s?(\d{1,4}(?:,\d{3})*(?:\.\d{1,4})?)\s?\]?`;
const SEC_UNIT = String.raw`(?:(?:Class\s+[A-Z]\s+)?(?:common|ordinary)\s+shares?|(?:offered\s+)?shares?|units?|ADSs?|American\s+Depositary\s+Shares?)`;
const uniq = <T,>(a: T[]) => [...new Set(a)];

export type PriceTerms =
  | { status: "not_set" }
  | { status: "range"; low: number; high: number }
  | { status: "expected"; price: number }
  | { status: "final"; price: number }
  /** 価格の記載はあるが、読み方が割れた */
  | { status: "unclear" };

/** 表紙の1株（1ユニット・1ADS）の値段。final は値決め後の目論見書のとき */
export function readPrice(cover: string, final: boolean): { terms: PriceTerms; evidence: string | null } {
  const t = flat(cover);
  // 前後の語の途中で切れないように、半端な端の語は落とす
  const around = (i: number, len: number) => `${i > 60 ? t.slice(i - 60, i).replace(/^\S*\s/, "") : t.slice(0, i)}${t.slice(i, i + len)}${t.slice(i + len, i + len + 40).replace(/\s\S*$/, "")}`.trim();
  const hits = (re: RegExp) => [...t.matchAll(re)];
  if (!final) {
    const range = hits(new RegExp(String.raw`(?:between\s+${USD}\s*(?:per\s+${SEC_UNIT}\s*)?and|${USD}\s*(?:per\s+${SEC_UNIT}\s*)?(?:to|-|–|—))\s*${USD}(\s*(?:per|for\s+each|a)\s+${SEC_UNIT})?`, "gi"))
      // 「per share」がないときは、すぐ前が offering price のものだけ
      .filter(m => m[4] || /offering\s+price[^.$]{0,80}$/i.test(t.slice(Math.max(0, m.index! - 120), m.index!))).filter(m => /price/i.test(t.slice(Math.max(0, m.index! - 260), m.index! + 20)));
    const pairs = uniq(range.map(m => `${num(m[1] ?? m[2])}-${num(m[3])}`));
    if (pairs.length === 1) {
      const [low, high] = pairs[0].split("-").map(Number);
      if (low > 0 && high > low && high / low <= 4) return { terms: { status: "range", low, high }, evidence: around(range[0].index!, range[0][0].length) };
      if (low === high && low > 0) return { terms: { status: "expected", price: low }, evidence: around(range[0].index!, range[0][0].length) };
      return { terms: { status: "unclear" }, evidence: null };
    }
    if (pairs.length > 1) return { terms: { status: "unclear" }, evidence: null };
  }
  const unit = String.raw`\s*(?:per|for\s+each|a)\s+${SEC_UNIT}`;
  const near = (m: RegExpMatchArray) => new RegExp(String.raw`per\s+${SEC_UNIT}|each\s+unit`, "i").test(t.slice(Math.max(0, m.index! - 40), m.index! + m[0].length + 25));
  // 公開価格だと書いてある文。値引き・手数料の額（"less a concession of $0.42"）は外す
  const strong = hits(new RegExp(String.raw`(?:offering\s+price|price\s+to\s+(?:the\s+)?public|has\s+a\s+price|estimated\s+price)(?:\s+(?!between)[^.$|]{0,110}?)?\s*${USD}(?:${unit})?`, "gi"))
    .filter(near)
    .filter(m => !/less|discount|concession|below|in\s+excess|warrant|exercis/i.test(m[0].slice(0, m[0].search(/\$/))));
  // 「at a price of $X per share」だけの文は、私募・行使価格・買収の値段にも使われるので、公開価格の文がないときだけ、そうでない前後のものを使う
  const weak = hits(new RegExp(String.raw`at\s+a\s+(?:fixed\s+)?price\s+of\s+${USD}${unit}`, "gi")).filter(
    m => !/warrant|exercis|private|placement|founder|sponsor|loan|merger|acquisition|consideration|accredited|class\s+b|option|convert|previous|issued/i.test(t.slice(Math.max(0, m.index! - 200), m.index! + m[0].length + 60)),
  );
  const sentence = strong.length ? strong : weak;
  const table = hits(new RegExp(String.raw`(?:public\s+offering\s+price|offering\s+price|price\s+to\s+(?:the\s+)?public)[^$]{0,40}${USD}\s*(?:US|U\.S\.)?\$\s?([\d,]{6,})`, "gi"));
  const prices = uniq([...sentence, ...table].map(m => num(m[1])).filter((v): v is number => v !== null && v > 0 && v < 5000));
  const first = [...sentence, ...table][0];
  if (prices.length === 1) return { terms: { status: final ? "final" : "expected", price: prices[0] }, evidence: around(first.index!, first[0].length) };
  // 表の値段（1株と合計が並ぶ）が1つに決まれば、文の中の別の数字（引受会社の手数料など）より表を取る
  const tp = uniq(table.map(m => num(m[1])));
  if (final && tp.length === 1 && tp[0]) return { terms: { status: "final", price: tp[0] }, evidence: around(table[0].index!, table[0][0].length) };
  if (prices.length > 1) return { terms: { status: "unclear" }, evidence: null };
  // 題名の下に「$23.00 per share」とだけ書く表紙
  const line = final ? uniq([...cover.slice(0, 3000).matchAll(new RegExp(String.raw`(?:^|\n)${USD}${unit}\s*(?=\n|$)`, "gi"))].map(m => num(m[1]))) : [];
  if (line.length === 1 && line[0]) return { terms: { status: "final", price: line[0] }, evidence: null };
  return { terms: { status: "not_set" }, evidence: null };
}

/** 表紙で公開価格が読めない目論見書だけ: 本文の「initial public offering price of $X per share」が1通りならそれ */
export function finalPriceInBody(text: string): number | null {
  const v = uniq([...flat(text).matchAll(new RegExp(String.raw`(?<!assumed\s)(?:initial\s+)?public\s+offering\s+price\s+(?:of|is)\s+${USD}\s*per\s+${SEC_UNIT}`, "gi"))].map(m => num(m[1])));
  return v.length === 1 && v[0] ? v[0] : null;
}

export type Security = "common_shares" | "ordinary_shares" | "ads" | "units" | "shares";
export type Size = { security: Security | null; total: number | null; byCompany: number | null; byHolders: number | null; overallotment: number | null };

const securityOf = (s: string): Security =>
  /units?/i.test(s) ? "units" : /ADS|American\s+Depositary/i.test(s) ? "ads" : /ordinary/i.test(s) ? "ordinary_shares" : /common/i.test(s) ? "common_shares" : "shares";

/** 表紙の株数。題名（5,000,000 Shares）と文（We are offering …）が食い違えば total は null */
export function readSize(raw: string): Size {
  const cover = raw.replace(/\[[\s_]*(\d{1,3}(?:,\d{3})+)[\s_]*\]/g, "$1"); // 仮の括弧 [5,000,000]
  const t = flat(cover);
  const N = String.raw`(\d{1,3}(?:,\d{3})+)`;
  const KIND = String.raw`((?:additional\s+)?(?:units|ADSs|American\s+Depositary\s+Shares|(?:shares\s+of\s+)?(?:our\s+|its\s+)?(?:Class\s+[A-Z]\s+)?(?:common|ordinary)\s+(?:shares|stock)|(?:of\s+our\s+)?(?:Class\s+[A-Z]\s+)?shares))`;
  const BASIS = String.raw`(?:,?\s*on\s+an?\s+[^.,]{0,30}basis,?\s+|\s+)`;
  const one = (re: RegExp) => {
    const all = [...t.matchAll(re)];
    const v = uniq(all.map(m => num(m[1])));
    return v.length === 1 ? { n: v[0]!, kind: all[0][2] ?? "" } : null;
  };
  const title = [...cover.slice(0, 5000).matchAll(new RegExp(String.raw`(?:^|\n)(?:up\s+to\s+)?${N}\s+${KIND}(?:\s+of\s+[^\n]{0,40}|\s+(?:Class\s+[A-Z]\s+)?(?:Common|Ordinary)\s+(?:Stock|Shares))?\s*(?=\n|$)`, "gi"))]
    // 本文の「Common stock offered by us」の次の行の株数は題名ではない
    .filter(m => !/\boffered\s+by\b[^\n]*$/i.test(cover.slice(Math.max(0, m.index! - 120), m.index!)))[0];
  const ads = (k: string) => securityOf(k) === "ads";
  const holders = one(new RegExp(String.raw`selling\s+(?:stock|share|security)holders?(?:(?!\bwe\s+are\b)[^.]){0,120}?(?:offering|selling|sell)${BASIS}(?:an\s+additional\s+|up\s+to\s+|an\s+aggregate\s+of\s+)?${N}\s+${KIND}`, "gi"));
  const company = one(new RegExp(String.raw`(?:we\s+are|the\s+company\s+is|(?<!holders?\s)(?:Inc\.|Corp\.|Corporation|Ltd\.?|Limited|plc|N\.V\.|S\.A\.|LLC|Company)\s+is)\s+(?:offering|selling)${BASIS}(?:up\s+to\s+|an\s+aggregate\s+of\s+)?${N}\s+${KIND}`, "gi"));
  const ipoOf = one(new RegExp(String.raw`(?:initial\s+public\s+offering|public\s+offering|offering)\s+(?:on\s+a\s+[^.]{0,40}basis\s+)?of\s+(?:up\s+to\s+|an\s+aggregate\s+of\s+)?${N}\s+${KIND}`, "gi"));
  const over = [...t.matchAll(new RegExp(String.raw`(?:option|right)[^.]{0,220}?(?:purchase|buy|acquire)\s+(?:up\s+to\s+)?(?:an\s+additional\s+|an\s+aggregate\s+of\s+|up\s+to\s+)*${N}\s+${KIND}`, "gi"))]
    // 役員への新株予約権（"a 10-year option to acquire 10,000 shares"）は追加の売出しではない
    .filter(m => /underwrit|over-?\s?allot|representative|\b\d{2}[-\s]days?\b/i.test(t.slice(Math.max(0, m.index! - 160), m.index! + m[0].length + 160)) && !/director|officer|employee|\d+-year/i.test(t.slice(Math.max(0, m.index! - 60), m.index! + m[0].length)))
    .map(m => num(m[1]));
  const sum = company && holders ? company.n + holders.n : null;
  // 題名が元の株の数（"17,790,000 Common Shares Represented by American Depositary Shares"）で、売るのは ADS のとき、株数は ADS の数
  const underlying = !!title && !ads(title[0]) && !!company && ads(company.kind);
  // 題名が会社の分だけで、株主の分が別の行・文にあるときは、合わせた数を取る
  const companyOnly = !!title && sum !== null && num(title[1]) === company!.n;
  const cands = uniq([title && !underlying && !companyOnly ? num(title[1]) : null, sum ?? (holders ? null : company?.n ?? null), sum || holders ? null : ipoOf?.n ?? null].filter((v): v is number => v !== null));
  const sellersLine = new RegExp(String.raw`(?:^|\n)${N}\s+${KIND}[^\n]{0,60}\bby\s+(?:the\s+|our\s+)?selling\s+(?:stock|share|security)holder`, "i").test(cover.slice(0, 5000));
  const total = cands.length === 1 && !(sellersLine && !holders && company) ? cands[0] : null;
  const kinds = [title && !underlying ? title[0] : "", company?.kind ?? "", ipoOf?.kind ?? ""].filter(Boolean);
  const overV = uniq(over).filter(v => total === null || v! < total);
  return {
    security: kinds.length ? (kinds.map(securityOf).find(k => k !== "shares") ?? "shares") : null,
    total,
    byCompany: company?.n ?? (total !== null && !holders && !/selling\s+(?:stock|share|security)holder/i.test(t) ? total : null),
    byHolders: holders?.n ?? null,
    overallotment: overV.length === 1 ? overV[0] : null,
  };
}

export const EXCHANGES = ["Nasdaq", "NYSE", "NYSE American", "NYSE Arca", "NYSE Texas", "Cboe", "Texas Stock Exchange"] as const;
export type Listing = { exchange: (typeof EXCHANGES)[number] | null; tier: string | null; symbol: string | null; approved: boolean };

const NOT_SYMBOL = new Set(["NYSE", "THE", "AND", "OR", "OTC", "TSX", "TSXV", "ASX", "AIM", "LSE", "CSE", "FSE"]);
/** 上場を申請した市場と銘柄記号（表紙の「list」「symbol」のある文だけを見る） */
export function readListing(cover: string): Listing {
  const t = flat(cover);
  const sents = t.split(/(?<=[a-z”"’)\]]\.|\.[”"])\s+(?=[A-Z“])/).filter(s => /\blist(?:ed|ing)?\b|\bquot(?:ed|ation)\b|\bsymbols?\b/i.test(s) && !/listed below/i.test(s));
  const out: Listing = { exchange: null, tier: null, symbol: null, approved: false };
  for (const s of sents) {
    if (!out.exchange) {
      const tier = /Nasdaq\s+(Global\s+Select|Global|Capital)\s+Market/i.exec(s);
      if (tier) {
        out.exchange = "Nasdaq";
        out.tier = `Nasdaq ${tier[1].replace(/\s+/g, " ").replace(/\b\w/g, c => c.toUpperCase())} Market`;
      } else if (/(?:New\s+York\s+Stock\s+Exchange|NYSE),?\s*(?:or\s+(?:the\s+)?NYSE,?\s*)?American|American\s+tier|NYSE\s+MKT/i.test(s)) out.exchange = "NYSE American";
      else if (/NYSE\s+Arca/i.test(s)) out.exchange = "NYSE Arca";
      else if (/NYSE\s+Texas/i.test(s)) out.exchange = "NYSE Texas";
      else if (/New\s+York\s+Stock\s+Exchange|\bNYSE\b/i.test(s)) out.exchange = "NYSE";
      else if (/Texas\s+Stock\s+Exchange|\bTXSE\b/i.test(s)) out.exchange = "Texas Stock Exchange";
      else if (/Cboe/i.test(s)) out.exchange = "Cboe";
      else if (/Nasdaq/i.test(s)) out.exchange = "Nasdaq";
    }
    if (!out.symbol) {
      const m = /symbols?\s*:?\s*[“"‘']\s*\[?([A-Z]{1,5}(?:[.\/][A-Z]{1,2})?)\]?\s*[,.]?\s*[”"’']/.exec(s) ??
        // 引用符のない書き方（"under the symbol IPHXU,"）
        /symbols?\s+([A-Z]{3,5}(?:[.\/][A-Z]{1,2})?)(?![A-Za-z])/.exec(s);
      if (m && !NOT_SYMBOL.has(m[1])) out.symbol = m[1];
    }
    if (out.exchange && !out.approved && /(?:has|have)\s+been\s+(?:approved|authorized|cleared)|approved\s+(?:for\s+listing|to\s+list)/i.test(s)) out.approved = true;
  }
  return out;
}

/** 表紙に市場も記号も書かない目論見書だけ: 本文で市場と記号が同じ文にあり、市場が1通りならそれ（最初に出る記号） */
export function listingInBody(text: string): Listing | null {
  const found: Listing[] = [];
  for (const line of text.split("\n")) {
    if (!/symbols?/i.test(line) || !/Nasdaq|NYSE|New\s+York\s+Stock|Cboe|Texas\s+Stock/i.test(line)) continue;
    for (const s of line.split(/(?<=[a-z”"’)\]]\.|\.[”"])\s+(?=[A-Z“])/)) {
      const l = readListing(s);
      if (l.exchange && l.symbol) found.push(l);
    }
  }
  return found.length && uniq(found.map(l => l.exchange)).length === 1 ? found[0] : null;
}

/** 表紙で株数が読めない目論見書だけ: 本文の「The Offering」の表の「… offered by us」と「… offered by the selling stockholders」。書き方が割れたら null */
export function sizeInBody(text: string): Pick<Size, "security" | "total" | "byCompany" | "byHolders"> | null {
  const N = String.raw`(\d{1,3}(?:,\d{3})+)\s+((?:shares|ADSs|units|American\s+Depositary\s+Shares))\b`;
  const lines = text.split("\n");
  const pick = (who: string): { n: number; kind: string } | null => {
    const re = new RegExp(String.raw`^(?:Class\s+[A-Z]\s+)?(?:common\s+stock|(?:common|ordinary)\s+shares|shares|ADSs|units|securities)\s+(?:to\s+be\s+)?(?:(?:offered|being\s+offered|sold)\s+by\s+)?${who}\b[^|]{0,60}\|?\s*(?:${N})?`, "i");
    const v: { n: number; kind: string }[] = [];
    lines.forEach((l, i) => {
      const m = re.exec(l);
      if (!m) return;
      const x = m[1] ? m : l.length < 120 ? new RegExp(`^${N}`, "i").exec(lines[i + 1] ?? "") : null;
      if (x) v.push({ n: num(x[1])!, kind: x[2] });
    });
    return v.length && uniq(v.map(a => a.n)).length === 1 ? v[0] : null;
  };
  const us = pick("(?:us|we\\s+are\\s+offering|the\\s+company|(?!the\\s|our\\s|selling)[A-Z][^|]{2,40}?(?:Inc\\.?|Corp\\.?|Ltd\\.?|plc))");
  const holders = pick("(?:the\\s+|our\\s+)?selling\\s+(?:stock|share|security)holders?");
  // 株主も売ると書いてあるのに株主の分が読めないときは、合計が分からない
  if (!us || (!holders && /offered\s+by\s+(?:the\s+)?selling\s+(?:stock|share|security)holders?/i.test(text))) return null;
  return { security: securityOf(us.kind), total: us.n + (holders?.n ?? 0), byCompany: us.n, byHolders: holders?.n ?? null };
}

export type Kind = "ipo" | "spac" | "direct_listing" | "unlisted" | "follow_on" | "resale" | "fund" | "other";
/** 店に出す種類。残りは数だけ */
export const SHOWN: Kind[] = ["ipo", "spac", "direct_listing", "unlisted"];

/**
 * 表紙から種類を決める。S-1・F-1 は新規上場以外（売出しの登録・追加の公募・投資商品）にも使われるため。
 * ipo は「新規公開（initial public offering）」か「これまで市場がない」と書いてあり、米国の取引所に上場を申請しているものだけ。
 */
export function classify(cover: string, sub: Pick<Submissions, "sic" | "name">, listing: Listing): Kind {
  const t = flat(cover);
  const head = t.slice(0, 9000);
  if (sub.sic === "6770" || /blank\s+check\s+company/i.test(head)) return /trust\s+account|business\s+combination/i.test(t) ? "spac" : "other"; // 株だけを売る SPAC もあるのでユニットは条件にしない
  if (sub.sic === "6221" || (/net\s+asset\s+value|\bNAV\b/.test(t) && /authorized\s+participants?|baskets?|creation\s+units?|the\s+(?:trust|fund)\b/i.test(t)) || /\b(?:annuity|annuities|index-linked)\b/i.test(head)) return "fund";
  if (/\brights\s+offering\b/i.test(head) && /\bsubscription\s+rights?\b/i.test(head)) return "other"; // 株主に買う権利を配る募集
  if (/\bnotes\s+due\b|aggregate\s+principal\s+amount/i.test(head) && !/initial\s+public\s+offering/i.test(t)) return "other";
  const noMarket = /not\s+(?:currently\s+)?traded\s+on\s+any|(?:there\s+(?:has\s+been|is|was)|has\s+(?:not\s+)?been)\s+(?:currently\s+|presently\s+)?no\s+(?:established\s+|active\s+|prior\s+)?(?:public\s+)?(?:trading\s+)?market|not\s+(?:currently\s+)?(?:been\s+)?(?:any\s+)?(?:a\s+)?public\s+(?:trading\s+)?market|\bno\s+(?:established\s+|active\s+|prior\s+|current\s+)?(?:public|trading)\s+(?:trading\s+)?market/i.test(t);
  const direct = (/direct\s+listing/i.test(t) || (/unlike\s+an\s+initial\s+public\s+offering/i.test(t) && listing.exchange)) && /registered\s+(?:stock|share|security)holders|selling\s+(?:stock|share|security)holders/i.test(t) && !/underwrit(?:ers?|ing)\s+(?:discounts?|have\s+agreed|are\s+offering)/i.test(t);
  if (direct) return "direct_listing";
  const offering = /\bwe\s+are\s+(?:offering|selling)\b/i.test(t);
  // 株主の売出しだけを登録した目論見書
  if (!offering && /prospectus\s+relates\s+to\s+the\s+(?:offer\s+and\s+)?(?:re)?sale[^.]{0,160}\bselling\s+(?:stock|share|security)holders?/i.test(head)) return "resale";
  const traded = /admitted\s+to\s+trading\s+on|\bcurrently\s+trades?\s+(?:on|under)|(?:last|closing)\s+(?:reported\s+)?(?:sales?|sale|bid|trading)\s+price|(?:is|are)\s+(?:currently\s+|presently\s+)?(?:listed|traded|quoted)\s+(?:for\s+trading\s+)?(?:on|under)/i.test(t);
  const ipoWords = /\binitial\s+public\s+offering\b/i.test(t.replace(/(?:completion|closing|consummation|following|after|since)\s+(?:of\s+)?(?:our|the|its)\s+initial\s+public\s+offering/gi, " "));
  const resale = /selling\s+(?:stock|share|security)holders?|resale\s+(?:stock|share)holders?/i.test(t) && /\bresale\b|may\s+(?:offer|sell|resell)|from\s+time\s+to\s+time/i.test(t);
  // 国外（豪州・カナダなど）では取引されていて、米国では初めて公募・上場する会社は ipo
  const tradedInUs = /(?:is|are)\s+(?:currently\s+|presently\s+)?(?:listed|traded|quoted)\s+(?:for\s+trading\s+)?(?:on|under)\s+(?:the\s+|The\s+)?(?:Nasdaq|NYSE|New\s+York|Cboe)/i.test(t) ||
    /\btrades?\s+(?:on|under)\s+(?:the\s+)?(?:Nasdaq|NYSE|New\s+York|Cboe)/i.test(t) || /(?:last|closing)\s+(?:reported\s+)?(?:closing|sales?|bid|trading)\s+price[^.]{0,120}(?:Nasdaq|NYSE|New\s+York\s+Stock)/i.test(t);
  const firstUs = offering && !/\bOTC/.test(t) && /(?:apply|applied|application)\b[^.]{0,80}\blist|approved\s+(?:for\s+listing|to\s+list)/i.test(t);
  if (traded && !noMarket && !tradedInUs && (ipoWords || firstUs) && listing.exchange) return "ipo";
  if (traded && !noMarket) return resale && !/we\s+are\s+offering/i.test(t) ? "resale" : "follow_on";
  if (resale && !ipoWords && !/we\s+are\s+(?:offering|selling)/i.test(t)) return "resale";
  if (!ipoWords && !noMarket) return !listing.exchange && /self-underwritten|best[-\s]efforts/i.test(t) && /\bis\s+offering\b|\bwe\s+are\s+offering\b/i.test(t) ? "unlisted" : "other";
  return listing.exchange ? "ipo" : "unlisted";
}

const MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December";
const DATE_RE = new RegExp(String.raw`(${MONTHS})\s+(\d{1,2}),?\s+(20\d{2})`, "i");
const isoDate = (s: string): string | null => {
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const mo = MONTHS.split("|").findIndex(x => x.toLowerCase() === m[1].toLowerCase()) + 1;
  const d = +m[2];
  return d >= 1 && d <= 31 ? `${m[3]}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
};

/** 値決め後の目論見書の日付（値決めの日）と、株の受け渡し予定日 */
export function readDates(cover: string): { prospectusDate: string | null; deliveryDate: string | null } {
  const t = flat(cover);
  const p = [...t.matchAll(new RegExp(String.raw`(?:prospectus\s+(?:is\s+)?dated|date\s+of\s+this\s+prospectus\s+is)\s*:?\s*((?:${MONTHS})\s+\d{1,2},?\s+20\d{2})`, "gi"))].map(m => isoDate(m[1]));
  const d = [...t.matchAll(new RegExp(String.raw`(?:deliver|delivery|settle)[^.]{0,220}?(?:on\s+or\s+about|on)\s+((?:${MONTHS})\s+\d{1,2},?\s+20\d{2})`, "gi"))].map(m => isoDate(m[1]));
  const one = (a: (string | null)[]) => (uniq(a).length === 1 ? a[0] : null);
  let prospectusDate = one(p);
  if (!prospectusDate) {
    // 表紙の最後の行が日付だけの書類（"September 24, 2026"）
    const last = cover.split("\n").filter(l => new RegExp(String.raw`^(?:${MONTHS})\s+\d{1,2},\s+20\d{2}\.?$`, "i").test(l.trim()));
    prospectusDate = uniq(last.map(isoDate)).length === 1 ? isoDate(last[0]) : null;
  }
  return { prospectusDate, deliveryDate: one(d) };
}

const ROLE = /^(?:(?:joint|sole|lead|active|other|passive|co|global|left|senior|bookrunning|book|running|manager|managers|coordinators?|bookrunners?|book-runners?|book-running|co-managers?|co-lead|joint-lead|leads?|runners?|co-underwriters?|representatives?|underwriters?|of|the|and|qualified|independent|underwriter|structuring|agents?|placement|advisors?|financial)[\s\-–&,()\/:]*)+$/i;
/** 1つの欄に続けて書かれることがある名前（"J.P. MorganJefferies"）。欄の全体がこれらだけでできているときに分ける */
const BANKS = ["J.P. Morgan", "Jefferies", "Goldman Sachs & Co. LLC", "Morgan Stanley", "BofA Securities", "Citigroup", "Barclays", "UBS Investment Bank", "Deutsche Bank Securities", "RBC Capital Markets", "Wells Fargo Securities", "Leerink Partners", "TD Cowen", "Evercore ISI", "Guggenheim Securities", "Piper Sandler", "Stifel", "William Blair", "Societe Generale", "Mizuho", "Cantor", "BTIG", "Lake Street", "StoneX", "Laidlaw & Company (UK) Ltd."];
function splitBanks(c: string): string[] {
  const out: string[] = [];
  let rest = c;
  while (rest) {
    const b = BANKS.find(x => rest.startsWith(x));
    if (!b) return [c];
    out.push(b);
    rest = rest.slice(b.length).trim();
  }
  return out;
}

/** 表紙の下に並ぶ引受会社（書いてある順）。受け渡しの文から日付の行までの短い行だけ。文は入れない */
export function readUnderwriters(cover: string): string[] {
  const lines = cover.split("\n");
  let i = lines.findIndex(l => /(?:deliver|delivery)\b.*(?:on or about|through the (?:book-entry )?facilities|against payment)/i.test(l));
  if (i < 0) i = lines.findIndex(l => ROLE.test(l.trim()) && /manager|runner|underwriter/i.test(l));
  if (i < 0) return [];
  const out: string[] = [];
  for (const raw of lines.slice(i, i + 60)) {
    const l = raw.trim();
    if (/^(?:the\s+)?(?:date\s+of\s+this\s+)?prospectus\b.*\bdated?\b|^the date of this prospectus/i.test(l) || (DATE_RE.test(l) && l.length < 40 && out.length)) break;
    if (/^table of contents|^prospectus summary/i.test(l)) break;
    for (const cell of l.replace(/Wolfe\s*\|\s*Nomura Alliance/i, "Wolfe Nomura Alliance").split("|").flatMap(x => splitBanks(x.trim()))) {
      const c = cell.trim().replace(/\s+/g, " ").replace(/^\W+|[\s,;*†]+$/g, "");
      if (c.length < 3 || c.length > 60 || ROLE.test(c) || DATE_RE.test(c)) continue;
      if (/^[a-z]/.test(c) || /alphabetical|^pursuant\b|^a\s+(?:division|\w+\s+company)\b|^(?:capital\s+)?markets$/i.test(c)) continue;
      if (!/[A-Za-z]{2}/.test(c) || /\$|%|\d{3,}/.test(c)) continue;
      if (/\b(?:we|our|you|shares?|units?|offering|price|proceeds|expect|deliver|payment|prospectus|purchase|securities act|commission|discounts?|per|total|before|expenses|page|dated?|investing|risk|see|neither|approved|this|subject|completion|preliminary)\b/i.test(c) && !/(?:Securities|Capital|Partners|Markets|LLC|Inc\.?)$/.test(c)) continue;
      if (c.split(" ").length > 8) continue;
      if (!out.includes(c)) out.push(c);
    }
  }
  return out.slice(0, 25);
}

/** 売却を制限する期間（日）。「目論見書の日・募集の終わりから N 日」と lock-up が近くにあるものだけ */
export function readLockup(text: string): number[] {
  const t = flat(text);
  const found: number[] = [];
  const add = (s: string) => {
    for (const m of s.matchAll(/\b(\d{2,3})\s*(?:-|\s)\s*days?\b|\((\d{2,3})\)\s*days?\b/gi)) {
      const v = +(m[1] ?? m[2]);
      if (v >= 60 && v <= 730) found.push(v);
    }
    if (/\bsix\s+months\b/i.test(s)) found.push(180);
  };
  for (const m of t.matchAll(/lock-?\s?up/gi)) add(t.slice(Math.max(0, m.index! - 250), m.index! + 350));
  return uniq(found).sort((a, b) => a - b).slice(0, 6);
}

// ---------- 1通の書類から読んだもの ----------

export type DocFacts = {
  acc: string;
  form: string;
  date: string;
  /** 表紙が見つからない書類は false（他は空） */
  cover: boolean;
  kind: Kind;
  price: PriceTerms;
  priceEvidence: string | null;
  size: Size;
  listing: Listing;
  underwriters: string[];
  lockupDays: number[];
  prospectusDate: string | null;
  deliveryDate: string | null;
};

export function readDoc(html: string, meta: { acc: string; form: string; date: string }, sub: Pick<Submissions, "sic" | "name">): DocFacts {
  return readText(htmlToText(html), meta, sub);
}

export function readText(text: string, meta: { acc: string; form: string; date: string }, sub: Pick<Submissions, "sic" | "name">): DocFacts {
  const final = PRICED.has(meta.form);
  const cover = coverOf(text, final);
  const c = cover ?? "";
  let listing = readListing(c);
  if (final && !listing.exchange && !listing.symbol) listing = listingInBody(text) ?? listing;
  const kind = cover ? classify(c, sub, listing) : "other";
  let price = readPrice(c, final);
  if (final && price.terms.status === "not_set") {
    const p = finalPriceInBody(text);
    if (p !== null) price = { terms: { status: "final", price: p }, evidence: null };
  }
  const size = readSize(c);
  // 題名のページが絵だけの目論見書は、表紙から種類も決まらない（other。種類は1つ前の届出で決まる）
  if (final && size.total === null && size.byCompany === null && (kind === "ipo" || kind === "other")) Object.assign(size, sizeInBody(text) ?? {});
  if (kind === "direct_listing") {
    // 直接上場に公募価格はない。株数は株主の売出し登録分
    price = { terms: { status: "not_set" }, evidence: null };
    size.byCompany = null;
  }
  const dates = final ? readDates(c) : { prospectusDate: null, deliveryDate: null };
  return {
    ...meta,
    cover: cover !== null,
    kind,
    price: price.terms,
    priceEvidence: price.evidence,
    size,
    listing,
    underwriters: cover ? readUnderwriters(c) : [],
    lockupDays: readLockup(text),
    ...dates,
  };
}

// ---------- 1件の案件 ----------

export type Deal = {
  id: string;
  cik: string;
  company: string;
  symbol: string | null;
  exchange: string | null;
  tier: string | null;
  kind: Kind;
  stage: Stage;
  stageDate: string;
  form: "S-1" | "F-1";
  foreignIssuer: boolean;
  confidentialAt: string | null;
  filedAt: string;
  amendments: number;
  exchangeRegisteredAt: string | null;
  effectiveAt: string | null;
  pricedAt: string | null;
  withdrawnAt: string | null;
  deliveryDate: string | null;
  price: {
    status: PriceTerms["status"];
    low: number | null;
    high: number | null;
    expected: number | null;
    final: number | null;
    /** 値決めの値段が最後の仮条件のどこか */
    vsRange: "below" | "bottom" | "within" | "top" | "above" | null;
    /** 仮条件の推移（古い順） */
    history: { date: string; form: string; low: number; high: number }[];
    evidence: string | null;
  };
  shares: Size;
  /** 株数×値段（仮条件のときは真ん中）。公開価格と株数が両方読めたときだけ */
  dealSizeUsd: number | null;
  dealSizeBasis: "final_price" | "range_midpoint" | "expected_price" | null;
  lockupDays: number[];
  underwriters: string[];
  sic: string | null;
  industry: string | null;
  incorporatedIn: string | null;
  basedIn: string | null;
  emergingGrowth: boolean;
  /** final_prospectus は直接上場の最終の目論見書（公募価格はない） */
  events: { date: string; form: string; event: EventType | "final_prospectus"; url: string }[];
  /** 最後の書類の受付時刻（UTC） */
  lastFilingAt: string;
  /** この店の記録が最後に変わった時刻。since はこれと比べる */
  changedAt: string;
  url: string;
};

export const docUrl = (cik: string, acc: string, doc: string) => `https://www.sec.gov/Archives/edgar/data/${+cik}/${acc.replace(/-/g, "")}/${doc}`;
export const indexUrl = (cik: string, acc: string) => `https://www.sec.gov/Archives/edgar/data/${+cik}/${acc.replace(/-/g, "")}/${acc}-index.htm`;

export function vsRange(final: number, low: number, high: number): Deal["price"]["vsRange"] {
  if (final < low) return "below";
  if (final > high) return "above";
  if (final === low) return "bottom";
  if (final === high) return "top";
  return "within";
}

/** この登録で読むべき書類（新しい順）: 値決め後の目論見書の最後の1通と、届出・訂正 */
export function docsToRead(r: Registration): DealEvent[] {
  const priced = r.events.filter(e => e.event === "priced").at(-1);
  const regs = r.events.filter(e => e.event === "registration_filed" || e.event === "amended").reverse();
  return [...(priced ? [priced] : []), ...regs];
}

/**
 * 読んだ書類から1件にまとめる。docs は acc → 読んだもの。
 * 種類・市場・株数などは新しい書類を優先し、そこに無い項目だけ1つ前の届出で補う（株数と値段は補わない）。
 */
export function buildDeal(sub: Submissions, r: Registration, docs: Record<string, DocFacts>, changedAt: string): Deal | null {
  const order = docsToRead(r).map(e => docs[e.acc]).filter((d): d is DocFacts => !!d && d.cover);
  if (!order.length) return null;
  const top = order[0];
  const regDocs = order.filter(d => !PRICED.has(d.form));
  const final = PRICED.has(top.form) ? top : null;
  const latestReg = regDocs[0] ?? null;
  // 種類はいちばん新しい書類で決める（途中で上場をやめて自社での小さな公募に変える会社がある）。表紙から決めきれないときだけ1つ前
  const kind = (order.find(d => d.kind !== "other") ?? top).kind;
  const history = regDocs
    .filter(d => d.price.status === "range")
    .reverse()
    .map(d => ({ date: d.date, form: d.form, low: (d.price as { low: number }).low, high: (d.price as { high: number }).high }))
    .filter((h, i, a) => i === 0 || h.low !== a[i - 1].low || h.high !== a[i - 1].high);
  const lp = latestReg?.price ?? { status: "not_set" as const };
  const range = lp.status === "range" ? lp : null;
  const shown: PriceTerms = final ? final.price : lp;
  const finalPrice = final?.price.status === "final" ? final.price.price : null;
  const expected = lp.status === "expected" ? lp.price : null;
  // 直接上場は公募価格を決めない。最終の目論見書（424B4）が出ても priced ではなく effective（届出の効力が出て、上場できる段階）
  const filedStage = stageOf(r, !!range || expected !== null);
  const direct = kind === "direct_listing";
  const stage: Stage = direct && filedStage === "priced" ? "effective" : filedStage;
  const size = top.size;
  const basis = finalPrice !== null ? finalPrice : final ? null : range ? (range.low + range.high) / 2 : expected;
  const date = (t: EventType) => r.events.filter(e => e.event === t).at(-1)?.date ?? null;
  const rangeAt = regDocs.filter(d => d.price.status === "range" || d.price.status === "expected").at(-1)?.date ?? null;
  // 取引所のない公募に変わった会社に、前の届出の市場・記号を付けない
  const same = order.filter(d => d.kind === kind || d.kind === "other");
  const pick = <T,>(f: (d: DocFacts) => T | null): T | null => {
    for (const d of same) {
      const v = f(d);
      if (v !== null && !(Array.isArray(v) && !v.length)) return v;
    }
    return null;
  };
  const listed = same.find(d => d.listing.exchange)?.listing ?? null;
  const last = r.events.at(-1)!;
  const finalAt = final ? (final.prospectusDate ?? date("priced")) : date("priced");
  const pricedAt = direct ? null : finalAt;
  const withdrawnAt = stage === "withdrawn" ? date("withdrawal_requested") : null;
  const stageDate = { filed: r.filedAt, price_range: rangeAt ?? r.filedAt, effective: date("effective") ?? finalAt, priced: pricedAt, withdrawn: withdrawnAt }[stage] ?? r.filedAt;
  return {
    id: r.file,
    cik: sub.cik,
    company: sub.name,
    symbol: pick(d => d.listing.symbol),
    exchange: listed?.exchange ?? null,
    tier: listed?.tier ?? null,
    kind,
    stage,
    stageDate,
    form: r.form,
    foreignIssuer: r.form === "F-1",
    confidentialAt: r.confidentialAt,
    filedAt: r.filedAt,
    amendments: r.events.filter(e => e.event === "amended").length,
    exchangeRegisteredAt: date("exchange_registration"),
    effectiveAt: date("effective"),
    pricedAt,
    withdrawnAt,
    deliveryDate: final?.deliveryDate ?? null,
    price: {
      status: shown.status,
      low: range?.low ?? null,
      high: range?.high ?? null,
      expected,
      final: finalPrice,
      vsRange: finalPrice !== null && range ? vsRange(finalPrice, range.low, range.high) : null,
      history,
      evidence: top.priceEvidence,
    },
    shares: size,
    dealSizeUsd: basis !== null && size.total !== null ? Math.round(basis * size.total) : null,
    dealSizeBasis: basis !== null && size.total !== null ? (finalPrice !== null ? "final_price" : range ? "range_midpoint" : "expected_price") : null,
    lockupDays: pick(d => d.lockupDays) ?? [],
    underwriters: pick(d => d.underwriters) ?? [],
    sic: sub.sic,
    industry: sub.sicDescription,
    incorporatedIn: sub.state,
    basedIn: sub.country,
    emergingGrowth: sub.emergingGrowth,
    events: r.events.map(e => ({ date: e.date, form: e.form, event: direct && e.event === "priced" ? "final_prospectus" : e.event, url: indexUrl(sub.cik, e.acc) })),
    lastFilingAt: last.accepted || last.date,
    changedAt,
    url: indexUrl(sub.cik, last.acc),
  };
}

// ---------- 枝 us-ipo-data に置く形 ----------

export const SOURCE = "U.S. Securities and Exchange Commission, EDGAR (public filings, free to reuse) — read and structured by AI Agent Shop; not affiliated with or endorsed by the SEC";

export type PipelineMeta = {
  version: 1;
  parser: number;
  generatedAt: string;
  source: string;
  windowDays: number;
  /** まだ読んでいない会社の数（0 なら全部読めている） */
  pending: number;
  /** 種類ごとの件数（店に出さない種類も数だけ） */
  kinds: Record<string, number>;
  /** 届出の前から開示している会社の S-1・F-1（新規上場ではないので外した数） */
  alreadyReporting: number;
};

/** 一覧の1行（会社ごとのファイルには全部を置く） */
export type Brief = Pick<
  Deal,
  "id" | "cik" | "company" | "symbol" | "exchange" | "kind" | "stage" | "stageDate" | "form" | "filedAt" | "industry" | "basedIn" | "dealSizeUsd" | "dealSizeBasis" | "lastFilingAt" | "changedAt" | "url"
> & { price: Omit<Deal["price"], "history" | "evidence">; shares: number | null; overallotment: number | null; security: Security | null; leadUnderwriter: string | null };

export function briefOf(d: Deal): Brief {
  const { history: _h, evidence: _e, ...price } = d.price;
  return {
    id: d.id,
    cik: d.cik,
    company: d.company,
    symbol: d.symbol,
    exchange: d.exchange,
    kind: d.kind,
    stage: d.stage,
    stageDate: d.stageDate,
    form: d.form,
    filedAt: d.filedAt,
    industry: d.industry,
    basedIn: d.basedIn,
    price,
    shares: d.shares.total,
    overallotment: d.shares.overallotment,
    security: d.shares.security,
    dealSizeUsd: d.dealSizeUsd,
    dealSizeBasis: d.dealSizeBasis,
    leadUnderwriter: d.underwriters[0] ?? null,
    lastFilingAt: d.lastFilingAt,
    changedAt: d.changedAt,
    url: d.url,
  };
}
