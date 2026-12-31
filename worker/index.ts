/**
 * Cloudflare Workers 版の店の入口（2026-11-26〜）。Vercel（Next.js の app/）と同じ商品・同じ料金所を、
 * Hono と @x402/hono で出す。商品の中身・料金所・売上記録・発見用ファイルは lib/ をそのまま使う。
 *
 * 環境変数は Workers の vars / secrets から process.env に入る（nodejs_compat）。
 * PUBLIC_ORIGIN が未設定なら、最初のリクエストの URL（https://<name>.<account>.workers.dev）を使う。
 */
import { Hono, type Context, type ExecutionContext, type MiddlewareHandler } from "hono";
import { paymentMiddleware } from "@x402/hono";
import { AsyncLocalStorage } from "node:async_hooks";
import pkg from "../package.json";
import { PRODUCTS, findProduct } from "../lib/products";
import { makeClient } from "../lib/products/mint-check/checks";
import { buildManifest, buildRoutes, manifestPath, priceToBaseUnits, publicOrigin } from "../lib/shop/catalog";
import { buildOpenApi, buildSkillMd, buildWellKnownX402 } from "../lib/shop/discovery";
import { sharedResourceServer } from "../lib/shop/payment";
import { readInput } from "../lib/shop/paid-route-core";
import { describeTarget, nonceFromPaymentHeader, rememberTarget, withVia } from "../lib/shop/query-log";
import { TTL_BY_SLUG, cacheKey, cached } from "../lib/shop/result-cache";
import { getBuilderCode } from "../lib/shop/builder-code";
import { setBackgroundRunner } from "../lib/shop/background";
import { productPath, type Product } from "../lib/shop/types";
import { FAVICON_PNG_BASE64 } from "../lib/shop/favicon";
import { demo } from "../lib/products/base-token-watch/demo";
import { watchSample } from "../lib/products/base-token-watch/product";
import { verifyReference } from "../lib/products/base-usdc-reconcile/health";
import { reconcileSample } from "../lib/products/base-usdc-reconcile/product";
import { demo as reconcileDemo } from "../lib/products/base-usdc-reconcile/demo";
import { isSource } from "../lib/products/base-token-watch/sources";
import { runRadarSample } from "../lib/products/hyperliquid-funding-radar/product";
import { runStakeWatchSample } from "../lib/products/japan-large-holding-watch/product";
import { runTenderSample } from "../lib/products/japan-tender-offer-watch/product";
import { runBuybackSample } from "../lib/products/japan-share-buyback-watch/product";
import { runEventSample } from "../lib/products/japan-corporate-event-watch/product";
import { runFinancialsSample } from "../lib/products/japan-company-financials/product";
import { runOfferSample } from "../lib/products/japan-equity-offering-watch/product";
import { runDossierSample } from "../lib/products/japan-company-dossier/product";
import { runShareholderMapSample } from "../lib/products/japan-shareholder-map/product";
import { runFilingSample } from "../lib/products/japan-filing-feed/product";
import { runUsIpoSample } from "../lib/products/us-ipo-pipeline/product";
import { runScreenerSample } from "../lib/products/japan-stock-screener/product";
import { dispatchDataWorkflows, shouldDispatch } from "../lib/shop/data-dispatch";
import { kvStore, getRadarStore, refreshRadar, setRadarStore, type KvLike } from "../lib/products/hyperliquid-funding-radar/store";
import {
  classifyVisit,
  dailyTotals,
  durableObjectStatsStore,
  getVisitStatsStore,
  lastDays,
  setVisitStatsStore,
  tokenMatches,
  type DoNamespaceLike,
} from "../lib/shop/visit-stats";
import { runInBackground } from "../lib/shop/background";
export { VisitStatsDO } from "./visit-stats-do";

type Bindings = { HL_RADAR?: KvLike; GH_DISPATCH_TOKEN?: string; VISIT_STATS?: DoNamespaceLike; STATS_TOKEN?: string };

/** 402 の回数の置き場所（Durable Object）を、バインディングがあるときだけつなぐ（CMD-36） */
function bindVisitStats(env: Bindings | undefined) {
  if (env?.VISIT_STATS && !getVisitStatsStore()) setVisitStatsStore(durableObjectStatsStore(env.VISIT_STATS));
}

