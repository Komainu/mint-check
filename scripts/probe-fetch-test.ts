/** Workers 用の点検の送り方（makeFetchProber）を、偽の fetch で確かめる */
import { makeFetchProber } from "../lib/products/x402-seller-check/probe-fetch";

let failed = 0;
const expect = (name: string, ok: boolean) => {
  console.log(`${ok ? "OK" : "NG"}  ${name}`);
  if (!ok) failed++;
};

async function main() {
  let seen: { url: string; init: RequestInit } | null = null;
  const big = "x".repeat(70 * 1024);
  const fake = (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return new Response(big, { status: 402, headers: { "PAYMENT-REQUIRED": "abc", "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  const probe = makeFetchProber(fake);
  const r = await probe(new URL("https://seller.example/api/x"), "GET");
  expect("状態コードをそのまま返す", r.status === 402);
  expect("ヘッダー名は小文字", r.headers["payment-required"] === "abc");
  expect("本文は 64KB で切る", r.body.length === 64 * 1024);
  expect("リダイレクトを追わない", seen!.init.redirect === "manual");
  expect("GET は本文なし", seen!.init.body === undefined);
  expect("8秒で打ち切る仕組みがある", seen!.init.signal instanceof AbortSignal);

  await probe(new URL("https://seller.example/api/x"), "POST");
  expect("POST は {} を送る", seen!.init.method === "POST" && seen!.init.body === "{}");

  const small = makeFetchProber((async () => new Response("hello", { status: 200 })) as unknown as typeof fetch);
  expect("小さい本文はそのまま", (await small(new URL("https://a.example/"), "GET")).body === "hello");

  const broken = makeFetchProber((async () => {
    throw new TypeError("network");
  }) as unknown as typeof fetch);
  let threw = false;
  try {
    await broken(new URL("https://a.example/"), "GET");
  } catch {
    threw = true;
  }
  expect("届かなければ例外（呼び出し側が「届かない・課金なし」にする）", threw);

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  process.exit(failed ? 1 : 0);
}
void main();
