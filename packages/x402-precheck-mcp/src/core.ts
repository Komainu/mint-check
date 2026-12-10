import { OFFICIAL_USDC } from "x402-precheck";

export const DEFAULT_SHOP_URL = "https://mint-check.xakahiro.workers.dev";
/** Package version. Also sent to the shop as `x-shop-client` so the shop can tell MCP calls apart (self-declared, not proof). */
export const VERSION = "0.1.3";
export const CLIENT_HEADER = { "x-shop-client": `x402-precheck-mcp/${VERSION}` } as const;
const ZERO = /^0x0{40}$/i;
const ADDR = /^0x[0-9a-fA-F]{40}$/;

type Json = Record<string, unknown>;
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** One finding of the free quick check. */
export interface Finding {
  id: string;
  status: "pass" | "warn" | "fail" | "info";
  message: string;
}

export interface QuickCheckResult {
  url: string;
  method: string;
  httpStatus: number | null;
  x402Version: number | null;
  termsIn: "header" | "body" | "none";
  accepts: Array<{
    network: string;
    asset: string;
    officialUsdc: boolean;
    amountAtomic: string | null;
    priceUsd: number | null;
    payTo: string;
  }>;
  findings: Finding[];
  summary: { fail: number; warn: number };
  next: string;
}

function decodeHeader(v: string): Json | null {
  for (const s of [v, v.replace(/-/g, "+").replace(/_/g, "/")]) {
    try {
      return JSON.parse(Buffer.from(s, "base64").toString("utf8")) as Json;
    } catch {
      /* try next */
    }
  }
  try {
    return JSON.parse(v) as Json;
  } catch {
    return null;
  }
}

function sameResource(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.host === y.host && x.pathname.replace(/\/$/, "") === y.pathname.replace(/\/$/, "");
  } catch {
    return false;
  }
}

/**
 * Free check, no payment, no signing: one unpaid request to the endpoint and a read of its 402.
 * Catches the shapes that make buyers fail or lose money before anyone pays.
 */
