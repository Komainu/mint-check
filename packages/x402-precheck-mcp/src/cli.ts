#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { x402Client } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";
import { localDecision } from "x402-precheck";
import { DEFAULT_SHOP_URL, type FetchLike } from "./core.js";
import { createServer } from "./server.js";

const env = process.env;
const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);
const maxPerCallUsd = num(env.X402_MAX_PER_CALL_USD, 0.05);
const maxTotalUsd = num(env.X402_MAX_TOTAL_USD, 1);

let paidFetch: FetchLike | null = null;
const key = env.X402_PRIVATE_KEY?.trim();
if (key) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    console.error("[x402-precheck-mcp] X402_PRIVATE_KEY is not a 0x-prefixed 32-byte hex key; paid tools are off.");
  } else {
    const client = new x402Client();
    registerExactEvmScheme(client, { signer: privateKeyToAccount(key as `0x${string}`), networks: ["eip155:8453"] });
    // Last line of defence before signing: official USDC only, non-zero payee, price under the per-call cap.
    client.onBeforePaymentCreation(async ({ selectedRequirements: r }) => {
      const local = localDecision(r);
      if (local.abort) return local;
      const usd = Number(r.amount) / 1e6;
      if (!(usd <= maxPerCallUsd)) return { abort: true, reason: `x402-precheck-mcp: $${usd} is over the per-call limit $${maxPerCallUsd}.` };
    });
    paidFetch = wrapFetchWithPayment(fetch, client) as FetchLike;
  }
}

const server = createServer({ shopUrl: env.X402_SHOP_URL || DEFAULT_SHOP_URL, paidFetch, maxPerCallUsd, maxTotalUsd });
await server.connect(new StdioServerTransport());
console.error(`[x402-precheck-mcp] ready. Paid tools: ${paidFetch ? "on" : "off (set X402_PRIVATE_KEY)"}.`);
