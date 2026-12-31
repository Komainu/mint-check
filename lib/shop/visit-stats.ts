/**
 * 「店に来たが払わなかった」回数の記録（2026-12-18 追加、CMD-36）
 *
 * 有料窓口が 402（支払いの案内）を返すたび、または支払いの見出し付きで呼ばれるたびに、
 * 日付（日本時間）・商品・経路（mcp / direct）ごとに数を1つ足す。数えるのは:
 *   r402          402 を返した回数（除外前）
 *   r402Human     そのうち、名前のあるクローラー・監視と既知の巡回を除いたもの
 *   payHeader     支払いの見出し（PAYMENT-SIGNATURE / X-PAYMENT）付きの呼び出し（除外前）
 *   payHeaderHuman そのうち、クローラー・巡回を除いたもの
 *   paidOk        支払いの見出し付きで 400 未満を返した回数（品物を渡せた回数）
 * 払ったウォレットの数は、売上記録（Notion）の「購入者」から数える（ここには持たない）。
 *
 * 相手のアドレス・IP・User-Agent そのものは保存しない。残すのは数だけ。
 * 本番（Cloudflare Workers）の置き場所は Durable Object（SQLite、無料枠）で、worker/visit-stats-do.ts。
 * Next.js にも Cloudflare の型にも依存しないこと（テストと Vercel 版の束に入れるため）。
 */
import { isKnownCrawler } from "./sales-log";
import { viaTag } from "./query-log";

import { isSource, SOURCES } from "../products/base-token-watch/sources";
export type Via = "mcp" | "direct" | (typeof SOURCES)[number];
function validVia(product: string, via: unknown): via is Via {
  return via === "mcp" || via === "direct" || (product === "base-token-watch" && isSource(via));
}

export type VisitEvent = {
  day: string; // YYYY-MM-DD（日本時間）
  product: string; // 商品の slug
  via: Via;
  is402: boolean;
  hasPayment: boolean;
  paidOk: boolean;
  crawler: boolean;
};

export type VisitCounts = {
  r402: number;
  r402Human: number;
  payHeader: number;
  payHeaderHuman: number;
  paidOk: number;
};

export type VisitRow = { day: string; product: string; via: Via } & VisitCounts;

export const EMPTY_COUNTS: VisitCounts = { r402: 0, r402Human: 0, payHeader: 0, payHeaderHuman: 0, paidOk: 0 };

/**
 * 名前のあるクローラー・監視・リンクの下見（User-Agent で名乗っているもの）。
 * 名乗らない自動の呼び出し（node・python-requests・curl など）は、エージェントの可能性があるので除かない。
 */
const NAMED_CRAWLER_UA =
  /bot\b|bot\/|crawl|spider|slurp|scrap|monitor|uptime|pingdom|statuscake|site24x7|betteruptime|checkly|headless|lighthouse|preview|facebookexternalhit|embedly|x402scan|x402-?list|agent402|bazaar|indexer/i;

export function isNamedCrawlerUA(ua: string | null | undefined): boolean {
  return !!ua && NAMED_CRAWLER_UA.test(ua);
}

