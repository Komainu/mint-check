/**
 * 17号 US IPO Pipeline のデータ作り（GitHub Actions で1時間ごと）: npx tsx scripts/us-ipo-sync.ts data
 * SEC EDGAR の公開ファイルだけを読む（1秒に5回まで。SEC の上限は1秒10回）。
 *   1. 新着: 書類の新着一覧（getcurrent）と日ごとの索引（daily-index）から、S-1・F-1 などを出した会社を拾う。初回は四半期の索引（full-index）で180日分
 *   2. 会社ごとの提出の一覧（data.sec.gov/submissions）で、登録番号ごとの段階を決める。届出の前から開示している会社は外す
 *   3. 目論見書の表紙から仮条件・公開価格・株数・市場などを読む（読んだ書類は state.json に覚えて二度読まない）
 * 書くもの: meta.json・deals.json（一覧）・c/<CIK>.json（会社ごとの全部）・state.json（同期の記録、店は読まない）
 * SEC は自動の取得に「名前と連絡先」の User-Agent を求めている。環境変数 SEC_USER_AGENT（GitHub の Secret）で渡し、ログには出さない。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AMENDED, briefOf, buildDeal, docsToRead, docUrl, indexUrl, INITIAL, htmlToText, coverOf, PRICED, readDoc, readSubmissions, registrations, REPORTS, SHOWN, SOURCE, WATCH,
  type Deal, type DealEvent, type DocFacts, type PipelineMeta, type Registration, type Submissions,
} from "../lib/products/us-ipo-pipeline/parse";

export const PARSER = 5; // 3〜5: 別紙だけの訂正・直接上場・株主の売出し・株数の読み方と補い。 2: 12/25 に実際の書類807社で確かめて直した（手数料の別紙・SPAC・種類・値決め後の書類）
export const WINDOW_DAYS = 180;
const MAX_COMPANIES = 2000; // 1回に読む会社の数（ふつうは時間の上限が先に来る）
const TIME_BUDGET_MS = 22 * 60_000;
const MAX_DOCS = 7; // 1件で読む書類の数（仮条件の推移をさかのぼる）。別紙だけの訂正は数えない
const MAX_OPEN = 16; // 別紙だけの訂正も含めて、1件で開く書類の数
const MAX_BYTES = 2_500_000; // 1通で読む大きさ（表紙と売却制限の文まで）
const MAX_TRIES = 5;
const DAY = 86_400_000;

type Tracked = { sub: Submissions; docs: Record<string, DocFacts> };
export type State = {
  version: 1;
  parser: number;
  seeded: boolean;
  /** 読み終えた日ごとの索引 */
  days: string[];
  /** 読む順番を待つ会社（CIK）→ 失敗した回数 */
  queue: Record<string, number>;
  /** 新規上場の届出がある会社 */
  tracked: Record<string, Tracked>;
  /** 外した会社: reporting（届出の前から開示）・none（窓の中に登録がない） */
  skipped: Record<string, "reporting" | "none">;
  /** 登録番号 → [中身の印, 変わった時刻] */
  changed: Record<string, [string, string]>;
};
export const emptyState = (): State => ({ version: 1, parser: PARSER, seeded: false, days: [], queue: {}, tracked: {}, skipped: {}, changed: {} });

export type IndexRow = { cik: string; form: string; date: string };

