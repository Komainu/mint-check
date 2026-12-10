# @sankaku1128/x402-precheck-mcp

An MCP server that gives your agent checks to run **before it pays or mints on Base**.

| Tool | Price | What it answers |
|---|---|---|
| `x402_quick_check` | **free** | Is this x402 endpoint safe to pay? One unpaid request, read of the 402: official USDC or a look-alike token, zero or invalid `payTo`, v2 terms missing from the header, bad amount, description over the CDP 500-character limit, Bazaar extension present. Gives the USD price. Never pays or signs. |
| `x402_seller_check` | $0.01 | The full seller check: is the endpoint listed in the CDP Bazaar with the same price, network and `payTo`; EIP-712 `name`/`version` against the token on-chain; `payTo` kind (EOA, EIP-7702, contract). Good for your own endpoint too. |
| `mint_check` | $0.02 | Before minting an NFT on Base: who controls the contract (single key, renounced, Safe and threshold), proxy, verified source, supply, owner powers (metadata, price, pause, withdraw, extra mints), holder concentration. |
| `tokenized_stock_check` | $0.01 | Before trading a tokenized US stock on Base (Coinbase, Dinari): pauses, who can block or seize balances, upgradeability, dividend multiplier, Chainlink price age, US market hours. |

Paid tools pay in USDC on Base with [x402](https://x402.org) — no account, no API key.
The free tool works with no wallet at all.

## Add it to your client

Claude Code:

```sh
claude mcp add x402-precheck -- npx -y @sankaku1128/x402-precheck-mcp
```

Claude Desktop / Cursor (`mcpServers`), free tool only, no wallet:

```json
{
  "mcpServers": {
    "x402-precheck": {
      "command": "npx",
      "args": ["-y", "@sankaku1128/x402-precheck-mcp"]
    }
  }
}
```

The package name starts with `@sankaku1128/`. Do not shorten it: an unscoped `x402-precheck-mcp` is not this package.

### Turn on the paid tools

Add the key of a **separate, small wallet** (a few dollars of USDC on Base, nothing else) as `X402_PRIVATE_KEY`:

```json
{
  "mcpServers": {
    "x402-precheck": {
      "command": "npx",
      "args": ["-y", "@sankaku1128/x402-precheck-mcp"],
      "env": {
        "X402_PRIVATE_KEY": "<0x followed by 64 hex characters>"
      }
    }
  }
}
```

With Claude Code: `claude mcp add x402-precheck -e X402_PRIVATE_KEY=<key> -- npx -y @sankaku1128/x402-precheck-mcp`.

- **The key** must be `0x` plus 64 hex characters. Anything else turns the paid tools off (the server says so on start). Keep it out of prompts, repositories and shared logs.
- **Fund it with USDC on Base** (network `eip155:8453`). USDC on another network does not count. The wallet does not need ETH for gas: x402 payments are signed messages and the facilitator pays the gas.
- **Limits**: `X402_MAX_PER_CALL_USD` (default `0.05`) and `X402_MAX_TOTAL_USD` (default `1`, per server session) in the same `env` block. Restarting the server resets the session total.
- **Free vs paid**: start with `x402_quick_check`, which needs no wallet. The three paid checks charge the listed price in USDC on Base, and only when the check answers with success.

## Try it without a wallet

Ask your agent: *"Use x402_quick_check on https://mint-check.xakahiro.workers.dev/api/mint-check"*.
It reads the 402 and reports the price, token and payee without paying. The same shop also documents its
HTTP endpoints for agents in [SKILL.md](https://mint-check.xakahiro.workers.dev/SKILL.md).

## Settings (environment)

| Variable | Default | |
|---|---|---|
| `X402_PRIVATE_KEY` | none | Turns on the paid tools. Use a separate wallet that holds only a few dollars of USDC on Base. Without it, paid tools reply with their price and do not pay. |
| `X402_MAX_PER_CALL_USD` | `0.05` | Never pay more than this for one call. |
| `X402_MAX_TOTAL_USD` | `1` | Never spend more than this per server session. |
| `X402_SHOP_URL` | public shop | Point to another deployment. |

Before every payment the server also refuses anything that is not the official USDC of the network or goes to the
zero address (via [x402-precheck](https://www.npmjs.com/package/x402-precheck)). It is only charged when the
check answers with success.

## What it is not

Facts about contracts and payment terms, not an audit, a guarantee that an asset or seller is safe, investment advice or a judgement of whether a seller is honest.

MIT