/** 支払いの見出しから、払う人のアドレス（EIP-3009 の authorization.from）を取り出す。保存はしない */
export function payerFromPaymentHeader(header: string | null | undefined): string | null {
  if (!header) return null;
  try {
    const json = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as {
      payload?: { authorization?: { from?: unknown } };
    };
    const from = json?.payload?.authorization?.from;
    return typeof from === "string" && /^0x[0-9a-fA-F]{40}$/.test(from) ? from.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** 日本時間の日付 YYYY-MM-DD */
export function jstDay(ms: number): string {
  return new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
}

/** 1回の呼び出しを数える形にする。数えないもの（402 でも支払い付きでもない）は null */
export function classifyVisit(v: {
  product: string;
  status: number;
  userAgent?: string | null;
  clientHeader?: string | null;
  paymentHeader?: string | null;
  now?: number;
}): VisitEvent | null {
  const hasPayment = !!v.paymentHeader;
  const is402 = v.status === 402;
  if (!is402 && !hasPayment) return null;
  const payer = payerFromPaymentHeader(v.paymentHeader);
  return {
    day: jstDay(v.now ?? Date.now()),
    product: v.product,
    via: viaTag(v.clientHeader) ? "mcp" : "direct",
    is402,
    hasPayment,
    paidOk: hasPayment && v.status < 400,
    crawler: isNamedCrawlerUA(v.userAgent) || (payer !== null && isKnownCrawler(payer)),
  };
}

/** 数に1回分を足す（元は変えない） */
export function addEvent(c: VisitCounts, e: VisitEvent): VisitCounts {
  return {
    r402: c.r402 + (e.is402 ? 1 : 0),
    r402Human: c.r402Human + (e.is402 && !e.crawler ? 1 : 0),
    payHeader: c.payHeader + (e.hasPayment ? 1 : 0),
    payHeaderHuman: c.payHeaderHuman + (e.hasPayment && !e.crawler ? 1 : 0),
    paidOk: c.paidOk + (e.paidOk ? 1 : 0),
  };
}

export const rowKey = (day: string, product: string, via: Via) => `${day}|${product}|${via}`;

/** 置き場所の最小限の形（Durable Object の storage.get / put / list と同じ使い方） */
export type KeyValueStorage = {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T = unknown>(key: string, value: T): Promise<void>;
  list<T = unknown>(opts: { start?: string; end?: string; limit?: number }): Promise<Map<string, T>>;
};

/** 1回分を置き場所に足す */
export async function recordInStorage(storage: KeyValueStorage, e: VisitEvent) {
  const key = rowKey(e.day, e.product, e.via);
  const prev = (await storage.get<VisitCounts>(key)) ?? EMPTY_COUNTS;
  await storage.put(key, addEvent({ ...EMPTY_COUNTS, ...prev }, e));
}

/** from〜to（どちらも YYYY-MM-DD、両端を含む）の行を、日付・商品・経路の順で返す */
export async function readFromStorage(storage: KeyValueStorage, from: string, to: string): Promise<VisitRow[]> {
  const m = await storage.list<VisitCounts>({ start: `${from}|`, end: `${to}|\uffff`, limit: 5000 });
  const rows: VisitRow[] = [];
  for (const [key, c] of m) {
    const [day, product, via] = key.split("|");
    if (!day || !product || !validVia(product, via)) continue;
    rows.push({ day, product, via, ...EMPTY_COUNTS, ...c });
  }
  return rows.sort((a, b) => (a.day + a.product + a.via).localeCompare(b.day + b.product + b.via));
}

/** 日ごとの合計（商品・経路をまとめたもの）。記録のない日も 0 で並べる（欠けた日が分かるように） */
export function dailyTotals(rows: VisitRow[], days: string[]): ({ day: string } & VisitCounts)[] {
  return days.map(day => {
    let c = { ...EMPTY_COUNTS };
    for (const r of rows.filter(r => r.day === day))
      c = {
        r402: c.r402 + r.r402,
        r402Human: c.r402Human + r.r402Human,
        payHeader: c.payHeader + r.payHeader,
        payHeaderHuman: c.payHeaderHuman + r.payHeaderHuman,
        paidOk: c.paidOk + r.paidOk,
      };
    return { day, ...c };
  });
}

/** 今日（日本時間）までの n 日分の日付。古い順 */
export function lastDays(n: number, now = Date.now()): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(jstDay(now - i * 86400_000));
  return out;
}

/** 店から見た置き場所。本番は Durable Object、テストはメモリ */
export interface VisitStatsStore {
  record(e: VisitEvent): Promise<void>;
  read(from: string, to: string): Promise<VisitRow[]>;
}

export function memoryKeyValueStorage(): KeyValueStorage & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    async get<T>(key: string) {
      return map.has(key) ? (structuredClone(map.get(key)) as T) : undefined;
    },
    async put<T>(key: string, value: T) {
      map.set(key, structuredClone(value));
    },
    async list<T>(opts: { start?: string; end?: string; limit?: number }) {
      const keys = [...map.keys()].sort().filter(k => (!opts.start || k >= opts.start) && (!opts.end || k < opts.end));
      return new Map(keys.slice(0, opts.limit ?? keys.length).map(k => [k, structuredClone(map.get(k)) as T]));
    },
  };
}

