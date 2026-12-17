/** 毎時のデータ更新の起動（lib/shop/data-dispatch.ts と worker の scheduled）を、GitHub に繋がずに確かめる */
process.env.PAY_TO = "0xCBD946D0Dc0AD404939f5868D8d6EFEdaDA0F7e3";
process.env.X402_NETWORK = "eip155:8453";
process.env.CDP_API_KEY_ID = "test-id";
process.env.CDP_API_KEY_SECRET = "test-secret";

import { readFileSync } from "node:fs";
import { DATA_WORKFLOWS, dispatchDataWorkflows, shouldDispatch } from "../lib/shop/data-dispatch";

let failed = 0;
const expect = (name: string, ok: boolean) => {
  console.log(`${ok ? "OK" : "NG"}  ${name}`);
  if (!ok) failed++;
};

const TOKEN = "github_pat_TESTTOKEN";

async function main() {
  // 1. 毎時0〜4分の1回だけ
  expect("0分は起こす", shouldDispatch(Date.UTC(2026, 11, 17, 3, 0, 0)));
  expect("4分59秒は起こす", shouldDispatch(Date.UTC(2026, 11, 17, 3, 4, 59)));
  expect("5分は起こさない", !shouldDispatch(Date.UTC(2026, 11, 17, 3, 5, 0)));
  expect("55分は起こさない", !shouldDispatch(Date.UTC(2026, 11, 17, 3, 55, 0)));
  expect("時刻なしは起こさない", !shouldDispatch(undefined));

  // 2. 起こす対象の workflow が実在し、手動起動（workflow_dispatch）を受け付ける
  for (const wf of DATA_WORKFLOWS) {
    let y = "";
    try { y = readFileSync(`.github/workflows/${wf}`, "utf8"); } catch {}
    expect(`${wf} があり workflow_dispatch を受け付ける`, /^\s*workflow_dispatch:/m.test(y));
  }

  // 3. GitHub API の呼び方
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.includes("ipo-data")) return new Response("{\"message\":\"Bad credentials\"}", { status: 401 });
    if (url.includes("tob-data")) throw new Error(`network down ${TOKEN}`);
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  const r = await dispatchDataWorkflows(TOKEN, fakeFetch);
  expect("5つとも呼ぶ（1つ失敗しても残りを呼ぶ）", calls.length === DATA_WORKFLOWS.length && r.length === DATA_WORKFLOWS.length);
  const c0 = calls[0];
  const h = c0.init.headers as Record<string, string>;
  expect("POST で dispatches を呼ぶ", c0.init.method === "POST" && c0.url === "https://api.github.com/repos/Komainu/mint-check/actions/workflows/stake-data.yml/dispatches");
  expect("main を起こす", JSON.parse(String(c0.init.body)).ref === "main");
  expect("鍵は Authorization にだけ入る", h.Authorization === `Bearer ${TOKEN}` && !!h["User-Agent"]);
  expect("204 は成功", r.find(x => x.workflow === "stake-data.yml")?.ok === true);
  expect("401 は失敗として残る", r.find(x => x.workflow === "ipo-data.yml")?.status === 401);
  const tob = r.find(x => x.workflow === "tob-data.yml")!;
  expect("通信エラーも失敗として残り、鍵は伏せる", !tob.ok && tob.status === null && !String(tob.error).includes(TOKEN));
  expect("結果のどこにも鍵が出ない", !JSON.stringify(r).includes(TOKEN));

  // 4. worker の scheduled: 鍵と時刻がそろったときだけ起こす
  const realFetch = globalThis.fetch;
  const hit: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://api.github.com/")) {
      hit.push(url);
      return new Response(null, { status: 204 });
    }
    return realFetch(input as never, init);
  }) as typeof fetch;
  const logs: string[] = [];
  const realErr = console.error, realLog = console.log;
  console.error = (...a: unknown[]) => { logs.push(a.join(" ")); };
  try {
    const { default: worker } = await import("../worker/index");
    const run = async (event: unknown, env: Record<string, unknown>) => {
      const waits: Promise<unknown>[] = [];
      const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} } as never;
      await worker.scheduled(event as never, env as never, ctx);
      await Promise.all(waits);
    };
    const onHour = { scheduledTime: Date.UTC(2026, 11, 17, 3, 0, 0), cron: "*/5 * * * *" };
    const offHour = { scheduledTime: Date.UTC(2026, 11, 17, 3, 20, 0), cron: "*/5 * * * *" };
    await run(onHour, {});
    const noToken = hit.length;
    await run(offHour, { GH_DISPATCH_TOKEN: TOKEN });
    const off = hit.length;
    await run(onHour, { GH_DISPATCH_TOKEN: TOKEN });
    console.error = realErr; console.log = realLog;
    expect("鍵がなければ起こさない", noToken === 0);
    expect("0〜4分以外は起こさない", off === 0);
    expect("鍵があり0分なら5つ起こす", hit.length === DATA_WORKFLOWS.length);
    expect("ログに鍵が出ない", !logs.join("\n").includes(TOKEN));
  } finally {
    console.error = realErr; console.log = realLog;
    globalThis.fetch = realFetch;
  }

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
