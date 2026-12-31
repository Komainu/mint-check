/** 実際のx402ミドルウェアを使い、通信先だけを代役にする。署名も実費も発生しない。 */
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import snapshots from "../lib/products/base-token-watch/sample.json";
import { type Snapshot, Unsupported } from "../lib/products/base-token-watch/rpc";
import { runWatch, compare } from "../lib/products/base-token-watch/watch";
import { parseQuery } from "../lib/products/base-token-watch/input";
import { watchSample, usdc as address } from "../lib/products/base-token-watch/product";
import { memoryKeyValueStorage, storageStatsStore, setVisitStatsStore, parseEvent } from "../lib/shop/visit-stats";
import { setBackgroundRunner } from "../lib/shop/background";
import { TTL_BY_SLUG } from "../lib/shop/result-cache";

const [a, b] = snapshots;
const origin = "https://shop.invalid",
  url = origin + "/api/base-token-watch";
const q = { address, sinceBlock: a.block.number, supplyBps: "100" };
const initial = { address, ref: "x" };
const follow = { ...initial, sinceBlock: String(a.block.number), sinceHash: a.block.hash };
const result = (patch: Partial<Snapshot>, supplyBps = "100") =>
  compare({ ...q, supplyBps }, { ...a, supplyRaw: "10000" }, { ...b, supplyRaw: "10000", ...patch });