export function storageStatsStore(storage: KeyValueStorage): VisitStatsStore {
  return {
    record: e => recordInStorage(storage, e),
    read: (from, to) => readFromStorage(storage, from, to),
  };
}

/** 運営者用の読み取り窓口の鍵の照合（長さの違いで早く抜けない） */
export function tokenMatches(given: string | null | undefined, expected: string | null | undefined): boolean {
  if (!given || !expected) return false;
  const a = given.trim();
  const b = expected.trim();
  if (!b) return false;
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** Durable Object の名前空間の最小限の形（@cloudflare/workers-types に依存しないため） */
export type DoNamespaceLike = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string, init?: RequestInit): Promise<Response> };
};

/** 本番: 店に1つの Durable Object（名前 "shop"）に数を預ける */
export function durableObjectStatsStore(ns: DoNamespaceLike): VisitStatsStore {
  const stub = () => ns.get(ns.idFromName("shop"));
  return {
    async record(e) {
      const res = await stub().fetch("https://visit-stats/record", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(e),
      });
      if (!res.ok) throw new Error(`visit-stats record ${res.status}`);
    },
    async read(from, to) {
      const res = await stub().fetch(`https://visit-stats/read?from=${from}&to=${to}`);
      if (!res.ok) throw new Error(`visit-stats read ${res.status}`);
      return ((await res.json()) as { rows: VisitRow[] }).rows;
    },
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SLUG = /^[a-z0-9-]{1,64}$/;

/** Durable Object が受け取った1回分を確かめる（決まった形だけ通す） */
export function parseEvent(x: unknown): VisitEvent | null {
  const e = x as Partial<VisitEvent> | null;
  if (!e || typeof e !== "object") return null;
  if (typeof e.day !== "string" || !DAY.test(e.day)) return null;
  if (typeof e.product !== "string" || !SLUG.test(e.product)) return null;
  if (!validVia(e.product, e.via)) return null;
  for (const k of ["is402", "hasPayment", "paidOk", "crawler"] as const) if (typeof e[k] !== "boolean") return null;
  return { day: e.day, product: e.product, via: e.via, is402: e.is402!, hasPayment: e.hasPayment!, paidOk: e.paidOk!, crawler: e.crawler! };
}

/** Durable Object の中身（worker/visit-stats-do.ts から呼ぶ）。テストでもそのまま使う */
export async function handleStatsRequest(storage: KeyValueStorage, request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "POST" && url.pathname === "/record") {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return new Response("bad json", { status: 400 });
    }
    const e = parseEvent(body);
    if (!e) return new Response("bad event", { status: 400 });
    await recordInStorage(storage, e);
    return new Response("ok");
  }
  if (request.method === "GET" && url.pathname === "/read") {
    const from = url.searchParams.get("from") ?? "";
    const to = url.searchParams.get("to") ?? "";
    if (!DAY.test(from) || !DAY.test(to)) return new Response("bad range", { status: 400 });
    return Response.json({ rows: await readFromStorage(storage, from, to) });
  }
  return new Response("not found", { status: 404 });
}

let current: VisitStatsStore | null = null;
export function setVisitStatsStore(s: VisitStatsStore | null) {
  current = s;
}
export function getVisitStatsStore(): VisitStatsStore | null {
  return current;
}