/** Hyperliquid Funding Radar の記録の置き場所（KV）を、バインディングがあるときだけつなぐ */
function bindRadarStore(env: Bindings | undefined) {
  if (env?.HL_RADAR && !getRadarStore()) setRadarStore(kvStore(env.HL_RADAR));
}

// 返事のあとの仕事（売上記録）は、そのリクエストの waitUntil で最後まで走らせる
const requestCtx = new AsyncLocalStorage<ExecutionContext>();
setBackgroundRunner(task => {
  const p = task().catch(e => console.error("[background]", String(e)));
  requestCtx.getStore()?.waitUntil(p);
});

const app = new Hono<{ Bindings: Bindings }>();

app.use("*", async (c, next) => {
  if (!process.env.PUBLIC_ORIGIN) process.env.PUBLIC_ORIGIN = new URL(c.req.url).origin;
  bindRadarStore(c.env);
  bindVisitStats(c.env);
  let ctx: ExecutionContext | undefined;
  try {
    ctx = c.executionCtx;
  } catch {
    ctx = undefined; // テストなど、実行コンテキストがないとき
  }
  return ctx ? requestCtx.run(ctx, next) : next();
});

const PUBLIC_HEADERS = { "access-control-allow-origin": "*", "cache-control": "public, max-age=300" };

app.get("/", c =>
  c.text(
    [
      "AI Agent Shop — pay-per-call on-chain checks for AI agents on Base (x402, USDC, no API key).",
      "",
      `Agent guide: ${publicOrigin()}/SKILL.md`,
      `Catalog: ${publicOrigin()}/openapi.json`,
      ...PRODUCTS.map(p => `- ${p.serviceName} (${p.price()}): ${publicOrigin()}${productPath(p)}`),
    ].join("\n"),
  ),
);

const FAVICON = Uint8Array.from(atob(FAVICON_PNG_BASE64), ch => ch.charCodeAt(0));
for (const path of ["/favicon.ico", "/favicon.png"])
  app.get(path, c => c.body(FAVICON, 200, { "content-type": "image/png", "cache-control": "public, max-age=86400" }));

app.get("/api/health", async c => {
  if (c.req.query("check") === "base-usdc-reconcile") {
    // 同じインスタンス内では失敗も含めて15分共有。通常の稼働確認には通信を足さない。
    const { result, hit } = await cached("health:base-usdc-reconcile", async () =>
      ({ status: 200, body: await verifyReference() }), { ttlMs: 900_000 });
    const report = result.body as Awaited<ReturnType<typeof verifyReference>>;
    return c.json({ ...report, cached: hit, version: pkg.version }, report.ok ? 200 : 503, {
      "cache-control": "no-store",
    });
  }
  const started = Date.now();
  let blockNumber: string | null = null;
  try {
    blockNumber = (await makeClient(process.env.BASE_RPC_URL).getBlockNumber()).toString();
  } catch {
    blockNumber = null;
  }
  let host = "public default (no BASE_RPC_URL)";
  if (process.env.BASE_RPC_URL) {
    try {
      host = new URL(process.env.BASE_RPC_URL).hostname;
    } catch {
      host = "invalid BASE_RPC_URL";
    }
  }
  return c.json(
    {
      ok: blockNumber !== null,
      version: pkg.version,
      host: "cloudflare-workers",
      builderCode: getBuilderCode() ?? (process.env.BASE_BUILDER_CODE ? "invalid" : "unset"),
      rpc: { base: host, blockNumber, latencyMs: Date.now() - started },
      fundingRadar: await radarHealth(),
    },
    blockNumber !== null ? 200 : 503,
    { "cache-control": "no-store" },
  );
});

/** health 用: 新規上場の見回りが最後に動いた時刻（読むだけ。失敗しても health 全体は落とさない） */
async function radarHealth() {
  try {
    const s = await getRadarStore()?.get();
    return s ? { lastScanAt: new Date(s.updatedAt).toISOString(), watchingSince: new Date(s.watchingSince).toISOString() } : null;
  } catch {
    return null;
  }
}

