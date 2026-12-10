/**
 * 売上の記録のテスト: npx tsx scripts/sales-test.ts
 * Notion には接続せず、送る中身を横取りして確かめる。
 */
import { x402ResourceServer } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { saleFromSettlement, notionPageBody, writeSale, attachSalesLog, type Sale } from "../lib/shop/sales-log";
import { describeTarget, nonceFromPaymentHeader, rememberTarget, withVia } from "../lib/shop/query-log";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};

const OWNER = "0xe0f8476aee274ca1dd3176949d5c277350a96238";
const BUYER = "0x1111b38c0942914fc8ea12063bc92dcd3b582222"; // 架空の外部客（実在の巡回ウォレット 0xc9c7… から 2026-11-25 に差し替え）
const TX = "0x9d482824ab3b5cb8e85af323bbd9a8292a6a8bbbbce156db7afcd2218c22a209";
const requirements = {
  scheme: "exact",
  network: "eip155:8453",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  amount: "20000",
  payTo: "0xCBD946D0Dc0AD404939f5868D8d6EFEdaDA0F7e3",
  maxTimeoutSeconds: 300,
  extra: { name: "USD Coin", version: "2" },
};
const payload = (url: string) => ({
  x402Version: 2,
  resource: { url, description: "", mimeType: "application/json" },
  accepted: requirements,
  payload: { signature: "0x" + "11".repeat(65), authorization: {} },
});
const ok = (payer = BUYER) => ({ success: true, transaction: TX, network: "eip155:8453", payer });

type Captured = { url: string; init: RequestInit };
function fakeFetch(status = 200, captured: Captured[] = []): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    captured.push({ url, init });
    return new Response(status === 200 ? "{}" : '{"message":"bad"}', { status });
  }) as unknown as typeof fetch;
}

