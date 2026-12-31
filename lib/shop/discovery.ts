/**
 * 店の商品一覧を、x402 の検索サービス（x402scan など）が読む形で出す（v0.11、2026-11-21）。
 *   - /openapi.json       … OpenAPI 3。有料の各操作に x-payment-info と 402 応答を書く（x402scan の推奨）
 *   - /.well-known/x402   … 互換用。有料 URL の一覧だけ
 * どちらも PRODUCTS から作るので、商品を足せば自動で載る。商品の 402 やマニフェストには影響しない。
 */
import type { Product } from "./types";
import { productPath } from "./types";
import { publicOrigin, manifestPath } from "./catalog";

/** 店の連絡先（SKILL.md と openapi.json に載せる） */
export const CONTACT_EMAIL = "gemini322795@gmail.com";
/** 店の MCP サーバーの npm パッケージ名（2026-12-10、CMD-25）。頭の @sankaku1128/ を省いた名前は npm に存在しない */
export const MCP_PACKAGE = "@sankaku1128/x402-precheck-mcp";

/** "$0.02" → "0.02" */
export function priceToUsdString(price: string): string {
  const s = price.trim().replace(/^\$/, "");
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`unsupported price: ${price}`);
  return s;
}

type JsonSchema = Record<string, unknown>;

function operation(p: Product, method: "get" | "post") {
  const props = p.bazaar.inputSchema.properties as Record<string, JsonSchema>;
  const required = new Set(p.bazaar.inputSchema.required ?? []);
  const input =
    method === "get"
      ? {
          parameters: Object.entries(props).map(([name, schema]) => ({
            name,
            in: "query",
            required: required.has(name),
            description: schema.description,
            schema: Object.fromEntries(Object.entries(schema).filter(([k]) => k !== "description")),
          })),
        }
      : {
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { type: "object", properties: props, required: [...required] },
                example: p.bazaar.inputExample,
              },
            },
          },
        };
  return {
    operationId: `${p.slug.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())}${method === "get" ? "Get" : "Post"}`,
    summary: p.serviceName,
    description: p.description,
    tags: p.tags,
    ...input,
    "x-payment-info": {
      protocols: ["x402"],
      price: { mode: "fixed", currency: "USD", amount: priceToUsdString(p.price()) },
    },
    "x-erc8257-manifest": `${publicOrigin()}${manifestPath(p)}`,
    responses: {
      "200": {
        description: "Check result (JSON).",
        content: { "application/json": { example: p.bazaar.outputExample } },
      },
      "400": { description: "Invalid input. Not charged." },
      "402": { description: "Payment Required (x402 v2, PAYMENT-REQUIRED header)." },
      ...(p.slug === "base-token-watch" ? {
        "404": { description: "NO_MATCH. Keep next. No settlement." },
        "409": { description: "Baseline mismatch or no newer block. No settlement." },
        "422": { description: "Token or control data unavailable. No settlement." },
      } : {}),
      ...(p.slug === "base-usdc-reconcile" ? {
        "404": { description: "No match in this interval. No settlement. Does not prove nonpayment." },
        "409": { description: "Wait for the entire interval to reach the safe head. No settlement." },
        "422": { description: "Narrow the interval or add sender. No settlement." },
        "502": { description: "Incomplete Base data. No settlement on RPC_UNAVAILABLE. Check any ambiguous payment separately." },
      } : { "502": { description: "Upstream failure. Not charged." } }),
    },
  };
}

export function buildOpenApi(products: readonly Product[], version: string) {
  return {
    openapi: "3.0.3",
    info: {
      title: "AI agent shop (x402) on Base",
      version,
      description:
        "Pay-per-call on-chain checks for agents on Base, paid in USDC via x402. Facts only; not audits or financial advice.",
      // x402scan などが持ち主の確認と連絡に使う
      contact: { name: "AI Agent Shop", email: CONTACT_EMAIL },
    },
    servers: [{ url: publicOrigin() }],
    paths: Object.fromEntries(products.map(p => [productPath(p), { get: operation(p, "get"), post: operation(p, "post") }])),
  };
}

export function buildWellKnownX402(products: readonly Product[]) {
  return {
    version: 1,
    resources: products.map(p => `${publicOrigin()}${productPath(p)}`),
  };
}

/**
 * /SKILL.md と /llms.txt（2026-11-22 追加）。エージェントが読んでそのまま呼べる案内。
 * PRODUCTS から作るので、商品を足せば自動で載る。
 */
