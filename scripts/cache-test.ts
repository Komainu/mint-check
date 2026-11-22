/** 結果の使い回しのテスト: npx tsx scripts/cache-test.ts */
import { cacheKey, cached, clearCache } from "../lib/shop/result-cache";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};

async function main() {
  let t = 1_000_000;
  const now = () => t;
  let calls = 0;
  const ok = async () => {
    calls++;
    return { status: 200, body: { n: calls } };
  };

  expect("アドレスは大文字小文字をそろえる", cacheKey("mint-check", { address: "0xABCDEF0000000000000000000000000000000001" }) === cacheKey("mint-check", { address: "0xabcdef0000000000000000000000000000000001" }));
  expect("URL のパスは区別する", cacheKey("x402-seller-check", { url: "https://a.io/API" }) !== cacheKey("x402-seller-check", { url: "https://a.io/api" }));
  expect("商品が違えば別", cacheKey("a", { address: "0x1" }) !== cacheKey("b", { address: "0x1" }));

  clearCache();
  const a = await cached("k", ok, { now });
  const b = await cached("k", ok, { now });
  expect("1回目は点検、2回目は使い回し", !a.hit && b.hit && calls === 1 && (b.result.body as any).n === 1);
  t += 61_000;
  const c = await cached("k", ok, { now });
  expect("60秒を過ぎたら点検し直す", !c.hit && calls === 2);

  clearCache();
  calls = 0;
  const bad = async () => {
    calls++;
    return { status: 400, body: { error: "x" } };
  };
  await cached("e", bad, { now });
  const e2 = await cached("e", bad, { now });
  expect("エラーは使い回さない", !e2.hit && calls === 2);

  clearCache();
  calls = 0;
  let release!: () => void;
  const slow = () =>
    new Promise<{ status: number; body: unknown }>(r => {
      calls++;
      release = () => r({ status: 200, body: { slow: true } });
    });
  const p1 = cached("s", slow, { now });
  const p2 = cached("s", slow, { now });
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  expect("同時に来た同じ点検は1回で共有", calls === 1 && !r1.hit && r2.hit);

  clearCache();
  calls = 0;
  const boom = async () => {
    calls++;
    throw new Error("rpc down");
  };
  let threw = false;
  try {
    await cached("x", boom, { now });
  } catch {
    threw = true;
  }
  const after = await cached("x", ok, { now });
  expect("例外は呼び出し元へ返し、次は点検し直す", threw && !after.hit);

  clearCache();
  calls = 0;
  await cached("z", ok, { now, ttlMs: 0 });
  const z = await cached("z", ok, { now, ttlMs: 0 });
  expect("TTL 0（Seller Check）は使い回さない", !z.hit && calls === 2);

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  process.exit(failed ? 1 : 0);
}
void main();