/** master.idx（"CIK|Company Name|Form Type|Date Filed|File Name"）から、見る書類の行だけ */
export function parseMaster(text: string): IndexRow[] {
  const out: IndexRow[] = [];
  for (const line of text.split("\n")) {
    const c = line.split("|");
    if (c.length < 5 || !/^\d+$/.test(c[0]) || !WATCH.has(c[2])) continue;
    const d = c[3].replace(/-/g, "");
    out.push({ cik: c[0].padStart(10, "0"), form: c[2], date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` });
  }
  return out;
}

/** 新着一覧（Atom）の行 */
export function parseCurrent(xml: string): IndexRow[] {
  const out: IndexRow[] = [];
  for (const e of xml.split(/<entry>/).slice(1)) {
    const title = /<title>([\s\S]*?)<\/title>/.exec(e)?.[1] ?? "";
    const form = /<category[^>]*term="([^"]+)"/.exec(e)?.[1] ?? title.split(" - ")[0].trim();
    const cik = /\((\d{10})\)/.exec(title)?.[1];
    const date = /<updated>(\d{4}-\d{2}-\d{2})/.exec(e)?.[1] ?? "";
    if (cik && WATCH.has(form)) out.push({ cik, form, date });
  }
  return out;
}

/** 新着の行から、読む会社を順番待ちに入れる */
export function enqueue(state: State, rows: IndexRow[]): number {
  let n = 0;
  for (const r of rows) {
    const known = state.tracked[r.cik];
    const skipped = state.skipped[r.cik];
    const want = known ? true : skipped ? INITIAL.has(r.form) : INITIAL.has(r.form) || AMENDED.has(r.form) || PRICED.has(r.form) || r.form === "RW";
    if (!want) continue;
    if (!(r.cik in state.queue)) n++;
    state.queue[r.cik] = 0;
  }
  return n;
}

const last = (r: Registration) => r.events.at(-1)!;
/** 直近 WINDOW_DAYS 日に動きのあった登録だけ */
export const inWindow = (r: Registration, now: number) => now - Date.parse(`${last(r).date}T00:00:00Z`) <= WINDOW_DAYS * DAY;

/** 覚えておく提出の一覧を小さくする（段階を決めるのに要る書類と、いちばん古い開示書類だけ） */
export function slim(sub: Submissions): Submissions {
  const keep = sub.filings.filter(f => WATCH.has(f.form) || f.form === "DRS");
  const firstReport = [...sub.filings].reverse().find(f => REPORTS.test(f.form));
  return { ...sub, filings: firstReport ? [...keep, firstReport] : keep };
}

export type Fetcher = { json: (url: string) => Promise<any>; text: (url: string, maxBytes?: number) => Promise<string> };

/** 提出の目次（-index.htm）の表から、種類（Type）が書類の様式と同じ本体のファイル名 */
export function mainDocument(html: string, form: string): string | null {
  for (const tr of html.split(/<tr\b/i).slice(1)) {
    const td = [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1]);
    if (td.length < 4 || td[3].replace(/<[^>]*>/g, "").trim() !== form) continue;
    const name = /href="[^"]*\/([^"\/]+\.(?:htm|html|txt))"/i.exec(td[2])?.[1];
    if (name) return name;
  }
  return null;
}

/** 1社を読む。書類が1通でも読めなければ例外（次の回に回す）。読めた分は docs に残る */
export async function readCompany(cik: string, prevDocs: Record<string, DocFacts>, f: Fetcher, now: number, onText?: (e: DealEvent, doc: string, html: string) => void): Promise<{ sub: Submissions; docs: Record<string, DocFacts>; regs: Registration[] }> {
  const sub = slim(readSubmissions(await f.json(`https://data.sec.gov/submissions/CIK${cik}.json`)));
  const regs = registrations(sub).filter(r => inWindow(r, now));
  const docs: Record<string, DocFacts> = {};
  const load = async (e: DealEvent): Promise<DocFacts | null> => {
    if (!e.doc) return null;
    const meta = { acc: e.acc, form: e.form, date: e.date };
    const read = async (doc: string) => {
      const html = await f.text(docUrl(sub.cik, e.acc, doc), MAX_BYTES);
      onText?.(e, doc, html);
      return readDoc(html, meta, sub);
    };
    // 提出の一覧の「主な書類」が手数料の別紙になっていることがある。そのときは提出の目次から本体を探す
    const isFee = /fee/i.test(e.doc);
    const first = isFee ? null : await read(e.doc);
    if (first?.cover) return first;
    const main = mainDocument(await f.text(indexUrl(sub.cik, e.acc)), e.form);
    if (main && main !== e.doc) return read(main);
    return first ?? { ...readDoc("", meta, sub) };
  };
  for (const r of regs) {
    if (r.alreadyReporting) continue;
    let n = 0;
    let opened = 0;
    for (const e of docsToRead(r)) {
      if (n >= MAX_DOCS || opened++ >= MAX_OPEN) break;
      const isReg = e.event !== "priced";
      const d = prevDocs[e.acc] ?? (await load(e));
      if (!d) continue;
      docs[e.acc] = d;
      if (d.cover) n++;
      if (!isReg || !d.cover) continue;
      // 店に出さない種類は1通で足りる。出す種類は、値段の記載がなくなるまでさかのぼる（仮条件の推移）
      if (!SHOWN.includes(d.kind) || d.price.status === "not_set") break;
    }
  }
  return { sub, docs, regs };
}

/** 段階・最後の書類・値段が変わったら changedAt を今にする。初めて見る古い案件は、最後の書類の受付時刻にする */
export function stamp(state: State, d: Deal, now: number): Deal {
  const sig = [d.stage, d.lastFilingAt, d.price.low, d.price.high, d.price.final].join("|");
  const prev = state.changed[d.id];
  const nowIso = new Date(now).toISOString();
  let at: string;
  if (prev && prev[0] === sig) at = prev[1];
  else {
    const filed = Date.parse(d.lastFilingAt);
    const old = Number.isFinite(filed) && now - filed > 2 * DAY;
    at = old ? (prev?.[1] ?? new Date(filed).toISOString()) : nowIso;
  }
  state.changed[d.id] = [sig, at];
  return { ...d, changedAt: at };
}

export function writePipeline(dir: string, state: State, now: number): { meta: PipelineMeta; deals: Deal[] } {
  const deals: Deal[] = [];
  const kinds: Record<string, number> = {};
  const seen = new Set<string>();
  const live = new Set<string>();
  for (const [cik, t] of Object.entries(state.tracked)) {
    const regs = registrations(t.sub).filter(r => inWindow(r, now) && !r.alreadyReporting);
    if (!regs.length) {
      delete state.tracked[cik];
      state.skipped[cik] = "none";
      continue;
    }
    for (const r of regs) {
      // 共同の届出人がいる登録は同じ番号で2社に出る。先に見た1社だけ
      if (seen.has(r.file)) continue;
      const d = buildDeal(t.sub, r, t.docs, "");
      if (!d) continue;
      seen.add(r.file);
      kinds[d.kind] = (kinds[d.kind] ?? 0) + 1;
      if (!SHOWN.includes(d.kind)) continue;
      live.add(d.id);
      deals.push(stamp(state, d, now));
    }
  }
  for (const k of Object.keys(state.changed)) if (!live.has(k)) delete state.changed[k];
  deals.sort((a, b) => b.changedAt.localeCompare(a.changedAt) || b.lastFilingAt.localeCompare(a.lastFilingAt) || a.id.localeCompare(b.id));
  rmSync(join(dir, "c"), { recursive: true, force: true });
  mkdirSync(join(dir, "c"), { recursive: true });
  const per: Record<string, Deal[]> = {};
  for (const d of deals) (per[d.cik] ??= []).push(d);
  for (const [cik, list] of Object.entries(per)) writeFileSync(join(dir, "c", `${cik}.json`), JSON.stringify({ cik, deals: list }));
  writeFileSync(join(dir, "deals.json"), JSON.stringify({ deals: deals.map(briefOf) }));
  const meta: PipelineMeta = {
    version: 1,
    parser: PARSER,
    generatedAt: new Date(now).toISOString(),
    source: SOURCE,
    windowDays: WINDOW_DAYS,
    pending: Object.keys(state.queue).length,
    kinds,
    alreadyReporting: Object.values(state.skipped).filter(v => v === "reporting").length,
  };
  writeFileSync(join(dir, "meta.json"), JSON.stringify(meta));
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  return { meta, deals };
}

/** 読み方（PARSER）が変わったら、書類の読みだけ捨てて全社を読み直す。変わった時刻の記録は残す */
export function migrate(state: State): State {
  if (state.parser === PARSER) return state;
  for (const [cik, t] of Object.entries(state.tracked)) {
    t.docs = {};
    state.queue[cik] = 0;
  }
  return { ...state, parser: PARSER, seeded: false }; // 180日分の索引も読み直す（拾う書類の決まりも変わりうるため）
}

export const quartersOf = (now: number, days: number): string[] => {
  const out: string[] = [];
  for (let t = now; t >= now - days * DAY; t -= 7 * DAY) {
    const d = new Date(t);
    const q = `${d.getUTCFullYear()}/QTR${Math.floor(d.getUTCMonth() / 3) + 1}`;
    if (!out.includes(q)) out.push(q);
  }
  const d = new Date(now - days * DAY);
  const q = `${d.getUTCFullYear()}/QTR${Math.floor(d.getUTCMonth() / 3) + 1}`;
  if (!out.includes(q)) out.push(q);
  return out;
};

/** SEC への取得。間を 200ms 以上あける。429 と 5xx は少し待って2回までやり直す */
export function secFetcher(ua: string): Fetcher {
  let next = 0;
  const get = async (url: string): Promise<Response> => {
    for (let i = 0; ; i++) {
      const wait = next - Date.now();
      next = Math.max(Date.now(), next) + 200;
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      const res = await fetch(url, { headers: { "User-Agent": ua, "Accept-Encoding": "gzip, deflate" }, signal: AbortSignal.timeout(60_000) });
      if (res.ok) return res;
      await res.body?.cancel();
      if (i >= 2 || (res.status !== 429 && res.status < 500)) throw new Error(`HTTP ${res.status} ${url}`);
      await new Promise(r => setTimeout(r, 5_000 * (i + 1)));
    }
  };
  return {
    json: async url => (await get(url)).json(),
    text: async (url, maxBytes) => {
      const res = await get(url);
      if (!maxBytes || !res.body) return res.text();
      const reader = res.body.getReader();
      const dec = new TextDecoder("utf-8");
      let out = "";
      let n = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return out + dec.decode();
        n += value.length;
        out += dec.decode(value, { stream: true });
        if (n >= maxBytes) {
          await reader.cancel();
          return out;
        }
      }
    },
  };
}

const CURRENT = ["S-1", "F-1", "424B4", "424B1", "RW", "EFFECT", "8-A12B"];

async function main() {
  const dir = process.argv[2] || "data";
  const ua = (process.env.SEC_USER_AGENT ?? "").trim();
  if (!/\S+@\S+\.\S+/.test(ua)) throw new Error("SEC_USER_AGENT is not set (SEC asks automated tools for a name and a contact email)");
  if (!/^[\x20-\x7e]+$/.test(ua)) throw new Error("SEC_USER_AGENT must be plain ASCII (English letters, digits and symbols)");
  mkdirSync(dir, { recursive: true });
  const p = join(dir, "state.json");
  const state = migrate(existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as State) : emptyState());
  const f = secFetcher(ua);
  const now = Date.now();
  const started = now;
  const cutoff = new Date(now - WINDOW_DAYS * DAY).toISOString().slice(0, 10);

  if (!state.seeded) {
    for (const q of quartersOf(now, WINDOW_DAYS)) {
      const rows = parseMaster(await f.text(`https://www.sec.gov/Archives/edgar/full-index/${q}/master.idx`)).filter(r => r.date >= cutoff);
      console.log(`full-index ${q}: rows ${rows.length}, new companies ${enqueue(state, rows)}`);
    }
    state.seeded = true;
  }
  let read = 0;
  for (const type of CURRENT) {
    try {
      const xml = await f.text(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=${encodeURIComponent(type)}&company=&dateb=&owner=include&start=0&count=100&output=atom`);
      const rows = parseCurrent(xml);
      read++;
      console.log(`current ${type}: ${rows.length}, queued ${enqueue(state, rows)}`);
    } catch (e) {
      console.log("current failed", type, (e as Error).message);
    }
  }
  // 日ごとの索引（夜に出る）。直近10日でまだ読んでいない平日。まだない日・休日は 403 か 404
  for (let i = 1; i <= 10; i++) {
    const d = new Date(now - i * DAY);
    const day = d.toISOString().slice(0, 10);
    if (state.days.includes(day) || d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    try {
      const rows = parseMaster(await f.text(`https://www.sec.gov/Archives/edgar/daily-index/${day.slice(0, 4)}/QTR${Math.floor(d.getUTCMonth() / 3) + 1}/master.${day.replace(/-/g, "")}.idx`));
      state.days.push(day);
      read++;
      console.log(`daily ${day}: ${rows.length}, queued ${enqueue(state, rows)}`);
    } catch (e) {
      console.log("daily not read", day, (e as Error).message.slice(0, 40));
    }
  }
  state.days = state.days.sort().slice(-15);
  if (!read) throw new Error("no new-filing list could be read");

  // 作業用の枝で読み方を確かめるときだけ、表紙の文を debug/ に残す（main では残さない。店は読まない）
  const debugDir = join(dir, "debug");
  const debug = process.env.US_IPO_DEBUG === "1";
  if (!debug) rmSync(debugDir, { recursive: true, force: true });
  else mkdirSync(debugDir, { recursive: true });
  const onText = debug
    ? (e: DealEvent, _doc: string, html: string) => {
        const t = htmlToText(html);
        writeFileSync(join(debugDir, `${e.acc}.txt`), (coverOf(t, PRICED.has(e.form)) ?? `(no cover)\n${t.slice(0, 20_000)}`) + (PRICED.has(e.form) ? `\n(offered by)\n${t.split("\n").flatMap((l, i, all) => (/^.{0,60}\boffered\b.{0,60}/i.test(l) && l.length < 300 ? [l, all[i + 1] ?? ""] : [])).slice(0, 14).join("\n")}` : ""));
      }
    : undefined;

  let ok = 0, bad = 0;
  for (const cik of Object.keys(state.queue).slice(0, MAX_COMPANIES)) {
    if (Date.now() - started > TIME_BUDGET_MS) break;
    try {
      const r = await readCompany(cik, state.tracked[cik]?.docs ?? {}, f, now, onText);
      delete state.queue[cik];
      delete state.tracked[cik];
      delete state.skipped[cik];
      if (r.regs.some(x => !x.alreadyReporting)) state.tracked[cik] = { sub: r.sub, docs: r.docs };
      else state.skipped[cik] = r.regs.length ? "reporting" : "none";
      ok++;
    } catch (e) {
      bad++;
      console.log("company failed", cik, (e as Error).message);
      state.queue[cik]++;
      if (state.queue[cik] >= MAX_TRIES) delete state.queue[cik]; // 次に書類が出たらまた読む
      if (bad >= 25 && bad > ok) throw new Error(`too many failures (${bad} of ${ok + bad})`);
    }
  }
  const { meta, deals } = writePipeline(dir, state, Date.now());
  const by = (k: "stage" | "kind") => JSON.stringify(deals.reduce<Record<string, number>>((a, d) => ((a[d[k]] = (a[d[k]] ?? 0) + 1), a), {}));
  console.log(`read ${ok}, failed ${bad}, pending ${meta.pending}, deals ${deals.length} ${by("stage")} ${by("kind")}, all kinds ${JSON.stringify(meta.kinds)}, already reporting ${meta.alreadyReporting}`);
  // 読み取りの確かめ用: 値決め済みの新規上場で、値段・株数・市場・記号が読めた割合
  const priced = deals.filter(d => d.kind === "ipo" && d.stage === "priced");
  const pct = (fn: (d: Deal) => boolean) => `${priced.filter(fn).length}/${priced.length}`;
  console.log(`priced ipo: price ${pct(d => d.price.final !== null)}, shares ${pct(d => d.shares.total !== null)}, exchange ${pct(d => !!d.exchange)}, symbol ${pct(d => !!d.symbol)}, range ${pct(d => d.price.vsRange !== null)}, lockup ${pct(d => d.lockupDays.length > 0)}, underwriters ${pct(d => d.underwriters.length > 0)}`);
}

if (process.argv[1]?.endsWith("us-ipo-sync.ts")) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
