/** Base Builder Code: 未設定なら402は今まで通り、設定すれば builder-code 拡張が付く */
import assert from "node:assert/strict";
import { getBuilderCode } from "../lib/shop/builder-code";
import { buildRouteConfig } from "../lib/shop/catalog";
import { PRODUCTS as products } from "../lib/products";

process.env.PAY_TO = process.env.PAY_TO || "0x" + "1".repeat(40);
assert.equal(getBuilderCode({}), null);
assert.equal(getBuilderCode({ BASE_BUILDER_CODE: "  " }), null);
assert.equal(getBuilderCode({ BASE_BUILDER_CODE: "Bad-Code" }), null);
assert.equal(getBuilderCode({ BASE_BUILDER_CODE: "x".repeat(33) }), null);
assert.equal(getBuilderCode({ BASE_BUILDER_CODE: " bc_ai_agent_shop " }), "bc_ai_agent_shop");


delete process.env.BASE_BUILDER_CODE;
const before = buildRouteConfig(products[0]);
assert.ok(!("builder-code" in before.extensions), "未設定なら付けない");

process.env.BASE_BUILDER_CODE = "bc_ai_agent_shop";
const after = buildRouteConfig(products[0]) as any;
assert.equal(after.extensions["builder-code"].info.a, "bc_ai_agent_shop");
assert.ok(after.extensions.bazaar, "Bazaar の掲載情報はそのまま");

console.log("builder-code-test: OK");