export async function quickCheck(url: string, method: "GET" | "POST" = "GET", fetcher: FetchLike = fetch): Promise<QuickCheckResult> {
  const findings: Finding[] = [];
  const add = (id: string, status: Finding["status"], message: string) => findings.push({ id, status, message });
  const out: QuickCheckResult = {
    url,
    method,
    httpStatus: null,
    x402Version: null,
    termsIn: "none",
    accepts: [],
    findings,
    summary: { fail: 0, warn: 0 },
    next: "",
  };
  if (!/^https:\/\//i.test(url)) add("url", "fail", "The URL must start with https://.");
  else {
    let res: Response | null = null;
    try {
      res = await fetcher(url, {
        method,
        redirect: "manual",
        headers: method === "POST" ? { "content-type": "application/json" } : undefined,
        body: method === "POST" ? "{}" : undefined,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      add("reachable", "fail", `No answer from the endpoint (${(e as Error).message}).`);
    }
    if (res) {
      out.httpStatus = res.status;
      if (res.status !== 402) {
        add("status402", "fail", `Expected 402 Payment Required for an unpaid request, got ${res.status}.`);
      } else add("status402", "pass", "Answers an unpaid request with 402.");
      let terms: Json | null = null;
      const h = res.headers.get("payment-required");
      if (h) {
        terms = decodeHeader(h);
        out.termsIn = terms ? "header" : "none";
        if (!terms) add("header", "fail", "The PAYMENT-REQUIRED header is not valid base64 JSON.");
      }
      if (!terms) {
        try {
          const body = (await res.text()).slice(0, 65_536);
          const j = JSON.parse(body) as Json;
          if (Array.isArray(j.accepts)) {
            terms = j;
            out.termsIn = "body";
          }
        } catch {
          /* not JSON */
        }
      }
      if (terms) {
        const version = Number(terms.x402Version ?? 1);
        out.x402Version = version;
        if (version >= 2 && out.termsIn === "body") {
          add("termsInHeader", "fail", "x402 v2 terms are only in the body; v2 clients read the PAYMENT-REQUIRED header.");
        }
        const accepts = (terms.accepts as Json[]) ?? [];
        if (accepts.length === 0) add("accepts", "fail", "The 402 lists no payment options.");
        accepts.forEach((a, i) => {
          const p = `accepts[${i}]`;
          const network = String(a.network ?? "");
          const asset = String(a.asset ?? "");
          const payTo = String(a.payTo ?? "");
          const official = OFFICIAL_USDC[network];
          const isUsdc = !!official && official.toLowerCase() === asset.toLowerCase();
          const raw = a.amount ?? a.maxAmountRequired;
          const amountAtomic = raw === undefined ? null : String(raw);
          let priceUsd: number | null = null;
          if (amountAtomic === null || !/^[0-9]+$/.test(amountAtomic)) {
            add(`${p}.amount`, "fail", `${p}: amount ${JSON.stringify(raw)} is not an integer in atomic units.`);
          } else if (isUsdc) priceUsd = Number(amountAtomic) / 1e6;
          if (!official) add(`${p}.network`, "info", `${p}: network ${network} is not one this check knows the official USDC for.`);
          else if (!isUsdc) add(`${p}.asset`, "fail", `${p}: asset ${asset} is not the official USDC on ${network}. Look-alike tokens are used for address poisoning.`);
          else add(`${p}.asset`, "pass", `${p}: official USDC on ${network}.`);
          if (!ADDR.test(payTo)) add(`${p}.payTo`, "fail", `${p}: payTo ${payTo} is not an EVM address.`);
          else if (ZERO.test(payTo)) add(`${p}.payTo`, "fail", `${p}: payTo is the zero address; money sent there is lost.`);
          const extra = (a.extra as Json) ?? {};
          if (version >= 2 && (!extra.name || !extra.version)) {
            add(`${p}.eip712`, "warn", `${p}: extra.name / extra.version missing; signatures may not verify.`);
          }
          if (priceUsd !== null && priceUsd > 1) add(`${p}.price`, "warn", `${p}: price is $${priceUsd} per call.`);
          out.accepts.push({ network, asset, officialUsdc: isUsdc, amountAtomic, priceUsd, payTo });
        });
        const resource = (terms.resource as Json) ?? (accepts[0] as Json | undefined) ?? {};
        const resUrl = String(resource.url ?? resource.resource ?? "");
        if (resUrl && !sameResource(resUrl, url)) add("resource", "warn", `The 402 names a different resource (${resUrl}).`);
        const desc = String(resource.description ?? (accepts[0] as Json | undefined)?.description ?? "");
        if (desc.length > 500) add("description", "fail", `Description is ${desc.length} characters; the CDP facilitator rejects over 500.`);
        const ext = (terms.extensions as Json) ?? {};
        if (!ext.bazaar) add("bazaar", "warn", "No Bazaar extension; the CDP Bazaar will not list this endpoint.");
        else add("bazaar", "pass", "Declares the Bazaar extension.");
      } else if (res.status === 402) add("terms", "fail", "The 402 carries no readable x402 terms (no header, no JSON body with accepts).");
    }
  }
  out.summary = {
    fail: findings.filter(f => f.status === "fail").length,
    warn: findings.filter(f => f.status === "warn").length,
  };
  out.next =
    "Free quick check only. For the on-chain token check (EIP-712 name/version), payTo kind (EOA, EIP-7702, contract) and whether the endpoint is actually listed in the CDP Bazaar with the same price and payTo, use x402_seller_check ($0.01).";
  return out;
}

/** The paid checks sold by the shop. */
export const PRODUCTS = {
  mint_check: {
    slug: "mint-check",
    priceUsd: 0.02,
    title: "Mint Check (NFT contract on Base)",
    description:
      "Before minting an NFT on Base: who controls the contract (single key, renounced, Safe multisig and threshold), upgradeable proxy, verified source, supply and max supply, owner powers to change metadata, supply or price, pause, withdraw or mint extra, holder concentration. Facts only, not an audit. Pays $0.02 in USDC on Base via x402.",
  },
  x402_seller_check: {
    slug: "x402-seller-check",
    priceUsd: 0.01,
    title: "x402 Seller Check (full)",
    description:
      "Full check of an x402 endpoint before paying it, or of your own endpoint: is it listed in the CDP Bazaar and do the listing's price, network and payTo match the live 402; EIP-712 name/version against the token on-chain; payTo kind; description length; Bazaar extension details. Never signs or pays the target. Pays $0.01 in USDC on Base via x402.",
  },
  tokenized_stock_check: {
    slug: "tokenized-stock-check",
    priceUsd: 0.01,
    title: "Tokenized Stock Check (Base)",
    description:
      "Before trading or lending against a tokenized US stock on Base (Coinbase, Dinari): pauses including corporate-action pauses, who can block or seize balances, upgradeability, dividend multiplier, Chainlink price and its age, and whether the US market is open. Not investment advice. Pays $0.01 in USDC on Base via x402.",
  },
} as const;
export type ProductTool = keyof typeof PRODUCTS;

export interface PaidConfig {
  shopUrl: string;
  /** Pays x402; null when no wallet is configured. */
  paidFetch: FetchLike | null;
  maxPerCallUsd: number;
  maxTotalUsd: number;
}

export class Spending {
  spentUsd = 0;
  constructor(private cfg: Pick<PaidConfig, "maxPerCallUsd" | "maxTotalUsd">) {}
  /** Reason the call may not go ahead, or null. */
  refuse(priceUsd: number): string | null {
    if (priceUsd > this.cfg.maxPerCallUsd) return `Price $${priceUsd} is over X402_MAX_PER_CALL_USD ($${this.cfg.maxPerCallUsd}).`;
    if (this.spentUsd + priceUsd > this.cfg.maxTotalUsd + 1e-9) {
      return `This would bring spending in this session to $${(this.spentUsd + priceUsd).toFixed(3)}, over X402_MAX_TOTAL_USD ($${this.cfg.maxTotalUsd}). Restart the server or raise the limit.`;
    }
    return null;
  }
}

export async function callProduct(
  tool: ProductTool,
  params: Record<string, string | undefined>,
  cfg: PaidConfig,
  spending: Spending,
): Promise<{ ok: boolean; text: string }> {
  const p = PRODUCTS[tool];
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, v);
  const url = `${cfg.shopUrl.replace(/\/$/, "")}/api/${p.slug}?${qs}`;
  if (!cfg.paidFetch) {
    return {
      ok: false,
      text: `${p.title} costs $${p.priceUsd} in USDC on Base and needs a wallet. Set X402_PRIVATE_KEY (a key for a small wallet holding a little USDC on Base) in this MCP server's environment and restart it. Endpoint: ${url}`,
    };
  }
  const refused = spending.refuse(p.priceUsd);
  if (refused) return { ok: false, text: refused };
  let res: Response;
  try {
    res = await cfg.paidFetch(url, { method: "GET", headers: { ...CLIENT_HEADER } });
  } catch (e) {
    return { ok: false, text: `Payment or request failed: ${(e as Error).message}` };
  }
  const body = (await res.text()).slice(0, 200_000);
  if (res.ok) spending.spentUsd += p.priceUsd;
  return {
    ok: res.ok,
    text: res.ok ? body : `HTTP ${res.status} (not charged unless the response was 2xx): ${body.slice(0, 2000)}`,
  };
}