const fields = (s: Partial<Snapshot>) => (result(s).body as { matchedFields: string[] }).matchedFields;
let count = 0;
function check(label: string, ok: boolean) {
  assert.ok(ok, label);
  count++;
  console.log("OK  " + label);
}
async function main() {
  check("既定値は1%", (parseQuery({ address }) as typeof q).supplyBps === "100");
  check("変化なしは404", result({}).status === 404);
  check("1%にわずかに足りない", result({ supplyRaw: "10099" }).status === 404);
  check("1%増加の境界", fields({ supplyRaw: "10100" }).join() === "supplyRaw");
  check("1%減少の境界", fields({ supplyRaw: "9900" }).join() === "supplyRaw");
  check("発行量を除外", result({ supplyRaw: "0" }, "off").status === 404);
  check("最小単位1の変化", result({ supplyRaw: "9999" }, "0").status === 200);
  check("0でも無変化は除外", result({}, "0").status === 404);
  check("管理項目は閾値に依存しない", fields({ owner: "0x" + "0".repeat(40), paused: true }).join() === "owner,paused");
  check(
    "新旧スロットを区別",
    fields({ implementation: address, admin: address, legacyAdmin: null, legacyImplementation: null, beacon: address })
      .length === 5,
  );
  check(
    "小数桁変更を増発と誤認しない",
    (result({ decimals: 9, supplyRaw: "111111111" }).body as any).supplyDelta === null,
  );
  check("片側だけ読める場合は停止", result({ owner: null }).status === 422);
  const blank = { ...a, owner: null, paused: null, legacyImplementation: null, legacyAdmin: null };
  check("管理項目なしで管理だけは対象外", compare({ ...q, supplyBps: "off" }, blank, blank).status === 422);
  check(
    "管理項目が空でも小数桁変更は対象",
    compare({ ...q, supplyBps: "off" }, blank, { ...blank, decimals: 7 }).status === 200,
  );
  check("初回は変化なしも報告", compare({ address, supplyBps: "100" }, a, a).status === 200);
  check(
    "比較元が0なら比率はnull",
    (compare(q, { ...a, supplyRaw: "0" }, b).body as any).supplyDelta.percentTruncated6 === null,
  );
  const huge = 10n ** 70n;
  check(
    "大整数で境界未満",
    compare(q, { ...a, supplyRaw: String(huge) }, { ...b, supplyRaw: String((huge * 101n) / 100n - 1n) }).status ===
      404,
  );
  const reader = {
    head: async () => b.block,
    snapshot: async (_: string, n: number) => (n === a.block.number ? a : b),
  };
  check("基準ハッシュ相違", (await runWatch({ ...follow, sinceHash: b.block.hash }, reader)).status === 409);
  check("同じブロック", (await runWatch({ address, sinceBlock: String(b.block.number) }, reader)).status === 409);
  check("未来のブロック", (await runWatch({ address, sinceBlock: "999999999" }, reader)).status === 400);
  check(
    "基準時点に未発行",
    (
      await runWatch(initial, {
        ...reader,
        snapshot: async () => {
          throw new Unsupported();
        },
      })
    ).status === 422,
  );
  check(
    "片方の応答の食い違い",
    (await runWatch(initial, { ...reader, head: async () => ({ ...b.block, hash: a.block.hash }) })).status === 502,
  );
  check("有料結果の使い回しなし", TTL_BY_SLUG["base-token-watch"] === 0);
  const sample = watchSample(origin, "x"),
    report = (await runWatch(initial, reader)).body as any;
  check(
    "実際のUSDCの差",
    report.supplyDelta.units === "-4909863.524601" && report.supplyDelta.percentTruncated6 === "-0.116707",
  );
  check("見本と判定が一致", sample.request.supplyBps === report.supplyBps && report.supplyStatus === "below_threshold");
  check(
    "次回の入力を生成",
    report.next.ref === "x" &&
      report.next.sinceBlock === String(b.block.number) &&
      report.next.sinceHash === b.block.hash,
  );
  check("見本は過去の例として明示", !sample.live && sample.sample && sample.costUsdc === "0");
  const noMatch = await runWatch(follow, reader);
  check(
    "小さな変化を積み上げる基準",
    (noMatch.body as any).next.sinceBlock === follow.sinceBlock && noMatch.status === 404,
  );
  const again = await runWatch((noMatch.body as any).next, {
    ...reader,
    snapshot: async (_, n) => (n === a.block.number ? a : { ...b, supplyRaw: "4000000000000000" }),
  });
  check(
    "次の照会で累積が閾値に到達",
    again.status === 200 && (again.body as any).next.sinceBlock === String(b.block.number),
  );
  const network = "eip155:8453",
    payer = "0x" + "1".repeat(40);
  Object.assign(process.env, {
    PUBLIC_ORIGIN: origin,
    PAY_TO: "0x" + "2".repeat(40),
    X402_NETWORK: network,
    FACILITATOR_URL: "https://facilitator.invalid",
    BASE_RPC_URL: "https://rpc.invalid",
  });
  for (const k of ["CDP_API_KEY_ID", "CDP_API_KEY_SECRET", "NOTION_TOKEN"]) delete process.env[k];
  let reads = 0,
    verifies = 0,
    fault = "";
  const payments: string[] = [];
  const word = (v: string | number | null) =>
    "0x" +
    BigInt(v ?? 0)
      .toString(16)
      .padStart(64, "0");
  const now = Math.floor(Date.now() / 1000);
  const block = (s: Snapshot) => ({
    number: "0x" + s.block.number.toString(16),
    hash: s.block.hash,
    timestamp: "0x" + (now - (s === a ? 86400 : 0)).toString(16),
  });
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
    assert.equal(u, "https://rpc.invalid");
    reads++;
    if (fault === "http") return new Response(null, { status: 429 });
    const calls = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] }[];
    const responses = calls.map(({ id, method, params }) => {
      const s = Number(params.at(-1)) === a.block.number ? a : b;
      const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
      if (method === "eth_chainId") return reply(fault === "chain" ? "0x1" : "0x2105");
      if (method === "eth_getBlockByNumber") {
        const header = block(Number(params[0]) === a.block.number ? a : b);
        if (fault === "stale") header.timestamp = "0x1";
        return reply(header);
      }
      if (method === "eth_getStorageAt")
        return reply(word(id === 8 ? s.legacyImplementation : id === 9 ? s.legacyAdmin : 0));
      if (method === "eth_call") {
        if (fault === "rate" && id === 3)
          return { id, jsonrpc: "2.0", error: { code: -32005, message: "too many requests" } };
        if (fault === "data" && id === 1) return reply("0xzz");
        if (fault === "empty" && id === 1) return reply("0x");
        if (fault === "optional" && id === 3)
          return { id, jsonrpc: "2.0", error: { code: 3, message: "execution reverted" } };
        if (fault === "pause" && id === 4 && s === b) return reply(word(1));
        return reply(word([0, s.supplyRaw, s.decimals, s.owner, 0][id]));
      }
      throw Error("Unexpected RPC");
    });
    return Response.json(fault === "missing" ? responses.slice(1) : responses.reverse());
  };
  const { app } = await import("../worker/index");
  const nextRoute = await import("../app/api/base-token-watch/route");
  const store = storageStatsStore(memoryKeyValueStorage());
  setVisitStatsStore(store);
  const jobs: Promise<unknown>[] = [];
  setBackgroundRunner((fn) => {
    jobs.push(fn());
  });
  const get = (suffix: string) => app.request(url + suffix);
  const ui = await get("/demo?lang=ja&ref=x");
  const html = await ui.text();
  check(
    "日英デモは無料",
    ui.status === 200 &&
      html.includes("無料デモ") &&
      html.includes("supplyBps=10&ref=x") &&
      (await (await get("/demo")).text()).includes("Would this change") &&
      reads === 0 &&
      verifies === 0,
  );
  check("未登録の紹介元を反映しない", !(await (await get("/demo?ref=untrusted")).text()).includes("untrusted"));
  const free = await get("/sample?ref=x");
  check(
    "無料見本のURL",
    free.status === 200 && ((await free.json()) as any).quoteUrl === sample.quoteUrl && reads === 0,
  );
  for (const suffix of [
    "",
    "?address=0x1",
    "?address=0x" + "0".repeat(40),
    "?address=" + address + "&address=" + address,
    "?address=" + address + "&since=3",
    "?address=" + address + "&sinceBlock=",
    "?address=" + address + "&sinceHash=" + a.block.hash,
    "?address=" + address + "&supplyBps=10001",
    "?address=" + address + "&ref=invalid",
  ]) {
    check("誤ったGETを見積もり前に拒否 " + suffix.slice(-18), (await get(suffix)).status === 400);
  }
  for (const bad of [
    "{",
    " ".repeat(2048) + JSON.stringify({ address }),
    JSON.stringify({ address, sinceBlock: null }),
    JSON.stringify({ address, ref: ["x"] }),
    JSON.stringify({ address, next: follow }),
  ]) {
    check("誤ったPOSTを見積もり前に拒否", (await app.request(url, { method: "POST", body: bad })).status === 400);
  }
  check(
    "再照会の混在を拒否",
    (await app.request(url + "?sinceBlock=100", { method: "POST", body: JSON.stringify({ address }) })).status === 400,
  );
  check("不正入力では検証もRPCもなし", verifies === 0 && reads === 0);
  const event = {
    day: "2026-12-31",
    product: "base-token-watch",
    via: "x",
    crawler: false,
    is402: true,
    hasPayment: false,
    paidOk: false,
  };
  check(
    "紹介元は18号でのみ集計",
    !!parseEvent(event) &&
      !parseEvent({ ...event, via: "invalid" }) &&
      !parseEvent({ ...event, product: "mint-check" }),
  );
  for (const [mode, status] of [
    ["http", 502],
    ["rate", 502],
    ["data", 502],
    ["missing", 502],
    ["chain", 502],
    ["stale", 502],
    ["empty", 422],
    ["optional", 200],
  ] as const) {
    fault = mode;
    check("RPC " + mode, (await runWatch(initial)).status === status);
  }
  fault = "";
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
    assert.equal(offer.accepts[0].amount, "5000");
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
    let prev = payments.length;
    const first = await run(initial, "GET", next);
    check(
      label + " 初回のみ1回決済",
      first.status === 200 && payments.length === prev + 1 && !!first.headers.get("payment-response"),
    );
    const cursor = ((await first.json()) as any).next;
    prev = payments.length;
    const wait = await run({ ...cursor, ref: "guide" }, "POST", next);
    check(label + " 返したnextですぐ照会しても請求なし", wait.status === 409 && payments.length === prev);
    const none = await run(follow, "POST", next);
    check(
      label + " 閾値未満は決済0",
      none.status === 404 && ((await none.json()) as any).code === "NO_MATCH" && payments.length === prev,
    );
    const paid = await run({ ...follow, supplyBps: "10" }, "POST", next);
    check(
      label + " 条件一致は1回だけ決済",
      paid.status === 200 &&
        payments.length === prev + 1 &&
        ((await paid.json()) as any).matchedFields.includes("supplyRaw"),
    );
    prev = payments.length;
    const conflict = await run({ ...follow, sinceHash: b.block.hash, ref: "check" }, "POST", next);
    check(label + " 基準相違は決済0", conflict.status === 409 && payments.length === prev);
    fault = "empty";
    const unavailable = await run({ ...initial, ref: "check" }, "GET", next);
    check(label + " 読み取り不能は決済0", unavailable.status === 422 && payments.length === prev);
    fault = "rate";
    const error = await run(initial, "GET", next);
    check(label + " 障害時は決済0", error.status === 502 && payments.length === prev);
    fault = "pause";
    const paused = await run({ ...follow, supplyBps: "off", ref: "guide" }, "GET", next);
    check(
      label + " 発行量を除いても停止変更は1回決済",
      paused.status === 200 &&
        payments.length === prev + 1 &&
        ((await paused.json()) as any).matchedFields.join() === "paused",
    );
    fault = "";
  }
  await Promise.all(jobs);
  check("全決済は0.005 USDC", payments.length === 6 && payments.every((v) => v === "5000"));
  const rows = await store.read("2020-01-01", "2099-12-31");
  check(
    "紹介元別に見積もり・署名付き・納品を区別",
    rows.some((r) => r.via === "x" && r.r402 === 4 && r.payHeader === 4 && r.paidOk === 2),
  );
  console.log(count + " 件通過");
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
