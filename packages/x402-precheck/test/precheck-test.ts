/** x402-precheck のテスト（偽の paidFetch で。外部には繋がない） */
import { x402Client } from "@x402/core/client";
import { x402Precheck, builtInDecision, localDecision, OFFICIAL_USDC, DEFAULT_CHECK_URL, type SellerReport, type PrecheckEvent } from "../src/index";

let failed = 0;
const expect = (name: string, ok: boolean) => {
  console.log(`${ok ? "OK" : "NG"}  ${name}`);
  if (!ok) failed++;
};

const PAYTO = "0x8D72394EF38c0243CB016801535b94035D3108Bd";
const selected = { scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "50000", payTo: PAYTO, maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } } as any;
const pr = (url = "https://seller.example/api/data") => ({ x402Version: 2, resource: { url }, accepts: [selected] }) as any;
const goodReport: SellerReport = {
  url: "https://seller.example/api/data",
  result: "payable",
  summary: { pass: 7, warn: 0, fail: 0, info: 0 },
  accepts: [{ network: "eip155:8453", amountAtomic: "50000", priceUsd: 0.05, payTo: PAYTO, payToKind: "eoa" }],
  checks: [{ id: "answers_402", status: "pass", message: "ok" }],
};
const withFail = (id: string, message: string): SellerReport => ({
  ...goodReport,
  result: "has_problems",
  summary: { pass: 6, warn: 0, fail: 1, info: 0 },
  checks: [...goodReport.checks, { id, status: "fail", message }],
});

