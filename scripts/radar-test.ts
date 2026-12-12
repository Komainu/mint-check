/**
 * Hyperliquid Funding Radar のテスト: npx tsx scripts/radar-test.ts
 *  1. 新規上場の記録（初回は登録だけ、新しい銘柄・取引所、1時間ごとの値、48時間で消す）
 *  2. 極端なファンディングの並べ方（薄い市場を除く、絶対値の大きい順、取引所の絞り込み、件数）
 *  3. 有料の本体（記録なし・古い・入力の誤り・Hyperliquid の失敗は課金なしの 4xx/5xx）
 *  4. 無料の見本（上位3件だけ）
 *  5. 偽の支払いで料金所を通す（200 なら決済、503 なら決済しない）
 *  6. Workers の入口（見本は無料、有料は 402、定期実行で KV が進む）
 * Hyperliquid には繋がず、偽の応答を使う。
 */
import { Hono } from "hono";
import { paymentMiddleware } from "@x402/hono";
import { x402ResourceServer } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { bazaarResourceServerExtension } from "@x402/extensions/bazaar";
import { updateState, buildRadar, MAX_STATE_AGE_MS, type RadarState } from "../lib/products/hyperliquid-funding-radar/radar";
import { hyperliquidFundingRadar, runRadar, runRadarSample } from "../lib/products/hyperliquid-funding-radar/product";
import { memoryStore, refreshRadar, setRadarStore, kvStore } from "../lib/products/hyperliquid-funding-radar/store";
import { normalizeDex, type FetchLike } from "../lib/products/hyperliquid-funding-radar/hl";
import { buildRoutes } from "../lib/shop/catalog";
import { productPath } from "../lib/shop/types";

let failed = 0;
const expect = (name: string, ok: boolean) => {
  console.log(`${ok ? "OK" : "NG"}  ${name}`);
  if (!ok) failed++;
};

const H = 3600_000;
const T0 = Date.UTC(2026, 11, 13, 0, 0, 0);

type E = { name: string; funding?: number; mark?: number; oracle?: number; oi?: number; vlm?: number; lev?: number; delisted?: boolean };
const pair = (entries: E[]) => [
  { universe: entries.map(e => ({ name: e.name, szDecimals: 2, maxLeverage: e.lev ?? 10, ...(e.delisted ? { isDelisted: true } : {}) })) },
  entries.map(e => ({
    funding: String(e.funding ?? 0.0000125),
    premium: "0.0",
    oraclePx: String(e.oracle ?? 100),
    markPx: String(e.mark ?? 100),
    openInterest: String(e.oi ?? 10_000), // 価格100なら建玉100万ドル
    dayNtlVlm: String(e.vlm ?? 1e6),
  })),
];

/** 本体（BTC・ETH・薄いDOGE・廃止OLD）と HIP-3 の xyz（NATGAS・TSLA） */
function world(extra: { main?: E[]; xyz?: E[]; dexes?: string[] } = {}) {
  const dexes = [null, { name: "xyz" }, ...(extra.dexes ?? []).map(name => ({ name }))];
  const markets: Record<string, E[]> = {
    "": [
      { name: "BTC", funding: 0.00002 },
      { name: "ETH", funding: -0.00009 },
      { name: "DOGE", funding: 0.001, oi: 10, vlm: 100 }, // 薄い: 除く
      { name: "OLD", funding: 0.002, delisted: true }, // 廃止: 除く
      ...(extra.main ?? []),
    ],
    xyz: [
      { name: "xyz:NATGAS", funding: -0.00015, mark: 99, oracle: 100 },
      { name: "xyz:TSLA", funding: 0.00006 },
      ...(extra.xyz ?? []),
    ],
  };
  for (const d of extra.dexes ?? []) markets[d] = [{ name: `${d}:NEW1`, funding: 0.0003 }];
  const calls: unknown[] = [];
  const f: FetchLike = async (_url, init) => {
    const body = JSON.parse(init.body) as { type: string; dex?: string };
    calls.push(body);
    if (body.type === "perpDexs") return { ok: true, status: 200, json: async () => dexes };
    if (body.type === "metaAndAssetCtxs") return { ok: true, status: 200, json: async () => pair(markets[body.dex ?? ""] ?? []) };
    return { ok: false, status: 400, json: async () => ({}) };
  };
  return Object.assign(f, { calls });
}
const failing: FetchLike = async () => ({ ok: false, status: 500, json: async () => ({}) });

