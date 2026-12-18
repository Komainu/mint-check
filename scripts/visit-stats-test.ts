/** 「店に来たが払わなかった」回数の記録（CMD-36）の試験。外部には繋がない（料金所の初期化を除く） */
process.env.PAY_TO = "0xCBD946D0Dc0AD404939f5868D8d6EFEdaDA0F7e3";
// 料金所は練習用の設定にし、ファシリテーターへの問い合わせは偽の返事で済ませる（外部に繋がない）
process.env.X402_NETWORK = "eip155:84532";
process.env.FACILITATOR_URL = "https://facilitator.invalid";
delete process.env.CDP_API_KEY_ID;
delete process.env.CDP_API_KEY_SECRET;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://facilitator.invalid/supported"))
    return Response.json({ kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:84532" }], extensions: [], signers: {} });
  if (url.startsWith("https://facilitator.invalid")) return new Response("no", { status: 500 });
  return realFetch(input, init);
}) as typeof fetch;
delete process.env.PUBLIC_ORIGIN;
delete process.env.STATS_TOKEN;

import {
  classifyVisit,
  dailyTotals,
  handleStatsRequest,
  isNamedCrawlerUA,
  jstDay,
  lastDays,
  memoryKeyValueStorage,
  parseEvent,
  payerFromPaymentHeader,
  setVisitStatsStore,
  storageStatsStore,
  tokenMatches,
  durableObjectStatsStore,
  type VisitEvent,
} from "../lib/shop/visit-stats";
import { VisitStatsDO } from "../worker/visit-stats-do";
import { setBackgroundRunner } from "../lib/shop/background";

let failed = 0;
const expect = (name: string, ok: boolean) => {
  console.log(`${ok ? "OK" : "NG"}  ${name}`);
  if (!ok) failed++;
};

const header = (from: string) =>
  Buffer.from(JSON.stringify({ x402Version: 2, payload: { authorization: { from, nonce: "0xabc" } } })).toString("base64");
const HUMAN = "0x1111111111111111111111111111111111111111";
const CRAWLER = "0xeda6e1203f26d0e68a0d57c10317ae03a093d776"; // CRAWLER_FULL にある巡回