function fakeFetch(body: unknown, status = 200) {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

async function main() {
  console.log("## 判定ルール");
  expect("問題なしなら止めない", builtInDecision(goodReport, selected).abort === false);
  expect("選んだ支払いの EIP-712 不一致は止める", builtInDecision(withFail("accepts[0].eip712", "mismatch"), selected).abort === true);
  expect("説明文が長すぎる（CDP が拒否）は止める", builtInDecision(withFail("description", "too long"), selected).abort === true);
  expect("受取先が不正は止める", builtInDecision(withFail("accepts[0].payTo", "zero address"), selected).abort === true);
  expect("Bazaar の注意などは止めない", builtInDecision({ ...goodReport, checks: [{ id: "bazaar", status: "warn", message: "x" }] }, selected).abort === false);
  const two: SellerReport = { ...withFail("accepts[1].eip712", "mismatch"), accepts: [goodReport.accepts![0], { network: "eip155:84532", amountAtomic: "1", payTo: PAYTO }] };
  expect("選んでいない支払い方法の問題では止めない", builtInDecision(two, selected).abort === false);

  console.log("\n## フック");
  const ok = fakeFetch(goodReport);
  const events: PrecheckEvent[] = [];
  let t = 1_000;
  const hook = x402Precheck({ paidFetch: ok.f, onReport: e => events.push(e), now: () => t });
  expect("問題なしなら支払いへ進む", (await hook({ paymentRequired: pr(), selectedRequirements: selected })) === undefined);
  const called = new URL(ok.calls[0]);
  expect("Seller Check を URL と method 付きで呼ぶ", called.origin + called.pathname === DEFAULT_CHECK_URL && called.searchParams.get("url") === "https://seller.example/api/data" && called.searchParams.get("method") === "GET");
  await hook({ paymentRequired: pr("https://seller.example/api/data/"), selectedRequirements: selected });
  expect("同じ売り手は24時間は再点検しない（末尾の / も同じ扱い）", ok.calls.length === 1 && events[1]?.type === "skipped");
  t += 25 * 60 * 60 * 1000;
  await hook({ paymentRequired: pr(), selectedRequirements: selected });
  expect("24時間を過ぎたら再点検", ok.calls.length === 2);

  const bad = fakeFetch(withFail("accepts[0].eip712", 'extra says "USDC" / "1" but the token is "USD Coin" / "2".'));
  const badHook = x402Precheck({ paidFetch: bad.f });
  const r = await badHook({ paymentRequired: pr(), selectedRequirements: selected });
  expect("壊れた支払いは理由つきで止める", !!r && r.abort === true && r.reason.includes("x402-precheck"));
  const r2 = await badHook({ paymentRequired: pr(), selectedRequirements: selected });
  expect("止めた判定も覚えておく（2回目も止める・点検は1回）", !!r2 && r2.abort === true && bad.calls.length === 1);

  const self = fakeFetch(goodReport);
  const selfHook = x402Precheck({ paidFetch: self.f });
  await selfHook({ paymentRequired: pr("https://mint-check.xakahiro.workers.dev/api/x402-seller-check?url=x"), selectedRequirements: selected });
  expect("点検サービス自身への支払いは点検しない（無限ループ防止）", self.calls.length === 0);

  const tr = fakeFetch(goodReport);
  await x402Precheck({ paidFetch: tr.f, trusted: [PAYTO.toLowerCase()] })({ paymentRequired: pr(), selectedRequirements: selected });
  await x402Precheck({ paidFetch: tr.f, trusted: ["seller.example"] })({ paymentRequired: pr(), selectedRequirements: selected });
  expect("信頼済みの受取先・ホストは点検しない", tr.calls.length === 0);

  const small = fakeFetch(goodReport);
  await x402Precheck({ paidFetch: small.f, minAmountAtomic: 100000n })({ paymentRequired: pr(), selectedRequirements: selected });
  expect("下限より小さい支払いは点検しない", small.calls.length === 0);

  const down = fakeFetch({ error: "x" }, 502);
  expect("点検が答えなければ既定では払う", (await x402Precheck({ paidFetch: down.f })({ paymentRequired: pr(), selectedRequirements: selected })) === undefined);
  const strict = await x402Precheck({ paidFetch: down.f, onUnavailable: "abort" })({ paymentRequired: pr(), selectedRequirements: selected });
  expect("onUnavailable: abort なら止める", !!strict && strict.abort === true);

  const custom = await x402Precheck({ paidFetch: ok.f, decide: rep => (rep.accepts?.[0]?.payToKind === "eoa" ? { abort: true, reason: "no EOAs" } : undefined) })({ paymentRequired: pr("https://other.example/x"), selectedRequirements: selected });
  expect("独自ルール（decide）で止められる", !!custom && custom.reason === "no EOAs");

  let n = 0;
  const slow = (async () => {
    n++;
    await new Promise(r => setTimeout(r, 20));
    return new Response(JSON.stringify(goodReport), { status: 200 });
  }) as unknown as typeof fetch;
  const par = x402Precheck({ paidFetch: slow });
  await Promise.all([1, 2, 3].map(() => par({ paymentRequired: pr(), selectedRequirements: selected })));
  expect("同時に3回払おうとしても点検は1回", n === 1);

  console.log("\n## 無料のローカル点検（0.2.0）");
  const FAKE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA0291f";
  const fakeSel = { ...selected, asset: FAKE };
  expect("本物の USDC なら通す", localDecision(selected).abort === false);
  expect("偽の（似せた）USDC は止める", localDecision(fakeSel).abort === true);
  expect("大文字小文字は区別しない", localDecision({ ...selected, asset: selected.asset.toLowerCase() }).abort === false);
  expect("allowedAssets に入れた トークンは通す", localDecision(fakeSel, { allowedAssets: [FAKE.toUpperCase().replace("0X", "0x")] }).abort === false);
  expect("assetPolicy: any なら資産は見ない", localDecision(fakeSel, { assetPolicy: "any" }).abort === false);
  expect("知らないネットワークは止めて理由を言う", (() => { const d = localDecision({ ...selected, network: "eip155:999999" }); return d.abort === true && d.reason.includes("allowedAssets"); })());
  expect("Base と Base Sepolia の公式 USDC を持っている", !!OFFICIAL_USDC["eip155:8453"] && !!OFFICIAL_USDC["eip155:84532"]);
  const free = fakeFetch(goodReport);
  const ev2: PrecheckEvent[] = [];
  const blocked = await x402Precheck({ paidFetch: free.f, trusted: ["seller.example"], onReport: e => ev2.push(e) })({ paymentRequired: pr(), selectedRequirements: fakeSel });
  expect("偽 USDC は信頼済みの相手でも止め、有料の点検は呼ばない", !!blocked && blocked.abort === true && free.calls.length === 0 && ev2[0]?.type === "blocked_locally");
  const zero = await x402Precheck({ paidFetch: free.f })({ paymentRequired: pr(), selectedRequirements: { ...selected, payTo: "0x" + "0".repeat(40) } });
  expect("ゼロアドレスへの支払いも無料で止める", !!zero && zero.abort === true && free.calls.length === 0);

  console.log("\n## x402Client に登録できる");
  const client = new x402Client();
  client.onBeforePaymentCreation(x402Precheck({ paidFetch: ok.f }));
  expect("onBeforePaymentCreation に登録できる", true);

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  process.exit(failed ? 1 : 0);
}
void main();
