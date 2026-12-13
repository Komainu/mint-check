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
import { runRadarSample } from "../lib/products/hyperliquid-funding-radar/product";
import { kvStore, getRadarStore, refreshRadar, setRadarStore, type KvLike } from "../lib/products/hyperliquid-funding-radar/store";
import { runStakeWatchSample } from "../lib/products/japan-large-holding-watch/product";
import {
  getStakeStore,
  isStakeSyncTick,
  kvStakeStore,
  setStakeStore,
  syncStakeWatch,
  type KvLike as StakeKvLike,
} from "../lib/products/japan-large-holding-watch/store";

type Bindings = { HL_RADAR?: KvLike };

/** Hyperliquid Funding Radar と Japan Large Holding Watch の記録の置き場所（同じ KV、別の鍵）を、バインディングがあるときだけつなぐ */
function bindRadarStore(env: Bindings | undefined) {
  if (env?.HL_RADAR && !getRadarStore()) setRadarStore(kvStore(env.HL_RADAR));
  if (env?.HL_RADAR && !getStakeStore()) setStakeStore(kvStakeStore(env.HL_RADAR as unknown as StakeKvLike));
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
      stakeWatch: await stakeHealth(),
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

/** health 用: 大量保有報告書の同期の状態（読むだけ） */
async function stakeHealth() {
  try {
    const m = await getStakeStore()?.getMeta();
    if (!m) return { keySet: !!process.env.EDINET_API_KEY, lastSyncAt: null };
    const days = Object.values(m.days);
    return {
      keySet: !!process.env.EDINET_API_KEY,
      lastSyncAt: m.lastSyncAt ? new Date(m.lastSyncAt).toISOString() : null,
      daysListed: days.length,
      filings: days.reduce((n, d) => n + d.count, 0),
      pending: days.reduce((n, d) => n + d.pending, 0),
      lastError: m.lastError ? "yes" : null,
    };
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

// Hyperliquid Funding Radar の無料の見本（上位3件）。料金所の外に置く
app.get("/api/hyperliquid-funding-radar/sample", async c => {
  const { result } = await cached("hyperliquid-funding-radar:sample", () =>
    runRadarSample(`${publicOrigin()}/api/hyperliquid-funding-radar`),
  );
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

// Japan Large Holding Watch の無料の見本（直近3件）。料金所の外に置く
app.get("/api/japan-large-holding-watch/sample", async c => {
  const { result } = await cached("japan-large-holding-watch:sample", () =>
    runStakeWatchSample(`${publicOrigin()}/api/japan-large-holding-watch`),
  );
  return c.json(result.body as object, result.status as 200, { ...PUBLIC_HEADERS, "cache-control": "public, max-age=60" });
});

/** 商品1つ分の有料窓口。料金所（x402）を通った呼び出しだけ product.run まで届く */
function mountProduct(product: Product) {
  const path = productPath(product);
  const keys = Object.keys(product.bazaar.inputSchema.properties);
  // 料金所は最初の呼び出しで組み立てる（環境変数が入ってから）
  let gate: MiddlewareHandler | null = null;
  app.use(path, async (c, next) => {
    if (!gate) {
      try {
        gate = paymentMiddleware(buildRoutes(product), sharedResourceServer());
      } catch (e) {
        return c.json({ error: (e as Error).message }, 500);
      }
    }
    return gate(c, next);
  });
  const handler = async (c: Context) => {
    const input = await readInput(c.req.raw, keys);
    if ("error" in input) return c.json({ error: input.error }, 400);
    rememberTarget(
      nonceFromPaymentHeader(c.req.header("payment-signature") ?? c.req.header("x-payment") ?? null),
      withVia(describeTarget(input), c.req.header("x-shop-client") ?? null),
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

/**
 * 定期実行（wrangler.toml の crons、5分ごと）:
 * - Hyperliquid の全市場を読み、新規上場の記録を進める（毎回）
 * - EDINET の大量保有報告書を同期する（10分に1回。鍵 EDINET_API_KEY がないときは何もしない）
 */
async function scheduled(event: { scheduledTime?: number } | undefined, env: Bindings, ctx: ExecutionContext) {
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
  const stake = getStakeStore();
  const apiKey = process.env.EDINET_API_KEY;
  if (stake && apiKey && isStakeSyncTick(event?.scheduledTime ?? Date.now())) {
    ctx.waitUntil(
      syncStakeWatch(stake, { apiKey })
        .then(r => console.log("[stake]", JSON.stringify(r)))
        .catch(e => console.error("[stake]", String(e))),
    );
  }
}

export { app };
export default { fetch: app.fetch, request: app.request, scheduled };