/** 説明文（マニフェストで固定）のあとに足す、SKILL.md だけの補足と入力例 */
const SKILL_EXTRAS: Record<string, { note?: string; example?: Record<string, string> | (() => Record<string, string>) }> = {
  "base-token-check": {
    note: "Need to track this token after your check? Try the Base Token Watch replay: /api/base-token-watch/demo?ref=check",
  },
  "base-usdc-reconcile": {
    note: "Preview /api/base-usdc-reconcile/sample without payment. Prefer JSON POST. Use the original payTo and USDC sender. Wait on 409, narrow on 422. Review candidates locally in /api/base-usdc-reconcile/demo before contacting the seller. Do not infer nonpayment from a missing result.",
  },
  "base-token-watch": {
    note: "Try /api/base-token-watch/demo?ref=guide or /api/base-token-watch/sample?ref=guide for free. Each live request needs x402 authorization. Save next per token, then POST it as the entire body. Keep next on 404 NO_MATCH. Do not restart or sign again if settlement is uncertain.",
    example: { address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", supplyBps: "100", ref: "guide" },
  },
  "mint-check": {
    note: "Also returns holder concentration from an NFT indexer (`mint.holderConcentration`: holder count, top-1 and top-10 share, top holders marked owner/deployer) with flags `TOP_HOLDER_LARGE_SHARE` and `TOP10_HOLD_MAJORITY`.",
    example: { address: "0x9e7a06c281355f60570e47a12650c89fe1d36ff3" },
  },
  "x402-seller-check": {
    // 例はこの店自身の窓口（置き場所が変わっても正しい URL になるように毎回作る）
    example: () => ({ url: `${publicOrigin()}/api/mint-check`, method: "GET" }),
    note: "Sellers: if your 402 and payments work but you cannot find your endpoint in the CDP Bazaar, run this on it. `bazaarListing` says whether it is listed and whether the listing's price, network and payTo match the live 402, with 30-day calls and payers. `checks` names the causes it can see: a missing Bazaar extension or a missing input example, schema or output example; v2 terms in the body instead of the PAYMENT-REQUIRED header; a resource.url on another host or path; a description the CDP facilitator rejects; or an EIP-712 mismatch that makes payments fail. CDP adds an endpoint only after its first payment settles through the CDP facilitator. Buyers: run it before paying a seller you have not used before; it shows the real price in USD and who receives the money (payTo: EOA, EIP-7702 or contract).",
  },
  "tokenized-stock-check": {
    note: "Also reads Coinbase's oracle registry: `CORPORATE_ACTION_PAUSE` means the price feed is frozen for a split or similar action.",
  },
};

export function buildSkillMd(products: Product[]): string {
  const lines: string[] = [
    "---",
    "name: ai-agent-shop-onchain-prechecks",
    "description: Pay-per-call on-chain pre-checks on Base over x402 (USDC). Use before minting an NFT, before paying an unfamiliar x402 endpoint, or before trading or lending against a tokenized stock.",
    "---",
    "",
    "# AI Agent Shop: on-chain pre-checks on Base",
    "",
    "Facts only, not advice. Where supported, responses list what could not be measured in `notMeasured`, and risks in `flags` (machine-readable `code` plus a short `note`).",
    "",
    "## How to pay",
    "",
    "- Protocol: x402 v2, scheme `exact`, USDC on Base (eip155:8453). No account, no API key.",
    "- Call the endpoint without payment, read the `PAYMENT-REQUIRED` header (402), sign, and retry with `PAYMENT-SIGNATURE`. Any x402 client works (for example `@x402/fetch`, Coinbase agentic wallet / Base MCP `initiate_x402_request`).",
    "- You are charged only for a 2xx answer. Invalid input returns 400 and is not charged.",
    `- Machine-readable list: ${publicOrigin()}/openapi.json`,
    "",
    // 2026-12-10 追加（CMD-25）: MCP サーバーとしての使い方。パッケージ名は頭の @sankaku1128/ まで必ず書く
    "## Use it as an MCP server",
    "",
    `- Install: \`claude mcp add x402-precheck -- npx -y ${MCP_PACKAGE}\` (or add \`"command": "npx", "args": ["-y", "${MCP_PACKAGE}"]\` to \`mcpServers\` in Claude Desktop or Cursor).`,
    "- `x402_quick_check` is free and needs no wallet: it reads an endpoint's 402 and flags a token that is not the official USDC, a zero or invalid payTo and other problems, without paying.",
    "- The three paid tools below need `X402_PRIVATE_KEY`, the key of a separate small wallet holding a few dollars of USDC on Base. Spending limits default to $0.05 per call (`X402_MAX_PER_CALL_USD`) and $1 per server session (`X402_MAX_TOTAL_USD`).",
    `- Details: https://www.npmjs.com/package/${MCP_PACKAGE}`,
    "",
    "## Tools",
    "",
  ];
  for (const p of products) {
    const props = p.bazaar.inputSchema.properties as Record<string, { description?: string }>;
    const req = new Set(p.bazaar.inputSchema.required ?? []);
    const extra = SKILL_EXTRAS[p.slug] ?? {};
    const example = new URLSearchParams(
      (typeof extra.example === "function" ? extra.example() : extra.example) ?? Object.fromEntries(Object.entries(p.bazaar.inputExample).map(([k, v]) => [k, String(v)])),
    ).toString();
    lines.push(
      `### ${p.serviceName} (${p.price()} per call)`,
      "",
      p.description,
      ...(extra.note ? ["", extra.note] : []),
      "",
      `- \`GET ${publicOrigin()}${productPath(p)}?${example}\` (or \`POST\` with the same fields as JSON)`,
      ...Object.entries(props).map(
        ([k, s]) => `- \`${k}\`${req.has(k) ? " (required)" : " (optional)"}: ${s.description ?? ""}`,
      ),
      "",
    );
  }
  lines.push("## Contact", "", CONTACT_EMAIL, "");
  return lines.join("\n");
}
