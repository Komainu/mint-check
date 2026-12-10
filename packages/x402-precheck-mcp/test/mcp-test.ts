import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.ts";
import { Spending, VERSION, callProduct, quickCheck, type FetchLike } from "../src/core.ts";
import { x402Client } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

let fails = 0;
const expect = (name: string, ok: boolean) => {
  console.log(`${ok ? "OK" : "NG"} ${name}`);
  if (!ok) fails++;
};
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAYTO = "0x1111111111111111111111111111111111111111";
const terms = (over: Record<string, unknown> = {}, acc: Record<string, unknown> = {}) => ({
  x402Version: 2,
  resource: { url: "https://seller.example/api/x", description: "demo" },
  accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: USDC, payTo: PAYTO, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" }, ...acc }],
  extensions: { bazaar: { info: {} } },
  ...over,
});
const asHeader = (t: unknown): FetchLike => async () =>
  new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(t)).toString("base64") } });

console.log("## quick check");
let r = await quickCheck("https://seller.example/api/x", "GET", asHeader(terms()));
expect("健全な 402 は fail 0・warn 0", r.summary.fail === 0 && r.summary.warn === 0 && r.termsIn === "header");
expect("USD の値段を出す", r.accepts[0].priceUsd === 0.01 && r.accepts[0].officialUsdc);
r = await quickCheck("https://seller.example/api/x", "GET", asHeader(terms({}, { asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA0291f" })));
expect("偽 USDC は fail", r.findings.some(f => f.id === "accepts[0].asset" && f.status === "fail"));
r = await quickCheck("https://seller.example/api/x", "GET", asHeader(terms({}, { payTo: "0x" + "0".repeat(40) })));
expect("ゼロアドレスは fail", r.findings.some(f => f.id === "accepts[0].payTo" && f.status === "fail"));
r = await quickCheck("https://seller.example/api/x", "GET", async () => new Response(JSON.stringify(terms()), { status: 402 }));
expect("v2 の条件が本文だけなら fail", r.termsIn === "body" && r.findings.some(f => f.id === "termsInHeader"));
r = await quickCheck("https://seller.example/api/x", "GET", asHeader(terms({ extensions: {}, resource: { url: "https://seller.example/api/x", description: "x".repeat(501) } })));
expect("Bazaar 拡張なしは warn、説明文 501 字は fail", r.findings.some(f => f.id === "bazaar" && f.status === "warn") && r.findings.some(f => f.id === "description" && f.status === "fail"));
r = await quickCheck("https://seller.example/api/x", "GET", async () => new Response("ok", { status: 200 }));
expect("402 でなければ fail", r.findings.some(f => f.id === "status402" && f.status === "fail"));
r = await quickCheck("http://seller.example/api/x", "GET", asHeader(terms()));
expect("https 以外は通信せずに fail", r.httpStatus === null && r.summary.fail === 1);
r = await quickCheck("https://seller.example/api/x", "GET", async () => { throw new Error("ECONNREFUSED"); });
expect("届かなければ fail", r.findings.some(f => f.id === "reachable"));

console.log("\n## MCP サーバー");
const calls: string[] = [];
const clientHeaders: Array<string | null> = [];
const paidFetch: FetchLike = async (url, init) => {
  calls.push(url);
  clientHeaders.push(new Headers(init?.headers).get("x-shop-client"));
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
};
async function connect(opts: Partial<Parameters<typeof createServer>[0]> = {}) {
  const server = createServer({ shopUrl: "https://shop.example", paidFetch, maxPerCallUsd: 0.05, maxTotalUsd: 0.03, freeFetch: asHeader(terms()), ...opts });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const c = await connect();
const tools = (await c.listTools()).tools.map(t => t.name).sort();
expect("4つの道具を出す", JSON.stringify(tools) === JSON.stringify(["mint_check", "tokenized_stock_check", "x402_quick_check", "x402_seller_check"]));
const q = await c.callTool({ name: "x402_quick_check", arguments: { url: "https://seller.example/api/x" } });
const qj = JSON.parse((q.content as Array<{ text: string }>)[0].text);
expect("無料の道具は支払わずに結果を返す", qj.summary.fail === 0 && calls.length === 0);
const m = await c.callTool({ name: "mint_check", arguments: { address: "0x9e7a06c281355f60570e47a12650c89fe1d36ff3", tokenId: "1" } });
expect("有料の道具は店の窓口を呼ぶ", !m.isError && calls[0] === "https://shop.example/api/mint-check?address=0x9e7a06c281355f60570e47a12650c89fe1d36ff3&tokenId=1");
expect("有料の道具は経路の印 x-shop-client を付ける", clientHeaders[0] === `x402-precheck-mcp/${VERSION}` && /^x402-precheck-mcp\/\d+\.\d+\.\d+$/.test(clientHeaders[0] ?? ""));
await c.callTool({ name: "tokenized_stock_check", arguments: { address: "0xb20000000000000000000078ee7ce2fE4908108C" } });
const over = await c.callTool({ name: "x402_seller_check", arguments: { url: "https://seller.example/api/x" } });
expect("合計の上限（$0.03）を超える呼び出しは止める", !!over.isError && calls.length === 2 && String((over.content as Array<{ text: string }>)[0].text).includes("X402_MAX_TOTAL_USD"));
const bad = await c.callTool({ name: "mint_check", arguments: { address: "nope" } });
expect("不正なアドレスは店を呼ばずに断る", !!bad.isError && calls.length === 2);
const noWallet = await connect({ paidFetch: null });
const nw = await noWallet.callTool({ name: "x402_seller_check", arguments: { url: "https://seller.example/api/x" } });
expect("財布がなければ値段と設定方法を返し、支払わない", !!nw.isError && String((nw.content as Array<{ text: string }>)[0].text).includes("X402_PRIVATE_KEY"));
const cap = await connect({ maxPerCallUsd: 0.015 });
const capped = await cap.callTool({ name: "mint_check", arguments: { address: "0x9e7a06c281355f60570e47a12650c89fe1d36ff3" } });
expect("1回の上限より高い商品は呼ばない", !!capped.isError && calls.length === 2);
const fail = await connect({ paidFetch: async () => new Response("bad gateway", { status: 502 }) });
const f = await fail.callTool({ name: "tokenized_stock_check", arguments: { address: "0xb20000000000000000000078ee7ce2fE4908108C" } });
expect("店が失敗したらエラーとして返す", !!f.isError && String((f.content as Array<{ text: string }>)[0].text).includes("502"));

console.log("\n## 支払い付きの呼び直しでも経路の印が残る（実際の支払いはしない）");
{
  // 偽の売り手: 1回目は 402、支払い署名付きの2回目は 200。署名は使い捨ての鍵で作るだけで、送金はしない
  const seen: Array<{ paid: boolean; client: string | null }> = [];
  const seller = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const paid = req.headers.has("payment-signature") || req.headers.has("x-payment");
    seen.push({ paid, client: req.headers.get("x-shop-client") });
    if (!paid) {
      const t = terms({ resource: { url: req.url, description: "demo" } });
      return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(t)).toString("base64") } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const client = new x402Client();
  registerExactEvmScheme(client, { signer: privateKeyToAccount(generatePrivateKey()), networks: ["eip155:8453"] });
  const wrapped = wrapFetchWithPayment(seller as typeof fetch, client) as FetchLike;
  const out = await callProduct("mint_check", { address: "0x9e7a06c281355f60570e47a12650c89fe1d36ff3" }, { shopUrl: "https://shop.example", paidFetch: wrapped, maxPerCallUsd: 0.05, maxTotalUsd: 1 }, new Spending({ maxPerCallUsd: 0.05, maxTotalUsd: 1 }));
  const second = seen.find(s => s.paid);
  expect("402 のあと支払い署名付きで呼び直す", out.ok && seen.length === 2 && !!second);
  expect("呼び直しにも x-shop-client が残る", second?.client === `x402-precheck-mcp/${VERSION}`);
}

console.log(fails ? `\n${fails} 件失敗` : "\nすべて通過");
process.exit(fails ? 1 : 0);
