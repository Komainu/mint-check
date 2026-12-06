import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { PRODUCTS, Spending, callProduct, quickCheck, type FetchLike, type PaidConfig } from "./core.js";

export const VERSION = "0.1.2";

export interface ServerOptions extends PaidConfig {
  /** Fetch used for the free quick check (unpaid). */
  freeFetch?: FetchLike;
}

const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], isError });

export function createServer(opts: ServerOptions): McpServer {
  const server = new McpServer({ name: "x402-precheck-mcp", version: VERSION });
  const spending = new Spending(opts);
  const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "0x-prefixed 40-hex address");

  server.registerTool(
    "x402_quick_check",
    {
      title: "x402 quick check (free)",
      description:
        "FREE. Before paying an x402 endpoint (or to test your own): sends one unpaid request and reads the 402. Flags a token that is not the official USDC (fake look-alikes are used for address poisoning), a zero or invalid payTo, v2 terms missing from the header, a bad amount, a description over the CDP 500-character limit, and a missing Bazaar extension. Gives the USD price. Never pays or signs.",
      inputSchema: {
        url: z.string().url().describe("Absolute https URL of the paid endpoint."),
        method: z.enum(["GET", "POST"]).optional().describe("HTTP method of the paid route. Default GET."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ url, method }) => json(await quickCheck(url, method ?? "GET", opts.freeFetch ?? fetch)),
  );

  const paid = (tool: keyof typeof PRODUCTS, shape: z.ZodRawShape) => {
    const p = PRODUCTS[tool];
    server.registerTool(
      tool,
      { title: p.title, description: p.description, inputSchema: shape, annotations: { readOnlyHint: true, openWorldHint: true } },
      async (args: Record<string, unknown>) => {
        const r = await callProduct(tool, args as Record<string, string | undefined>, opts, spending);
        return text(r.text, !r.ok);
      },
    );
  };
  paid("mint_check", {
    address: addr.describe("NFT contract address on Base."),
    tokenId: z.string().regex(/^[0-9]+$/).optional().describe("Optional token id (ERC-1155 supply is per token)."),
  });
  paid("x402_seller_check", {
    url: z.string().url().describe("Absolute https URL of the x402 endpoint to check."),
    method: z.enum(["GET", "POST"]).optional().describe("Default GET."),
  });
  paid("tokenized_stock_check", { address: addr.describe("Tokenized stock contract on Base.") });

  return server;
}
