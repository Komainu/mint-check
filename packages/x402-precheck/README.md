# x402-precheck

Check an x402 seller before your agent pays it.

A hook for x402 clients (`@x402/core` v2). The first time your agent is about to pay a seller, it makes one
$0.01 call to [x402 Seller Check](https://mint-check.xakahiro.workers.dev/SKILL.md), which reads the seller's
402 and the token on Base. Then:

- **It stops the payment** only when the payment would fail or the money would be lost:
  - the `payTo` you are about to pay is not a valid address, or is the zero address
  - the 402's EIP-712 `name`/`version` do not match the token on-chain (your signature cannot verify)
  - the description is over the CDP facilitator's 500-character limit (CDP rejects the payment)
- **Everything else is reported, not blocked**: the real price in USD, whether `payTo` is an EOA, EIP-7702
  account or contract, and whether the seller is listed in the CDP Bazaar with the same price and `payTo`.

**Two free checks run first, on every payment** (no network call, no $0.01, trusted sellers included):

- the token must be the **official USDC** of that network (Base: `0x8335…2913`). Look-alike "USDC" tokens
  are being used for address poisoning on Base; a 402 asking for any other token is stopped. Accept other
  tokens with `allowedAssets`, or turn this off with `assetPolicy: "any"`.
- `payTo` must not be the zero address.

You can also call this check on its own: `localDecision(selectedRequirements)`.

Each seller (resource + `payTo` + network) is checked once per 24 hours. If the check service does not
answer, the payment goes ahead (set `onUnavailable: "abort"` to change that). Payments to the check service
itself are never checked, so the hook cannot loop.

## Install

```sh
npm install x402-precheck
```

## Use

```ts
import { x402Client } from "@x402/core/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { x402Precheck } from "x402-precheck";

const client = new x402Client();
// ...register your scheme and signer as usual...

const paidFetch = wrapFetchWithPayment(fetch, client);

client.onBeforePaymentCreation(
  x402Precheck({
    paidFetch, // pays the $0.01 checks
    onReport: e => console.log("[precheck]", e.type, e.resource),
  }),
);

// From now on, paying an unknown seller first runs the check.
const res = await paidFetch("https://some-seller.example/api/data");
```

## Options

| Option | Default | |
|---|---|---|
| `paidFetch` | (required) | A fetch that can pay x402. Each check costs $0.01 in USDC on Base. |
| `method` | `"GET"` | HTTP method of the seller's paid route, or a function of the resource URL. |
| `trusted` | `[]` | `payTo` addresses or hostnames you already trust. Never checked. |
| `minAmountAtomic` | none | Skip the check for payments smaller than this (USDC: `10000n` = $0.01). |
| `ttlMs` | 24 hours | How long one check of a seller counts. |
| `onUnavailable` | `"allow"` | `"abort"` to block payments when the check service does not answer. |
| `assetPolicy` | `"official-usdc"` | `"any"` to stop checking which token is paid. |
| `allowedAssets` | `[]` | Token addresses you accept in addition to official USDC. |
| `decide` | none | Your own rule: `(report, selected) => ({ abort: true, reason })` to stop a payment. |
| `onReport` | none | Called for every check, skip and failure. |
| `checkUrl` | public Seller Check | Point to another deployment. |

## For sellers: is your endpoint in the Bazaar?

The same Seller Check works on your own endpoint. If your 402 answers and payments settle but you cannot find
yourself in the CDP Bazaar, call Seller Check with your paid URL ($0.01). `bazaarListing` shows whether you are
listed and whether the listing matches your live price, network and `payTo`; `checks` names what it can see that
keeps endpoints out, such as missing Bazaar input or output examples or v2 terms outside the `PAYMENT-REQUIRED`
header. CDP lists an endpoint only after its first payment settles through the CDP facilitator.

## What it is not

It looks at the payment terms and the token on-chain. It does not judge whether a seller is honest or
whether what it sells is worth the price, and it never sees what the seller returns after payment.

## License

MIT
