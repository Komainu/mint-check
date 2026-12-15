/**
 * 6号商品: Base Token Check（Base の ERC-20 を買う前の点検）
 * 企画: 商品台帳（Notion）の候補「Base Token Check」と、CMD-1 の調査（開発者の要望は「買う・署名する前のトークン点検」が中心）。
 * Mint Check の仕組み（オーナーの種類・Safe・プロキシ・関数名の一致・Sourcify）を ERC-20 向けに使い回す。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 */
import type { Product } from "@/lib/shop/types";
import { isValidAddress, makeClient } from "../mint-check/checks";
import { runTokenCheck } from "./checks";

export const baseTokenCheck: Product = {
  slug: "base-token-check",
  serviceName: "Base Token Check",
  description:
    "Before buying an ERC-20 token on Base: who controls it (renounced, single key, or Safe and its threshold), can the logic be upgraded, is the source verified, how much the owner and deployer hold, and whether functions exist to mint, pause, blacklist, change buy/sell tax, toggle trading or cap wallets. Facts from on-chain reads and bytecode; lists what could not be measured. Not an audit or honeypot simulation, not financial advice.",
  tags: ["erc20", "token-safety", "base", "pre-trade-check", "rug-check"],
  price: () => process.env.TOKEN_CHECK_PRICE || "$0.01",

  bazaar: {
    inputExample: { address: "0x4200000000000000000000000000000000000006" },
    inputSchema: {
      properties: {
        address: {
          type: "string",
          description: "ERC-20 token contract on Base (0x-prefixed, 40 hex characters).",
          pattern: "^0x[0-9a-fA-F]{40}$",
        },
      },
      required: ["address"],
    },
    outputExample: {
      token: { name: "Example", symbol: "EX", decimals: 18, totalSupply: "1000000000" },
      code: { sourceVerified: true, isProxy: false },
      control: { ownerKind: "single_key", insiderShare: [{ role: "deployer", percent: 12.5 }] },
      capabilities: { canMint: false, canPause: false, canBlacklist: true, canChangeFees: true, hasTradingSwitch: true },
      flags: [
        { code: "CAN_BLACKLIST", note: "A blacklist/bot function exists; specific addresses may be blocked from selling." },
        { code: "INSIDER_LARGE_SHARE", note: "The deployer holds 12.5% of the supply." },
      ],
      notMeasured: [{ item: "sellability", reason: "No buy/sell simulation." }],
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        address: { type: "string", description: "ERC-20 token contract on Base.", pattern: "^0x[0-9a-fA-F]{40}$" },
      },
      required: ["address"],
    },
    outputs: {
      type: "object",
      properties: {
        address: { type: "string" },
        checkedAt: { type: "string" },
        token: { type: "object", description: "Name, symbol, decimals, total supply." },
        code: { type: "object", description: "Source verified, deployer, proxy and implementation." },
        control: { type: "object", description: "Owner kind, Safe threshold, owner and deployer share of supply." },
        capabilities: { type: "object", description: "Mint, pause, blacklist, fee, trading-switch and limit functions found in bytecode." },
        flags: { type: "array", items: { type: "object" } },
        notMeasured: { type: "array", items: { type: "object" } },
        disclaimer: { type: "string" },
      },
    },
  },

  async run(input) {
    if (!isValidAddress(input.address)) {
      return { status: 400, body: { error: "address is required: a 0x-prefixed 40-hex token contract on Base. You were not charged." } };
    }
    try {
      const body = await runTokenCheck(input.address, makeClient(process.env.BASE_RPC_URL));
      return { status: 200, body };
    } catch {
      return { status: 502, body: { error: "Upstream RPC failed. You were not charged." } };
    }
  },
};