async function main() {
  // --- 見分け
  expect("Googlebot はクローラー", isNamedCrawlerUA("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"));
  expect("UptimeRobot は監視", isNamedCrawlerUA("Mozilla/5.0+(compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)"));
  expect("x402scan はクローラー", isNamedCrawlerUA("x402scan-indexer/1.0"));
  expect("node（名乗らない）は除かない", !isNamedCrawlerUA("node"));
  expect("python-requests は除かない", !isNamedCrawlerUA("python-requests/2.32.3"));
  expect("UA なしは除かない", !isNamedCrawlerUA(null));
  expect("支払いの見出しから払う人", payerFromPaymentHeader(header(HUMAN.toUpperCase().replace("0X", "0x"))) === HUMAN);
  expect("壊れた見出しは null", payerFromPaymentHeader("not-base64!!") === null);
  expect("日本時間の日付（UTC 15:00 は翌日）", jstDay(Date.UTC(2026, 11, 17, 15, 0)) === "2026-12-18");

  const now = Date.UTC(2026, 11, 18, 3, 0);
  const e402 = classifyVisit({ product: "mint-check", status: 402, userAgent: "node", now });
  expect("402 は数える（直接・人）", e402?.is402 === true && e402.via === "direct" && e402.crawler === false && e402.day === "2026-12-18");
  expect("200 で支払いなしは数えない", classifyVisit({ product: "mint-check", status: 200, now }) === null);
  expect("400 で支払いなしは数えない", classifyVisit({ product: "mint-check", status: 400, now }) === null);
  const mcp = classifyVisit({ product: "mint-check", status: 402, clientHeader: "x402-precheck-mcp/0.1.3", now });
  expect("MCP の印は via=mcp", mcp?.via === "mcp");
  expect("おかしな印は direct", classifyVisit({ product: "mint-check", status: 402, clientHeader: "x402-precheck-mcp/evil", now })?.via === "direct");
  const paid = classifyVisit({ product: "mint-check", status: 200, paymentHeader: header(HUMAN), now });
  expect("支払い付きで 200 は paidOk", paid?.hasPayment === true && paid.paidOk === true && paid.is402 === false && !paid.crawler);
  const paidCrawler = classifyVisit({ product: "mint-check", status: 200, paymentHeader: header(CRAWLER), now });
  expect("既知の巡回の支払いはクローラー扱い", paidCrawler?.crawler === true);
  const failedPay = classifyVisit({ product: "mint-check", status: 402, paymentHeader: header(HUMAN), now });
  expect("支払い付きで 402（検証失敗）は paidOk ではない", failedPay?.is402 === true && failedPay.paidOk === false);
  const bot = classifyVisit({ product: "x402-seller-check", status: 402, userAgent: "GPTBot/1.2", now });
  expect("名前のあるボットの 402 はクローラー", bot?.crawler === true);

  // --- 置き場所
  const kv = memoryKeyValueStorage();
  const store = storageStatsStore(kv);
  for (const e of [e402, e402, mcp, paid, paidCrawler, failedPay, bot]) await store.record(e as VisitEvent);
  const yesterday = classifyVisit({ product: "mint-check", status: 402, now: now - 86400_000 })!;
  await store.record(yesterday);
  const rows = await store.read("2026-12-18", "2026-12-18");
  const direct = rows.find(r => r.product === "mint-check" && r.via === "direct");
  expect("直接の 402 は 3（人2＋支払い失敗1）", direct?.r402 === 3 && direct.r402Human === 3);
  expect("支払い付きは 3（巡回を除くと 2）", direct?.payHeader === 3 && direct.payHeaderHuman === 2);
  expect("品物を渡せたのは 2", direct?.paidOk === 2);
  const viaMcp = rows.find(r => r.product === "mint-check" && r.via === "mcp");
  expect("MCP 経由は別の行", viaMcp?.r402 === 1);
  const sc = rows.find(r => r.product === "x402-seller-check");
  expect("ボットの 402 は除外後に入らない", sc?.r402 === 1 && sc.r402Human === 0);
  expect("前日の行は範囲外", rows.every(r => r.day === "2026-12-18"));
  const two = await store.read("2026-12-17", "2026-12-18");
  expect("2日分を読むと前日も入る", two.some(r => r.day === "2026-12-17"));
  expect("相手のアドレスは保存しない", ![...kv.map.entries()].some(([k, v]) => (k + JSON.stringify(v)).includes("0x")));

  const days = lastDays(3, now);
  expect("直近3日の日付", JSON.stringify(days) === JSON.stringify(["2026-12-16", "2026-12-17", "2026-12-18"]));
  const totals = dailyTotals(two, days);
  expect("記録のない日も 0 で並ぶ", totals[0].r402 === 0 && totals[1].r402 === 1 && totals[2].r402 === 5 && totals[2].r402Human === 4);

  // --- Durable Object の中身
  expect("形の合わない記録は捨てる", parseEvent({ ...e402, product: "../x" }) === null && parseEvent({ ...e402, via: "x" }) === null);
  const doStorage = memoryKeyValueStorage();
  const obj = new VisitStatsDO({ storage: doStorage });
  const ns = { idFromName: (n: string) => n, get: () => ({ fetch: (u: string, init?: RequestInit) => obj.fetch(new Request(u, init)) }) };
  const doStore = durableObjectStatsStore(ns);
  await doStore.record(e402!);
  await doStore.record(bot!);
  const doRows = await doStore.read("2026-12-18", "2026-12-18");
  expect("Durable Object 経由で書いて読める", doRows.length === 2 && doRows.find(r => r.product === "mint-check")?.r402 === 1);
  const bad = await handleStatsRequest(doStorage, new Request("https://visit-stats/record", { method: "POST", body: "{}" }));
  expect("Durable Object はおかしな記録を 400 で断る", bad.status === 400);

  // --- 店（Workers 版）につないだとき
  const tasks: Promise<unknown>[] = [];
  setBackgroundRunner(t => tasks.push(t()));
  const shopKv = memoryKeyValueStorage();
  setVisitStatsStore(storageStatsStore(shopKv));
  const { app } = await import("../worker/index");
  setBackgroundRunner(t => tasks.push(t())); // worker/index が差し替えるので、読み込みのあとで戻す
  const ORIGIN = "https://ai-agent-shop.example.workers.dev";
  const r = await app.request(`${ORIGIN}/api/mint-check?address=0x9e7a06c281355f60570e47a12650c89fe1d36ff3`, {
    headers: { "user-agent": "node", "x-shop-client": "x402-precheck-mcp/0.1.3" },
  });
  await Promise.all(tasks);
  const today = jstDay(Date.now());
  const shopRows = await storageStatsStore(shopKv).read(today, today);
  expect("支払いなしの呼び出しは 402", r.status === 402);
  expect("店で 402 を返すと数が1増える（via=mcp・人）", shopRows.some(x => x.product === "mint-check" && x.via === "mcp" && x.r402 === 1 && x.r402Human === 1));
  const r2 = await app.request(`${ORIGIN}/api/x402-seller-check?url=https://example.com/api`, { headers: { "user-agent": "GPTBot/1.2" } });
  await Promise.all(tasks);
  const rows2 = await storageStatsStore(shopKv).read(today, today);
  expect("ボットの 402 は除外前だけ増える", r2.status === 402 && rows2.some(x => x.product === "x402-seller-check" && x.r402 === 1 && x.r402Human === 0));
  const before = shopKv.map.size;
  await app.request(`${ORIGIN}/SKILL.md`);
  await Promise.all(tasks);
  expect("有料窓口以外は数えない", shopKv.map.size === before);

  const ops = (h?: Record<string, string>, env?: Record<string, unknown>) =>
    app.request(`${ORIGIN}/api/ops/visit-stats?days=3`, { headers: h }, env);
  expect("鍵が未設定なら 404", (await ops({ authorization: "Bearer x" })).status === 404);
  expect("鍵が違えば 404", (await ops({ authorization: "Bearer wrong" }, { STATS_TOKEN: "s3cret-token" })).status === 404);
  expect("鍵なしは 404", (await ops(undefined, { STATS_TOKEN: "s3cret-token" })).status === 404);
  const okRes = await ops({ authorization: "Bearer s3cret-token" }, { STATS_TOKEN: "s3cret-token" });
  const body = (await okRes.json()) as any;
  expect("鍵が合えば 200 で3日分の合計", okRes.status === 200 && body.totals?.length === 3 && body.timezone === "Asia/Tokyo");
  expect("読み取りは保存しない（no-store）", okRes.headers.get("cache-control") === "no-store");
  expect("鍵の照合", tokenMatches("abc", "abc") && !tokenMatches("abc", "abcd") && !tokenMatches("", "") && !tokenMatches("a", undefined));

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  process.exit(failed ? 1 : 0);
}
void main();