async function scan(store: ReturnType<typeof memoryStore>, w: FetchLike, at: number) {
  return refreshRadar(store, { fetchImpl: w, now: () => at });
}

async function main() {
  console.log("## 1. 新規上場の記録");
  {
    const m = normalizeDex("xyz", pair([{ name: "NATGAS" }]));
    expect("HIP-3 の銘柄名に接頭辞が付く", m[0].coin === "xyz:NATGAS" && m[0].dex === "xyz" && m[0].oiUsd === 1_000_000);

    const store = memoryStore();
    const r1 = await scan(store, world(), T0);
    expect("初回は登録だけ（新規上場0件）", r1.firstRun && r1.listings === 0 && store.value?.watchingSince === T0);
    await scan(store, world(), T0 + 5 * 60_000);
    expect("2回目も変化なしなら0件", Object.keys(store.value!.listings).length === 0);

    const t2 = T0 + 30 * 60_000;
    await scan(store, world({ xyz: [{ name: "xyz:SPACEX", funding: 0.0004, oi: 5_000 }], dexes: ["para"] }), t2);
    const s = store.value!;
    expect("新しい銘柄を記録（HIP-3 と新しい取引所の銘柄）", !!s.listings["xyz:SPACEX"] && !!s.listings["para:NEW1"]);
    expect("新しい取引所を記録", s.newDexes.length === 1 && s.newDexes[0].dex === "para");
    expect("初めて見た時刻", s.listings["xyz:SPACEX"].firstSeen === t2 && s.listings["xyz:SPACEX"].points.length === 1);

    const w3 = world({ xyz: [{ name: "xyz:SPACEX", funding: 0.0006, oi: 9_000, mark: 120 }], dexes: ["para"] });
    await scan(store, w3, t2 + 10 * 60_000);
    expect("同じ時間のうちは値を足さない", store.value!.listings["xyz:SPACEX"].points.length === 1);
    await scan(store, w3, T0 + 1 * H + 1);
    expect("次の時間に1つ足す", store.value!.listings["xyz:SPACEX"].points.length === 2);
    await scan(store, w3, t2 + 25 * H);
    expect("24時間を過ぎたら値を足さない（記録は残す）", store.value!.listings["xyz:SPACEX"].points.length === 2);
    await scan(store, w3, t2 + 49 * H);
    expect("48時間を過ぎたら消す", !store.value!.listings["xyz:SPACEX"]);

    const before = structuredClone(store.value!);
    updateState(before, ["", "xyz"], [], T0);
    expect("updateState は引数を変えない", JSON.stringify(before) === JSON.stringify(store.value));
  }

  console.log("\n## 2. 極端なファンディングの並べ方");
  const store = memoryStore();
  await scan(store, world(), T0);
  const tL = T0 + 2 * H;
  await scan(store, world({ xyz: [{ name: "xyz:SPACEX", funding: 0.0004 }] }), tL);
  const now = tL + 10 * 60_000;
  {
    setRadarStore(store);
    const r = await runRadar({ dex: null, limit: null }, { fetchImpl: world({ xyz: [{ name: "xyz:SPACEX", funding: 0.0004, mark: 110 }] }), now: () => now });
    expect("200", r.status === 200);
    const b = r.body as ReturnType<typeof buildRadar>;
    const coins = b.extremeFunding.markets.map(m => m.coin);
    expect(`絶対値の大きい順（${coins.join(",")}）`, coins.join(",") === "xyz:SPACEX,xyz:NATGAS,ETH,xyz:TSLA,BTC");
    expect("薄い市場と廃止を除く", !coins.includes("DOGE") && !coins.includes("OLD") && b.universe.thinMarketsExcluded === 1);
    expect("市場数（廃止を除く）と取引所数", b.universe.markets === 6 && b.universe.venues === 2 && b.universe.byDex.main === 3);
    const top = b.extremeFunding.markets[0];
    expect("8時間換算・年率・払う側", top.funding8hPct === 0.32 && top.fundingAprPct === 350.4 && top.payer === "longs_pay_shorts" && top.hip3);
    const ng = b.extremeFunding.markets[1];
    expect("基差（先物とオラクルの差）", ng.basisPct === -1 && ng.payer === "shorts_pay_longs");
    expect("基準超えの数（8h で ±0.05%以上）", b.extremeFunding.aboveThreshold === 3);
    const nl = b.newListings.markets;
    expect("新規上場を返す", nl.length === 1 && nl[0].coin === "xyz:SPACEX" && nl[0].ageHours === 0.2);
    expect("上場からの値動き", nl[0].sinceFirstSeen.markPxChangePct === 10 && nl[0].now?.markPx === 110);
    expect("見回りの範囲（24時間たっていない）", b.newListings.coverage.complete24h === false);
    expect("断り書き", /Not investment advice/.test(b.disclaimer));

    const main = (await runRadar({ dex: "main", limit: "2" }, { fetchImpl: world(), now: () => now })).body as ReturnType<typeof buildRadar>;
    expect("dex=main と limit=2", main.extremeFunding.markets.length === 2 && main.extremeFunding.markets.every(m => m.dex === "main") && main.newListings.markets.length === 0);
    const xyz = (await runRadar({ dex: "XYZ", limit: null }, { fetchImpl: world(), now: () => now })).body as ReturnType<typeof buildRadar>;
    expect("dex は大文字小文字を区別しない", xyz.filter.dex === "xyz" && xyz.extremeFunding.markets.every(m => m.hip3));
  }

  console.log("\n## 3. 課金しない場合");
  {
    const w = world();
    const s400 = await runRadar({ dex: null, limit: "0" }, { fetchImpl: w, now: () => now });
    expect("limit=0 は 400", s400.status === 400 && /not charged/.test(JSON.stringify(s400.body)));
    expect("limit=abc は 400", (await runRadar({ dex: null, limit: "abc" }, { fetchImpl: w, now: () => now })).status === 400);
    const unk = await runRadar({ dex: "nope", limit: null }, { fetchImpl: w, now: () => now });
    expect("知らない dex は 400 で候補を示す", unk.status === 400 && /xyz/.test(JSON.stringify(unk.body)));
    expect("Hyperliquid が失敗したら 502", (await runRadar({ dex: null, limit: null }, { fetchImpl: failing, now: () => now })).status === 502);
    const stale = await runRadar({ dex: null, limit: null }, { fetchImpl: w, now: () => tL + MAX_STATE_AGE_MS + 1 });
    expect("見回りが止まっていたら 503", stale.status === 503 && /behind/.test(JSON.stringify(stale.body)));
    setRadarStore(memoryStore());
    expect("まだ記録がなければ 503", (await runRadar({ dex: null, limit: null }, { fetchImpl: w, now: () => now })).status === 503);
    setRadarStore(null);
    expect("置き場所がなければ 503（旧 Vercel 版）", (await runRadar({ dex: null, limit: null }, { fetchImpl: w, now: () => now })).status === 503);
  }

  console.log("\n## 4. 無料の見本");
  {
    setRadarStore(store);
    const r = await runRadarSample("https://shop.test/api/hyperliquid-funding-radar", { fetchImpl: world(), now: () => now });
    const b = r.body as any;
    expect("200・上位3件だけ", r.status === 200 && b.extremeFunding.markets.length === 3 && b.sample === true);
    expect("見本には基差・建玉を出さない", !("basisPct" in b.extremeFunding.markets[0]) && !("openInterestUsd" in b.extremeFunding.markets[0]));
    expect("新規上場は件数だけ", b.newListings.count === 1 && !("markets" in b.newListings));
    expect("有料の窓口と価格を示す", b.full.endpoint.endsWith("/api/hyperliquid-funding-radar") && /0\.01/.test(b.full.price));
    setRadarStore(null);
    const n = (await runRadarSample("x", { fetchImpl: world(), now: () => now })).body as any;
    expect("記録がなくても上位3件は返す（件数は null）", n.extremeFunding.markets.length === 3 && n.newListings.count === null);
    expect("Hyperliquid が失敗したら 502", (await runRadarSample("x", { fetchImpl: failing, now: () => now })).status === 502);
  }

  console.log("\n## 5. 偽の支払いで料金所を通す");
  {
    process.env.PAY_TO = "0xCBD946D0Dc0AD404939f5868D8d6EFEdaDA0F7e3";
    process.env.X402_NETWORK = "eip155:8453";
    process.env.CDP_API_KEY_ID = "test-id";
    process.env.CDP_API_KEY_SECRET = "test-secret";
    const network = "eip155:8453" as const;
    const log = { verify: 0, settle: 0 };
    const fake = {
      async getSupported() {
        return { kinds: [{ x402Version: 2, scheme: "exact", network }], extensions: [], signers: {} };
      },
      async verify() {
        log.verify++;
        return { isValid: true, payer: "0x1111111111111111111111111111111111111111" };
      },
      async settle() {
        log.settle++;
        return { success: true, transaction: "0x" + "ab".repeat(32), network, payer: "0x1111111111111111111111111111111111111111" };
      },
    };
    const server = new x402ResourceServer(fake as never).register(network, new ExactEvmScheme());
    server.registerExtension(bazaarResourceServerExtension);
    const p = hyperliquidFundingRadar;
    const path = productPath(p);
    let deps = { fetchImpl: world() as FetchLike, now: () => now };
    const app = new Hono();
    app.use(path, paymentMiddleware(buildRoutes(p) as never, server));
    app.get(path, async c => {
      const r = await runRadar({ dex: c.req.query("dex") ?? null, limit: c.req.query("limit") ?? null }, deps);
      return c.json(r.body as object, r.status as 200);
    });
    const url = `https://shop.test${path}`;
    const r402 = await app.request(url);
    expect("支払いなしは 402", r402.status === 402);
    const required = JSON.parse(Buffer.from(r402.headers.get("payment-required")!, "base64").toString("utf8"));
    expect("402 の金額は 0.01 USDC（10000）", required.accepts?.[0]?.amount === "10000");
    const now10 = Math.floor(now / 1000);
    const payment = {
      x402Version: 2,
      resource: required.resource,
      accepted: required.accepts[0],
      payload: {
        signature: "0x" + "11".repeat(65),
        authorization: {
          from: "0x1111111111111111111111111111111111111111",
          to: required.accepts[0].payTo,
          value: required.accepts[0].amount,
          validAfter: String(now10 - 60),
          validBefore: String(now10 + 600),
          nonce: "0x" + "22".repeat(32),
        },
      },
    };
    const header = Buffer.from(JSON.stringify(payment)).toString("base64");
    setRadarStore(store);
    const paid = await app.request(url, { headers: { "payment-signature": header } });
    const pb = (await paid.json()) as any;
    expect(`支払いありは 200 と全件（status ${paid.status}）`, paid.status === 200 && pb.extremeFunding?.markets?.length === 4);
    expect("200 のときは決済する", log.verify === 1 && log.settle === 1 && !!paid.headers.get("payment-response"));
    deps = { fetchImpl: world() as FetchLike, now: () => tL + MAX_STATE_AGE_MS + 1 };
    const down = await app.request(url, { headers: { "payment-signature": header } });
    expect("見回りが止まっていたら 503 で決済しない", down.status === 503 && log.settle === 1);
  }

  console.log("\n## 6. Workers の入口");
  {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: unknown) => {
      const u = String(input instanceof Request ? input.url : input);
      if (u.startsWith("https://api.hyperliquid.xyz/")) return world()(u, init as never) as never;
      return realFetch(input as never, init as never);
    }) as typeof fetch;
    try {
      setRadarStore(null);
      const kvData = new Map<string, string>();
      const kv = {
        async get(k: string) {
          const v = kvData.get(k);
          return v ? JSON.parse(v) : null;
        },
        async put(k: string, v: string) {
          kvData.set(k, v);
        },
      };
      const { default: worker } = await import("../worker/index");
      const waits: Promise<unknown>[] = [];
      const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} } as never;
      await worker.scheduled({}, { HL_RADAR: kv }, ctx);
      await Promise.all(waits);
      const saved = (await kvStore(kv as never).get()) as RadarState | null;
      expect("定期実行で KV に記録が入る", !!saved && Object.keys(saved.known).length === 6);
      const origin = "https://ai-agent-shop.example.workers.dev";
      const env = { HL_RADAR: kv };
      const sample = await worker.fetch(new Request(`${origin}/api/hyperliquid-funding-radar/sample`), env as never, ctx);
      const sb = (await sample.json()) as any;
      expect(`見本は支払いなしで 200（status ${sample.status}）`, sample.status === 200 && sb.extremeFunding.markets.length === 3);
      expect("見本に新規上場の件数（初回なので0）", sb.newListings.count === 0);
      // 有料の窓口の 402 は本物の CDP に繋がるのでここでは見ない（5 と shop-test.ts で確認）
      const health = (await (await worker.fetch(new Request(`${origin}/api/products`), env as never, ctx)).json()) as any;
      expect("商品一覧に載る", health.products.some((x: any) => x.slug === "hyperliquid-funding-radar"));
    } finally {
      globalThis.fetch = realFetch;
      setRadarStore(null);
    }
  }

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  process.exit(failed ? 1 : 0);
}
void main();