app.get("/api/products", c =>
  c.json({
    shop: "AI agent shop (x402)",
    products: PRODUCTS.map(p => ({
      name: p.serviceName,
      slug: p.slug,
      description: p.description,
      tags: p.tags,
      endpoint: `${publicOrigin()}${productPath(p)}`,
      priceUsdcBaseUnits: priceToBaseUnits(p.price()),
      manifest: `${publicOrigin()}${manifestPath(p)}`,
    })),
  }),
);

function manifest(c: Context, slug: string) {
  const product = findProduct(slug);
  if (!product) return c.json({ error: "Unknown tool." }, 404);
  try {
    return c.json(buildManifest(product), 200, { "Cache-Control": "public, max-age=300" });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 500);
  }
}
app.get("/api/manifest/:slug", c => manifest(c, c.req.param("slug")));
// OpenSea（ERC-8257）の決まった場所 /.well-known/ai-tool/<slug>.json
app.get("/.well-known/ai-tool/:file", c => manifest(c, c.req.param("file").replace(/\.json$/, "")));

for (const path of ["/openapi.json", "/api/discovery/openapi"])
  app.get(path, c => c.json(buildOpenApi(PRODUCTS, pkg.version), 200, PUBLIC_HEADERS));
for (const path of ["/.well-known/x402", "/api/discovery/well-known"])
  app.get(path, c => c.json(buildWellKnownX402(PRODUCTS), 200, PUBLIC_HEADERS));
for (const path of ["/SKILL.md", "/llms.txt", "/api/discovery/skill"])
  app.get(path, c =>
    c.body(buildSkillMd(PRODUCTS), 200, { ...PUBLIC_HEADERS, "content-type": "text/markdown; charset=utf-8" }),
  );

app.get("/api/base-token-watch/demo", c => demo(c.req.raw));
app.get("/api/base-token-watch/sample", c => c.json(watchSample(publicOrigin(), c.req.query("ref")), 200, PUBLIC_HEADERS));
app.get("/api/base-usdc-reconcile/sample", c => c.json(reconcileSample(), 200, PUBLIC_HEADERS));
app.get("/api/base-usdc-reconcile/demo", c => reconcileDemo(c.req.raw));

