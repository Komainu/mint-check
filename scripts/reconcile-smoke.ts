/** 公開前に、利用予定のRPCが見本を読み取れるか確認。購入・署名・秘密情報の出力なし。 */
import assert from "node:assert/strict";
import { run } from "../lib/products/base-usdc-reconcile/rpc";
import { historical } from "../lib/products/base-usdc-reconcile/product";
import fixture from "../lib/products/base-usdc-reconcile/fixture.json";

async function main() {
  for (const radius of [5, 30, 300]) {
    const start = Date.now();
    const { status, body } = await run({ ...fixture.q, radiusSec: String(radius) });
    const { code, candidates, count } = body as Record<string, unknown>;
    assert.equal(status, 200, String(code));
    assert.deepEqual(candidates, historical(radius).candidates);
    console.log(radius + "秒 " + count + "件一致 " + (Date.now() - start) + "ms");
  }
}
main().catch(() => {
  console.error(
    "RPCで実例を再現できませんでした。通信、safe、バッチ・ログの範囲制限、データの一致を確認してください。",
  );
  process.exitCode = 1;
});
