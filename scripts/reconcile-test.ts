/** 実際の料金所を通す。外部通信と決済はすべて代役。 */
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { parse, TRANSFER, USDC } from "../lib/products/base-usdc-reconcile/input";
import { reconcile, seconds, bounds } from "../lib/products/base-usdc-reconcile/reconcile";
import { run as read, decodeLogs, reconcileRpcUrl } from "../lib/products/base-usdc-reconcile/rpc";
import { baseUsdcReconcile, historical } from "../lib/products/base-usdc-reconcile/product";
import fixture from "../lib/products/base-usdc-reconcile/fixture.json";
import { clearCache, TTL_BY_SLUG } from "../lib/shop/result-cache";
import { takeTarget } from "../lib/shop/query-log";
const q = fixture.q,
  origin = "https://shop.invalid",
  url = origin + "/api/base-usdc-reconcile";
const hex = (v: number) => "0x" + v.toString(16);
const word = (s: string) => "0x" + s.slice(2).padStart(64, "0");
const events = fixture.events.map(([n, i, h]) => ({
  address: USDC,
  topics: [TRANSFER, word(q.sender), word(q.recipient)],
  blockNumber: hex(Number(n)),
  blockHash: word(hex(Number(n))),
  logIndex: hex(Number(i)),
  transactionHash: h,
  data: word(hex(2000)),
  removed: false,
}));
let count = 0;
function check(label: string, ok: boolean) {
  assert.ok(ok, label);
  count++;
  console.log("OK  " + label);
}
async function main() {
  process.env.BASE_RPC_URL = "https://shared.invalid";
  delete process.env.USDC_RECONCILE_RPC_URL;
  check("専用設定がなければ店の共通RPC", reconcileRpcUrl() === "https://shared.invalid");
  const query = parse(q);
  if (typeof query === "string") throw Error(query);
  check(
    "売上の照会対象とキャッシュを無効化",
    baseUsdcReconcile.omitTarget === true && TTL_BY_SLUG[baseUsdcReconcile.slug] === 0,
  );
  for (const [radius, n] of [
    [5, 1],
    [30, 5],
    [300, 90],
  ])
    check("実例 " + radius + "秒", historical(radius).count === n);
  const edge = bounds(query);
  const hit = decodeLogs(query, events)[0];
  const both = reconcile(query, [
    { ...hit, block: edge.firstBlock },
    { ...hit, block: edge.lastBlock },
    { ...hit, block: edge.lastBlock + 1 },
  ]).body as any;
  check("開始は含み終了を除く。同じ取引に複数ログ", both.count === 2 && both.transactionCount === 1);
  check("送金額は最小単位で照合", decodeLogs({ ...query, amountAtomic: "2001" }, events).length === 0);
  for (const s of [q.recipient, "0x" + "0".repeat(40)])
    check(
      "発行と自己送金を除外",
      decodeLogs({ ...query, sender: undefined }, [{ ...events[0], topics: [TRANSFER, word(s), word(q.recipient)] }])
        .length === 0,
    );
  const network = "eip155:8453",
    payer = "0x" + "1".repeat(40);
  Object.assign(process.env, {
    PUBLIC_ORIGIN: origin,
    PAY_TO: "0x" + "2".repeat(40),
    X402_NETWORK: network,
    FACILITATOR_URL: "https://facilitator.invalid",
    USDC_RECONCILE_RPC_URL: "https://rpc.invalid",
  });
  for (const k of ["CDP_API_KEY_ID", "CDP_API_KEY_SECRET", "NOTION_TOKEN"]) delete process.env[k];
  check("19号専用の設定があれば優先", reconcileRpcUrl() === "https://rpc.invalid");
  let verifies = 0,
    reads = 0,
    fault = "";
  const payments: string[] = [];
  const now = Math.floor(Date.now() / 1000);
  globalThis.fetch = async (resource, init) => {
    const u = String(resource);
    if (u === "https://facilitator.invalid/supported")
      return Response.json({ kinds: [{ x402Version: 2, scheme: "exact", network }], extensions: [], signers: {} });
    if (u === "https://facilitator.invalid/verify") {
      verifies++;
      return Response.json({ isValid: true, payer });
    }
    if (u === "https://facilitator.invalid/settle") {
      payments.push(JSON.parse(String(init?.body)).paymentRequirements.amount);
      return Response.json({ success: true, network, payer, transaction: "0x" + "a".repeat(64) });
    }
    assert.equal(u, process.env.USDC_RECONCILE_RPC_URL);
    if (fault.startsWith("index")) assert.equal(u, "https://base-mainnet.g.alchemy.com/v2/test");
    assert.equal(init?.redirect, "manual");
    if (fault === "redirect")
      return new Response(null, { status: 307, headers: { location: "https://redirect.invalid" } });
    reads++;
    if (fault === "rate") return new Response(null, { status: 429 });
    const request = JSON.parse(String(init?.body));
    if (Array.isArray(request)) {
      const batch = request.map(({ id, method, params }) => {
        if (method === "eth_chainId") return { id, jsonrpc: "2.0", result: fault === "chain" ? "0x1" : "0x2105" };
        assert.equal(method, "eth_getBlockByNumber");
        const safe = params[0] === "safe",
          n = safe ? (fault === "wait" ? edge.lastBlock : 78000000) : Number(params[0]);
        const t = safe ? (fault === "stale" ? now - 4000 : now) : seconds(n) + (fault === "clock" ? 1 : 0);
        return { id, jsonrpc: "2.0", result: { number: hex(n), hash: word(hex(n)), timestamp: hex(t) } };
      });
      return Response.json(fault === "incomplete" ? batch.slice(1) : batch.reverse());
    }
    if (fault.startsWith("index")) {
      const reply = { id: request.id, jsonrpc: "2.0" };
      if (request.method === "eth_getLogs")
        return Response.json(
          { ...reply, error: { code: -32602, message: "10 block range for this plan" } },
          { status: 400 },
        );
      assert.equal(request.method, "alchemy_getAssetTransfers");
      const options = request.params[0];
      assert.equal(options.fromAddress, q.sender);
      assert.equal(options.toAddress, q.recipient);
      assert.deepEqual(options.contractAddresses, [USDC]);
      const transfers = events.map((e) => ({
        blockNum: e.blockNumber,
        hash: e.transactionHash,
        uniqueId: e.transactionHash + ":log:" + Number(e.logIndex),
        category: "erc20",
        from: q.sender,
        to: q.recipient,
        rawContract: { value: e.data, address: e.address, decimal: "0x6" },
      }));
      if (fault === "index-bad") transfers[0].uniqueId = "bad";
      if (fault === "index-contract") transfers[0].rawContract.address = q.recipient;
      if (fault === "index-dup") transfers.push(transfers[0]);
      return Response.json({
        ...reply,
        result: { transfers, pageKey: fault === "index-page" ? "incomplete" : undefined },
      });
    }
    assert.equal(request.method, "eth_getLogs");
    const { fromBlock, toBlock, topics, address } = request.params[0];
    assert.equal(address, USDC);
    assert.equal(topics[2], word(q.recipient));
    assert.ok(topics[1] === null || topics[1] === word(q.sender));
    let logs = events.filter(
      (e) => Number(e.blockNumber) >= Number(fromBlock) && Number(e.blockNumber) <= Number(toBlock),
    );
    const e = logs[0];
    if (fault === "removed") logs = [{ ...e, removed: true }];
    if (fault === "short") logs = logs.slice(0, -1);
    if (fault === "duplicate") logs = [e, e];
    if (fault === "recipient") logs = [{ ...e, topics: [TRANSFER, word(q.sender), word(q.sender)] }];
    if (fault === "broad") logs = Array.from({ length: 101 }, (_, i) => ({ ...e, logIndex: hex(i) }));
    if (fault === "partial") logs = new Array(1000).fill(e);
    return Response.json({ id: request.id, jsonrpc: "2.0", result: logs });
  };
  const { app } = await import("../worker/index");
  const nextRoute = await import("../app/api/base-usdc-reconcile/route");
  const get = (s: string) => app.request(url + s);
  const free = await get("/sample");
  const { GET: demo } = await import("../app/api/base-usdc-reconcile/demo/route");
  for (const lang of ["ja", "en"]) {
    const path = "/demo?lang=" + lang + "&ref=untrusted";
    const ui = await get(path);
    const html = await ui.text();
    check(
      "デモは日英とも同一内容で無料 " + lang,
      ui.status === 200 &&
        html === (await demo(new Request(url + path)).text()) &&
        html.includes(lang === "ja" ? "取引番号なし" : "Lost the transaction") &&
        !html.includes("untrusted") &&
        !ui.headers.has("payment-required"),
    );
    check(
      "デモは外部通信を既定で禁止 " + lang,
      !!ui.headers.get("content-security-policy")?.includes("default-src 'none'"),
    );
  }
  check("固定見本は無料", free.status === 200 && ((await free.json()) as any).response.count === 1);
  for (const patch of [
    { at: "2026-02-30T10:00:00Z" },
    { at: "2026-12-30T23:46:14+09:00" },
    { amountUsdc: "0" },
    { amountUsdc: "1e-3" },
    { amountUsdc: "1.0000001" },
    { sender: "" },
    { sender: q.recipient },
    { recipient: "0x" + "0".repeat(40) },
    { radiusSec: "301" },
    { radiusSec: "0" },
    { at: "2026-11-05T07:00:00Z" },
  ])
    check("誤入力 " + JSON.stringify(patch), (await get("?" + new URLSearchParams({ ...q, ...patch }))).status === 400);
  check(
    "POSTに検索条件を混在させない",
    (await app.request(url + "?radiusSec=60", { method: "POST", body: JSON.stringify(q) })).status === 400,
  );
  check("重複項目", (await get("?" + new URLSearchParams(q) + "&radiusSec=5")).status === 400);
  for (const body of [
    "{",
    " ".repeat(2050) + JSON.stringify(q),
    JSON.stringify({ ...q, amountUsdc: 0.002 }),
    JSON.stringify({ ...q, extra: true }),
  ])
    check("誤ったPOST", (await app.request(url, { method: "POST", body })).status === 400);
  check("署名検証もRPCもなし", reads === 0 && verifies === 0);
  const health = origin + "/api/health?check=base-usdc-reconcile";
  const diagnosis = await app.request(health + "&radiusSec=1&recipient=bad");
  const healthBody = (await diagnosis.json()) as any;
  check(
    "稼働確認は指定を受けず実例の90件のみ",
    diagnosis.status === 200 &&
      healthBody.matched === 90 &&
      healthBody.ok === true &&
      !JSON.stringify(healthBody).includes("0x"),
  );
  const once = reads;
  check("稼働確認の連打でRPCを増やさない", (await app.request(health)).status === 200 && once === reads && once === 3);
  for (const problem of ["short", "rate"]) {
    clearCache();
    fault = problem;
    const unavailable = await app.request(health);
    const readCount = reads;
    check(
      "稼働確認で不一致・障害を区別 " + problem,
      unavailable.status === 503 &&
        ((await unavailable.json()) as any).code ===
          (problem === "short" ? "REFERENCE_MISMATCH" : "REFERENCE_UNAVAILABLE"),
    );
    check(
      "失敗も共有し署名検証と決済なし " + problem,
      (await app.request(health)).status === 503 && readCount === reads && !verifies && !payments.length,
    );
  }
  clearCache();
  for (const problem of [
    "chain",
    "redirect",
    "rate",
    "stale",
    "clock",
    "incomplete",
    "removed",
    "duplicate",
    "recipient",
  ]) {
    fault = problem;
    const failure = await read(q);
    const stage =
      problem === "clock" ? "window" : ["removed", "duplicate", "recipient"].includes(problem) ? "decode" : "safe";
    check(
      "取得失敗 " + problem,
      failure.status === 502 &&
        (failure.body as any).stage === stage &&
        !JSON.stringify(failure.body).includes("rpc.invalid"),
    );
  }
  fault = "";

  process.env.USDC_RECONCILE_RPC_URL = "https://base-mainnet.g.alchemy.com/v2/test";
  for (const [mode, status] of [
    ["index", 200],
    ["index-bad", 502],
    ["index-page", 422],
    ["index-dup", 502],
    ["index-contract", 502],
  ] as const) {
    fault = mode;
    const r = await read(q);
    check("範囲制限時の同一接続先での照合 " + mode, r.status === status);
    if (status === 200) assert.deepEqual((r.body as any).candidates, historical().candidates);
  }
  fault = "";
  process.env.USDC_RECONCILE_RPC_URL = "https://rpc.invalid";
  const run = async (args: Record<string, string>, method: "GET" | "POST", next: boolean) => {
    const requestUrl = method === "GET" ? url + "?" + new URLSearchParams(args) : url;
    const request = (sig?: string) => {
      const init = {
        method,
        headers: { "content-type": "application/json", ...(sig ? { "payment-signature": sig } : {}) },
        body: method === "POST" ? JSON.stringify(args) : undefined,
      };
      return next ? nextRoute[method](new NextRequest(requestUrl, init)) : app.request(requestUrl, init);
    };
    const old = reads;
    const quote = await request();
    assert.equal(quote.status, 402);
    const h = quote.headers.get("payment-required")!;
    const offer = JSON.parse(Buffer.from(h, "base64").toString("utf8"));
    assert.equal(offer.accepts[0].amount, "1000");
    assert.equal(offer.accepts[0].network, network);
    assert.ok(h.length < 8192, "402 header length " + h.length);
    assert.equal(reads, old);
    const payment = {
      x402Version: 2,
      resource: offer.resource,
      accepted: offer.accepts[0],
      payload: {
        signature: "0x" + "aa".repeat(65),
        authorization: { from: payer, nonce: "0x" + String(verifies + 1).padStart(64, "0") },
      },
    };
    return request(Buffer.from(JSON.stringify(payment)).toString("base64"));
  };
  for (const next of [false, true]) {
    const label = next ? "Next" : "Workers";
    const old = payments.length;
    const first = await run({ ...q, radiusSec: "5" }, "GET", next);
    check(
      label + " 1件で1回決済",
      first.status === 200 &&
        payments.length === old + 1 &&
        !!first.headers.get("payment-response") &&
        ((await first.json()) as any).count === 1,
    );
    check("照会条件を残さない", takeTarget("0x" + String(verifies).padStart(64, "0")) === null);
    const multiple = await run({ amountUsdc: q.amountUsdc, at: q.at, recipient: q.recipient }, "POST", next);
    const data = (await multiple.json()) as any;
    check(
      label + " 送金元なし・既定30秒・5件で1回決済",
      data.count === 5 &&
        data.orderSettlement === "unknown" &&
        data.delivery === "unknown" &&
        payments.length === old + 2,
    );
    for (const [problem, status] of [
      ["", 404],
      ["wait", 409],
      ["broad", 422],
      ["partial", 422],
      ["rate", 502],
      ["clock", 502],
    ] as const) {
      fault = problem;
      const response = await run(problem ? q : { ...q, amountUsdc: "0.002001" }, "POST", next);
      check(
        label + " " + problem + " " + status + " 決済なし",
        response.status === status &&
          ((await response.json()) as any).charged === false &&
          !response.headers.has("payment-response") &&
          payments.length === old + 2,
      );
    }
    fault = "";
  }
  check("全ての模擬決済が0.001 USDC", payments.length === 4 && payments.every((v) => v === "1000"));
  console.log(count + " 件通過");
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
