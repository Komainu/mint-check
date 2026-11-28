/** Cloudflare Workers 版（worker/index.ts）の入口が、Vercel 版と同じものを返すか（外部に繋がない範囲） */
process.env.PAY_TO = "0xCBD946D0Dc0AD404939f5868D8d6EFEdaDA0F7e3";
process.env.X402_NETWORK = "eip155:8453";
process.env.CDP_API_KEY_ID = "test-id"; // マニフェストの組み立てに必要（外部には繋がない）
process.env.CDP_API_KEY_SECRET = "test-secret";
delete process.env.PUBLIC_ORIGIN;

let failed = 0;
const expect = (name: string, ok: boolean) => {
  console.log(`${ok ? "OK" : "NG"}  ${name}`);
  if (!ok) failed++;
};

async function main() {
  const { default: app } = await import("../worker/index");
  const ORIGIN = "https://ai-agent-shop.example.workers.dev";
  const get = (p: string) => app.request(`${ORIGIN}${p}`);

  const root = await get("/");
  expect("トップは 200", root.status === 200);
  expect("PUBLIC_ORIGIN 未設定ならリクエストの URL を使う", process.env.PUBLIC_ORIGIN === ORIGIN);

  const skill = await get("/SKILL.md");
  const md = await skill.text();
  expect("SKILL.md は markdown", skill.headers.get("content-type")?.startsWith("text/markdown") === true);
  expect("SKILL.md の URL が新しい起点", md.includes(`${ORIGIN}/api/mint-check`) && !md.includes("vercel.app"));
  expect("llms.txt も同じ", (await (await get("/llms.txt")).text()) === md);

  const oa = (await (await get("/openapi.json")).json()) as any;
  expect("openapi の servers が新しい起点", oa.servers?.[0]?.url === ORIGIN);
  const wk = (await (await get("/.well-known/x402")).json()) as any;
  expect(".well-known/x402 に3商品", Array.isArray(wk.resources) && wk.resources.length === 3);

  const m = await get("/.well-known/ai-tool/mint-check.json");
  const mj = (await m.json()) as any;
  expect("マニフェスト（ERC-8257 の場所）", m.status === 200 && mj.endpoint === `${ORIGIN}/api/mint-check`);
  expect("知らない道具は 404", (await get("/.well-known/ai-tool/nope.json")).status === 404);

  const fav = await get("/favicon.ico");
  const favBytes = new Uint8Array(await fav.arrayBuffer());
  expect("favicon は PNG", fav.status === 200 && fav.headers.get("content-type") === "image/png" && favBytes[1] === 0x50 && favBytes[2] === 0x4e);
  expect("openapi に連絡先", oa.info?.contact?.email?.includes("@") === true);

  const pr = (await (await get("/api/products")).json()) as any;
  expect("商品一覧に3つ", pr.products.length === 3);
  expect("知らない場所は 404", (await get("/nope")).status === 404);

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  process.exit(failed ? 1 : 0);
}
void main();