// Hyperliquid Funding Radar の無料の見本（上位3件）。料金所の外に置く
app.get("/api/hyperliquid-funding-radar/sample", async c => {
  const { result } = await cached("hyperliquid-funding-radar:sample", () =>
    runRadarSample(`${publicOrigin()}/api/hyperliquid-funding-radar`),
  );
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

// Japan Large Holding Watch の無料の見本（直近3件）。料金所の外に置く。記録は枝 stake-data の stake.json
app.get("/api/japan-large-holding-watch/sample", async c => {
  const { result } = await cached("japan-large-holding-watch:sample", () =>
    runStakeWatchSample(`${publicOrigin()}/api/japan-large-holding-watch`),
  );
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

// Japan Tender Offer Watch の無料の見本（受付中で期限の近い3件と件数）。料金所の外に置く。記録は枝 tob-data の tob.json
app.get("/api/japan-tender-offer-watch/sample", async c => {
  const { result } = await cached("japan-tender-offer-watch:sample", () => runTenderSample(`${publicOrigin()}/api/japan-tender-offer-watch`));
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

// Japan Share Buyback Watch の無料の見本（件数と報告月の取得額の大きい3社）。料金所の外に置く。記録は枝 buyback-data の index.json
app.get("/api/japan-share-buyback-watch/sample", async c => {
  const { result } = await cached("japan-share-buyback-watch:sample", () => runBuybackSample(`${publicOrigin()}/api/japan-share-buyback-watch`));
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

// Japan Corporate Event Watch の無料の見本（直近3日の種類ごとの件数と新しい3件）。料金所の外に置く。記録は枝 event-data の events.json
app.get("/api/japan-corporate-event-watch/sample", async c => {
  const { result } = await cached("japan-corporate-event-watch:sample", () => runEventSample(`${publicOrigin()}/api/japan-corporate-event-watch`));
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

/**
 * 402 を返したとき・支払いの見出し付きのときに、日付・商品・経路ごとの数を1つ足す（CMD-36）。
 * 返事のあとで書く。失敗しても客への返事には影響しない。相手のアドレス・IP は保存しない。
 */
function countVisit(c: Context, slug: string, status: number, ref?: string | null) {
  try {
    const store = getVisitStatsStore();
    if (!store) return;
    const e = classifyVisit({
      product: slug,
      status,
      userAgent: c.req.header("user-agent") ?? null,
      clientHeader: c.req.header("x-shop-client") ?? null,
      paymentHeader: c.req.header("payment-signature") ?? c.req.header("x-payment") ?? null,
    });
    if (e && slug === "base-token-watch" && isSource(ref) && e.via === "direct") e.via = ref;
    if (e) runInBackground(() => store.record(e));
  } catch (e) {
    console.error("[visit-stats]", String(e));
  }
}

/**
 * 運営者用の読み取り窓口: 1日ごとの 402 の数（日本時間、既定は直近7日、最大62日）。
 * 数だけで相手の識別情報は含まないので、鍵なしで公開する（2026-12-20 Tarou 決定。日曜の成績表の定期タスクが秘密の値を持てずに読めるように）。
 */
app.get("/api/ops/visit-stats", async c => {
  const store = getVisitStatsStore();
  if (!store) return c.json({ error: "VISIT_STATS binding is missing." }, 503, { "cache-control": "no-store" });
  const n = Math.min(62, Math.max(1, Number.parseInt(c.req.query("days") ?? "7", 10) || 7));
  const days = lastDays(n);
  const rows = await store.read(days[0], days[days.length - 1]);
  return c.json(
    {
      timezone: "Asia/Tokyo",
      from: days[0],
      to: days[days.length - 1],
      columns: {
        r402: "402 を返した回数（除外前）",
        r402Human: "402 のうち名前のあるクローラー・監視・既知の巡回を除いたもの",
        payHeader: "支払いの見出し付きの呼び出し（除外前）",
        payHeaderHuman: "支払いの見出し付きのうちクローラー・巡回を除いたもの",
        paidOk: "支払いの見出し付きで品物を渡せた回数",
      },
      totals: dailyTotals(rows, days),
      rows,
      note: "払ったウォレットの数は売上記録（Notion）の購入者から数える。ここには相手の識別情報はない。",
    },
    200,
    { "cache-control": "no-store" },
  );
});

// Japan Company Financials の無料の見本（何社分あるかと1社の直近期）。料金所の外に置く。記録は枝 fin-data
app.get("/api/japan-company-financials/sample", async c => {
  const { result } = await cached("japan-company-financials:sample", () => runFinancialsSample(`${publicOrigin()}/api/japan-company-financials`));
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

// Japan Equity Offering Watch の無料の見本（直近30日の件数と希薄化の大きい3件）。料金所の外に置く。記録は枝 offer-data
app.get("/api/japan-equity-offering-watch/sample", async c => {
  const { result } = await cached("japan-equity-offering-watch:sample", () => runOfferSample(`${publicOrigin()}/api/japan-equity-offering-watch`));
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

// Japan Company Dossier の無料の見本（何社分あるかと、出来事の多い3社の件数）。料金所の外に置く。記録は枝 dossier-data
app.get("/api/japan-company-dossier/sample", async c => {
  const { result } = await cached("japan-company-dossier:sample", () => runDossierSample(`${publicOrigin()}/api/japan-company-dossier`));
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

// Japan Shareholder Map の無料の見本（何社分あるかと、1社の上位3株主と政策保有の数）。料金所の外に置く。記録は枝 holder-data
app.get("/api/japan-shareholder-map/sample", async c => {
  const { result } = await cached("japan-shareholder-map:sample", () => runShareholderMapSample(`${publicOrigin()}/api/japan-shareholder-map`));
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

// Japan Filing Feed の無料の見本（日ごとの件数と新しい5件の題名）。料金所の外に置く。記録は枝 filing-data
app.get("/api/japan-filing-feed/sample", async c => {
  const { result } = await cached("japan-filing-feed:sample", () => runFilingSample(`${publicOrigin()}/api/japan-filing-feed`));
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

// Japan Stock Screener の無料の見本（何社分あるか・使える項目・業種ごとの社数・ROE 上位3社）。料金所の外に置く。記録は枝 screen-data
app.get("/api/japan-stock-screener/sample", async c => {
  const { result } = await cached("japan-stock-screener:sample", () => runScreenerSample(`${publicOrigin()}/api/japan-stock-screener`));
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

// US IPO Pipeline の無料の見本（段階ごとの件数と、最近値決めした3社の名前と値段）。料金所の外に置く。記録は枝 us-ipo-data
app.get("/api/us-ipo-pipeline/sample", async c => {
  const { result } = await cached("us-ipo-pipeline:sample", () => runUsIpoSample(`${publicOrigin()}/api/us-ipo-pipeline`));
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

/** 商品1つ分の有料窓口。料金所（x402）を通った呼び出しだけ product.run まで届く */
function mountProduct(product: Product) {
  const path = productPath(product);
  const keys = Object.keys(product.bazaar.inputSchema.properties);
  // 料金所は最初の呼び出しで組み立てる（環境変数が入ってから）
  let gate: MiddlewareHandler | null = null;
  app.use(path, async (c, next) => {
    const checked = await product.preflight?.(c.req.raw);
    if (checked && "error" in checked) {
      return c.json({ code: "INVALID_QUERY", error: checked.error, charged: false }, 400);
    }
    if (!gate) {
      try {
        gate = paymentMiddleware(buildRoutes(product), sharedResourceServer());
      } catch (e) {
        return c.json({ error: (e as Error).message }, 500);
      }
    }
    const res = await gate(c, next);
    countVisit(c, product.slug, (res instanceof Response ? res : c.res).status, checked?.input.ref);
    return res;
  });
  const handler = async (c: Context) => {
    const input = await readInput(c.req.raw, keys);
    if ("error" in input) return c.json({ error: input.error }, 400);
    rememberTarget(
      nonceFromPaymentHeader(c.req.header("payment-signature") ?? c.req.header("x-payment") ?? null),
      withVia(product.omitTarget ? null : describeTarget(input), c.req.header("x-shop-client") ?? null),
    );
    const { result, hit } = await cached(cacheKey(product.slug, input), () => product.run(input), {
      ttlMs: TTL_BY_SLUG[product.slug],
    });
    return c.json(result.body as object, result.status as 200, { "x-cache": hit ? "HIT" : "MISS" });
  };
  app.get(path, handler);
  app.post(path, handler);
}
for (const p of PRODUCTS) mountProduct(p);

app.notFound(c => c.json({ error: "Not found." }, 404));

/** 定期実行（wrangler.toml の crons、5分ごと）: Hyperliquid の全市場を読み、新規上場の記録を進める */
async function scheduled(event: { scheduledTime?: number } | undefined, env: Bindings, ctx: ExecutionContext) {
  // 日本の商品のデータ更新を毎時起こす（GitHub の定時実行が間引かれるため。lib/shop/data-dispatch.ts）
  const token = env?.GH_DISPATCH_TOKEN;
  if (token && shouldDispatch(event?.scheduledTime)) {
    ctx.waitUntil(
      dispatchDataWorkflows(token)
        .then(r => {
          const bad = r.filter(x => !x.ok);
          if (bad.length) console.error("[data-dispatch]", JSON.stringify(bad));
          else console.log("[data-dispatch]", `ok ${r.length}`);
        })
        .catch(e => console.error("[data-dispatch]", String(e).replaceAll(token, "***"))),
    );
  }

  bindRadarStore(env);
  const store = getRadarStore();
  if (!store) {
    console.error("[radar] HL_RADAR binding is missing");
    return;
  }
  ctx.waitUntil(
    refreshRadar(store)
      .then(r => console.log("[radar]", JSON.stringify(r)))
      .catch(e => console.error("[radar]", String(e))),
  );
}

export { app };
export default { fetch: app.fetch, request: app.request, scheduled };