(async () => {
  console.log("## 売上の中身");
  const at = new Date("2026-11-16T12:02:24Z"); // = 21:02:24 JST
  const s = saleFromSettlement(
    { result: ok(), requirements, paymentPayload: payload("https://mint-check.vercel.app/api/mint-check?address=0x1") } as never,
    at,
  )!;
  expect("商品名を URL のパスから引く", s.productName === "Mint Check");
  expect("金額 20000 → 0.02 USDC", s.amountUsdc === 0.02);
  expect("購入者は小文字にそろえる", s.payer === BUYER.toLowerCase());
  expect("取引とネットワーク", s.transaction === TX && s.network === "eip155:8453");
  expect("決済失敗は記録しない",
    saleFromSettlement({ result: { ...ok(), success: false }, requirements, paymentPayload: payload("https://x/api/mint-check") } as never) === null);
  const unknown = saleFromSettlement({ result: ok(), requirements, paymentPayload: payload("https://x/api/other") } as never)!;
  expect("知らないパスでも記録はする（商品名はパス）", unknown.productName === "/api/other");

  console.log("\n## Notion に送る中身");
  const body = notionPageBody(s, "ds-1", OWNER) as {
    parent: { type: string; data_source_id: string };
    properties: Record<string, any>;
  };
  expect("親は data source", body.parent.type === "data_source_id" && body.parent.data_source_id === "ds-1");
  expect("記録の名前は日本時間", body.properties["記録"].title[0].text.content === "2026-11-16 21:02 Mint Check");
  expect("日時は日本時間（+09:00）", body.properties["日時"].date.start === "2026-11-16T21:02:24+09:00");
  expect("外部客", body.properties["区分"].select.name === "外部客");
  expect("Basescan のリンク", body.properties["取引"].url === "https://basescan.org/tx/" + TX);
  expect("記録元は API自動", body.properties["記録元"].select.name === "API自動");
  const own = notionPageBody({ ...s, payer: OWNER } as Sale, "ds-1", OWNER.toUpperCase().replace("0X", "0x")) as any;
  expect("運営者の購入は「運営者」", own.properties["区分"].select.name === "運営者");
  const crawl = notionPageBody({ ...s, payer: "0xA1D1C0CF717402FF3651AA4873CCF96410B01978".replace("0X", "0x") } as Sale, "ds-1", OWNER) as any;
  expect("巡回ウォレット（完全一致・大文字）は「巡回」", crawl.properties["区分"].select.name === "巡回");
  const crawl2 = notionPageBody({ ...s, payer: "0x82cef1cd" + "0".repeat(26) + "5a6f86" } as Sale, "ds-1", OWNER) as any;
  expect("巡回ウォレット（先頭と末尾）は「巡回」", crawl2.properties["区分"].select.name === "巡回");
  const near = notionPageBody({ ...s, payer: "0x82cef1cd" + "0".repeat(26) + "5a6f87" } as Sale, "ds-1", OWNER) as any;
  expect("末尾が違えば外部客のまま", near.properties["区分"].select.name === "外部客");
  const eda6 = notionPageBody({ ...s, payer: "0xeda6e1203f26d0e68a0d57c10317ae03a093d776" } as Sale, "ds-1", OWNER) as any;
  expect("CMD-22 で巡回と判明した 0xeda6…d776 は「巡回」（2026-12-10）", eda6.properties["区分"].select.name === "巡回");

  console.log("\n## 経路の印 via=mcp（2026-12-10、CMD-25）");
  expect("正しい見出しなら via=mcp を足す", withVia("0xNFT", "x402-precheck-mcp/0.1.3") === "0xNFT via=mcp");
  expect("前後の空白は許す", withVia("0xNFT", " x402-precheck-mcp/1.20.0 ") === "0xNFT via=mcp");
  expect("照会対象がなくても印だけ残す", withVia(null, "x402-precheck-mcp/0.1.3") === "via=mcp");
  expect("見出しなしは今までどおり", withVia("0xNFT", null) === "0xNFT" && withVia("0xNFT", undefined) === "0xNFT");
  expect("形の違う見出しは捨てる（外の文字を入れない）",
    withVia("0xNFT", "x402-precheck-mcp/0.1.3; drop table") === "0xNFT" &&
    withVia("0xNFT", "other-client/1.0.0") === "0xNFT" &&
    withVia("0xNFT", "x402-precheck-mcp/latest") === "0xNFT");

  console.log("\n## 照会対象（2026-11-22）");
  expect("アドレスはそのまま", describeTarget({ address: "0xAbC", tokenId: null }) === "0xAbC");
  expect("tokenId は名前付きで足す", describeTarget({ address: "0xabc", tokenId: "7" }) === "0xabc tokenId=7");
  expect("URL は origin とパスだけ（クエリは捨てる）", describeTarget({ url: "https://seller.example/api/x?key=SECRET#a", method: "GET" }) === "url=https://seller.example/api/x method=GET");
  expect("空なら null", describeTarget({ address: null }) === null);
  const NONCE = "0x" + "ab".repeat(32);
  const header = Buffer.from(JSON.stringify({ x402Version: 2, payload: { authorization: { from: BUYER, nonce: NONCE.toUpperCase().replace("0X", "0x") } } })).toString("base64");
  expect("支払いの見出しから nonce を読む（小文字に）", nonceFromPaymentHeader(header) === NONCE);
  expect("壊れた見出しは null", nonceFromPaymentHeader("@@@") === null && nonceFromPaymentHeader(null) === null);
  rememberTarget(nonceFromPaymentHeader(header), "0xNFT");
  const withTarget = saleFromSettlement(
    { result: ok(), requirements, paymentPayload: { ...payload("https://mint-check.vercel.app/api/mint-check"), payload: { authorization: { nonce: NONCE } } } } as never,
    at,
  )!;
  expect("決済後の売上に照会対象が付く", withTarget.target === "0xNFT");
  expect("Notion の「照会対象」に入る", (notionPageBody(withTarget, "ds-1", OWNER) as any).properties["照会対象"].rich_text[0].text.content === "0xNFT");
  const again = saleFromSettlement({ result: ok(), requirements, paymentPayload: { ...payload("https://x/api/mint-check"), payload: { authorization: { nonce: NONCE } } } } as never)!;
  expect("一度使った照会対象は残らない", again.target === null);
  expect("照会対象がなければ空文字", (notionPageBody(s, "ds-1", OWNER) as any).properties["照会対象"].rich_text[0].text.content === "");

  console.log("\n## 書き込み");
  const saved = { ...process.env };
  delete process.env.NOTION_TOKEN;
  let calls: Captured[] = [];
  expect("キーがなければ何もしない", (await writeSale(s, fakeFetch(200, calls))) === false && calls.length === 0);
  process.env.NOTION_TOKEN = "secret_test";
  calls = [];
  expect("キーがあれば書く", (await writeSale(s, fakeFetch(200, calls))) === true && calls.length === 1);
  const h = calls[0].init.headers as Record<string, string>;
  expect("送り先と認証・版の指定", calls[0].url === "https://api.notion.com/v1/pages" && h.Authorization === "Bearer secret_test" && h["Notion-Version"] === "2025-09-03");
  expect("既定の売上記録に書く", JSON.parse(String(calls[0].init.body)).parent.data_source_id === "41bd7043-0798-81bb-92cc-000b06f6cd5f");
  const logs: string[] = [];
  const origErr = console.error;
  console.error = (...a: unknown[]) => logs.push(a.join(" "));
  expect("Notion が拒否しても例外を投げない", (await writeSale(s, fakeFetch(400))) === false);
  const throwing = (async () => { throw new Error("network down"); }) as unknown as typeof fetch;
  expect("通信できなくても例外を投げない", (await writeSale(s, throwing)) === false);
  console.error = origErr;
  expect("失敗はログに残す（キーは出さない）", logs.length === 2 && logs.every(l => l.startsWith("[sales-log]")) && !logs.join().includes("secret_test"));

  console.log("\n## 決済の流れの中で記録されるか");
  // 本物の料金所に代役のファシリテーターをつなぎ、決済を成立させる
  const network = "eip155:8453" as const;
  const fakeFacilitator = {
    async getSupported() { return { kinds: [{ x402Version: 2, scheme: "exact", network }], extensions: [], signers: {} }; },
    async verify() { return { isValid: true, payer: BUYER }; },
    async settle() { return ok(); },
  };
  const server = new x402ResourceServer(fakeFacilitator as never).register(network, new ExactEvmScheme());
  attachSalesLog(server);
  await server.initialize();
  const posted: Captured[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = fakeFetch(200, posted);
  const p = payload("https://mint-check.vercel.app/api/mint-check?address=0x1");
  const result = await server.settlePayment(p as never, requirements as never);
  await new Promise(r => setTimeout(r, 50)); // 待たずに書く分が終わるのを待つ
  globalThis.fetch = origFetch;
  expect("決済は成功のまま", result.success === true);
  expect("決済のあとで Notion に1件書いた", posted.length === 1 && posted[0].url === "https://api.notion.com/v1/pages");
  const sent = JSON.parse(String(posted[0]?.init.body ?? "{}"));
  expect("書いた中身は Mint Check・外部客・0.02",
    sent.properties?.["商品"]?.select?.name === "Mint Check" &&
      sent.properties?.["区分"]?.select?.name === "外部客" &&
      sent.properties?.["金額(USDC)"]?.number === 0.02);

  // Notion が落ちていても決済は成功する
  globalThis.fetch = (async () => { throw new Error("notion down"); }) as unknown as typeof fetch;
  console.error = () => {};
  const result2 = await server.settlePayment(p as never, requirements as never);
  await new Promise(r => setTimeout(r, 50));
  console.error = origErr;
  globalThis.fetch = origFetch;
  expect("Notion に書けなくても決済は成功のまま", result2.success === true);

  process.env = saved;
  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  if (failed) process.exitCode = 1;
})();
