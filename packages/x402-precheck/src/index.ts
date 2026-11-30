/**
 * x402-precheck: check an x402 seller before your agent pays it.
 *
 * Plugs into the x402 client's `onBeforePaymentCreation` hook. The first time your agent is about to pay
 * a seller (resource + payTo), it asks x402 Seller Check (one $0.01 call) to look at that seller's 402 and
 * the token on-chain. It stops the payment only when the payment would fail or the money would be lost:
 *   - the payTo you are about to pay is not a valid address, or is the zero address
 *   - the EIP-712 name/version in the 402 do not match the token on-chain (your signature cannot verify)
 *   - the description is over the CDP facilitator's 500-character limit (CDP rejects the payment)
 * Everything else is passed to `onReport` and the payment goes ahead. If the check service cannot be
 * reached, the payment goes ahead by default (`onUnavailable: "allow"`).
 *
 * Before any of that, two free local checks run on every payment (no network call, trusted sellers included):
 *   - the asset must be the official USDC for that network (fake look-alike tokens are being used for
 *     address poisoning on Base); allow other tokens with `allowedAssets`, or turn this off with `assetPolicy: "any"`
 *   - payTo must not be the zero address
 */
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";

/** Official (native, Circle-issued) USDC per CAIP-2 network. */
export const OFFICIAL_USDC: Record<string, string> = {
  "eip155:8453": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // Base
  "eip155:84532": "0x036CbD53842c5426634e7929541eC2318f3dCF7e", // Base Sepolia
  "eip155:1": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", // Ethereum
  "eip155:42161": "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", // Arbitrum One
  "eip155:10": "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", // OP Mainnet
  "eip155:137": "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", // Polygon PoS
  "eip155:43114": "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", // Avalanche C-Chain
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // Solana
};

/**
 * Free local check, no network: is this payment in a token we accept, to a non-zero payee?
 * Returns an abort decision, or { abort: false }.
 */
export function localDecision(
  selected: PaymentRequirements,
  opts: { assetPolicy?: "official-usdc" | "any"; allowedAssets?: string[] } = {},
): PrecheckDecision {
  if (/^0x0{40}$/i.test(String(selected.payTo))) return { abort: true, reason: "x402-precheck: payTo is the zero address." };
  if ((opts.assetPolicy ?? "official-usdc") === "any") return { abort: false };
  const asset = String(selected.asset ?? "");
  const allowed = new Set((opts.allowedAssets ?? []).map(a => a.toLowerCase()));
  if (allowed.has(asset.toLowerCase())) return { abort: false };
  const official = OFFICIAL_USDC[selected.network];
  if (!official) {
    return {
      abort: true,
      reason: `x402-precheck: no official USDC is known for network ${selected.network}; add the token to allowedAssets to pay it.`,
    };
  }
  if (official.toLowerCase() !== asset.toLowerCase()) {
    return {
      abort: true,
      reason: `x402-precheck: asset ${asset} is not the official USDC on ${selected.network} (${official}). Look-alike tokens are used for address poisoning; add it to allowedAssets only if you mean to pay in it.`,
    };
  }
  return { abort: false };
}

export const DEFAULT_CHECK_URL = "https://mint-check.xakahiro.workers.dev/api/x402-seller-check";

export type CheckStatus = "pass" | "warn" | "fail" | "info";
export type SellerReport = {
  url: string;
  result: "payable" | "payable_with_warnings" | "has_problems" | "not_payable";
  summary: Record<CheckStatus, number>;
  accepts?: {
    network?: string | null;
    amountAtomic?: string | null;
    priceUsd?: number | null;
    payTo?: string | null;
    payToKind?: string | null;
  }[];
  checks: { id: string; status: CheckStatus; message: string }[];
  bazaarListing?: unknown;
  notMeasured?: { item: string; reason: string }[];
};

/** Any fetch-like function that can pay x402, e.g. the result of `wrapFetchWithPayment(fetch, client)`. */
export type PaidFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type PrecheckDecision = { abort: true; reason: string } | { abort: false };

export type PrecheckEvent =
  | { type: "checked"; resource: string; payTo: string; report: SellerReport; decision: PrecheckDecision }
  | { type: "skipped"; resource: string; payTo: string; why: "cached" | "trusted" | "self" | "below_min" }
  | { type: "blocked_locally"; resource: string; payTo: string; decision: PrecheckDecision }
  | { type: "unavailable"; resource: string; payTo: string; error: string; decision: PrecheckDecision };

export type PrecheckOptions = {
  /**
   * A fetch that can pay x402 (for example `wrapFetchWithPayment(fetch, client)` from `@x402/fetch`).
   * Each check costs $0.01 in USDC on Base. Payments to the check service itself are never checked.
   */
  paidFetch: PaidFetch;
  /** Seller Check endpoint. Default: the public x402 Seller Check. */
  checkUrl?: string;
  /** HTTP method the seller's paid route uses. Default "GET". Can depend on the resource URL. */
  method?: "GET" | "POST" | ((resourceUrl: string) => "GET" | "POST");
  /** payTo addresses or hostnames you already trust: never checked. */
  trusted?: string[];
  /** Skip the check when the payment is smaller than this many atomic units (USDC: 10000 = $0.01). Default 0. */
  minAmountAtomic?: bigint;
  /** How long one check of a seller counts. Default 24 hours. */
  ttlMs?: number;
  /** What to do when the check service does not answer. Default "allow". */
  onUnavailable?: "allow" | "abort";
  /** Which tokens may be paid. Default "official-usdc": only the official USDC of the network. */
  assetPolicy?: "official-usdc" | "any";
  /** Extra token addresses you accept (checked before the asset policy). */
  allowedAssets?: string[];
  /** Your own rule. Called after the built-in one; return { abort: true, reason } to stop the payment. */
  decide?: (report: SellerReport, selected: PaymentRequirements) => PrecheckDecision | undefined;
  /** Called for every check, skip or failure (for logging). */
  onReport?: (event: PrecheckEvent) => void;
  /** Clock, for tests. */
  now?: () => number;
};

type HookContext = { paymentRequired: PaymentRequired; selectedRequirements: PaymentRequirements };
type HookResult = void | { abort: true; reason: string };

function lower(s: unknown): string {
  return typeof s === "string" ? s.toLowerCase() : "";
}

function resourceKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, "") || "/"}`;
  } catch {
    return url;
  }
}

/** The built-in rule: stop only when the selected payment would fail or lose money. */
export function builtInDecision(report: SellerReport, selected: PaymentRequirements): PrecheckDecision {
  const fails = report.checks.filter(c => c.status === "fail");
  const desc = fails.find(c => c.id === "description");
  if (desc) return { abort: true, reason: `x402-precheck: ${desc.message}` };
  // Find the accepts[] entry the client selected, by network + payTo + amount.
  const idx = (report.accepts ?? []).findIndex(
    a =>
      lower(a.payTo) === lower(selected.payTo) &&
      (a.network ?? "") === selected.network &&
      String(a.amountAtomic ?? "") === String(selected.amount),
  );
  const prefix = idx >= 0 ? `accepts[${idx}].` : null;
  for (const c of fails) {
    const targeted = prefix ? c.id.startsWith(prefix) : /^accepts\[\d+\]\./.test(c.id) && (report.accepts?.length ?? 0) === 1;
    if (!targeted) continue;
    if (c.id.endsWith(".payTo") || c.id.endsWith(".eip712")) return { abort: true, reason: `x402-precheck: ${c.message}` };
  }
  if (/^0x0{40}$/i.test(String(selected.payTo))) return { abort: true, reason: "x402-precheck: payTo is the zero address." };
  return { abort: false };
}

/**
 * Create the hook. Register it with `client.onBeforePaymentCreation(x402Precheck({ paidFetch }))`.
 */
export function x402Precheck(options: PrecheckOptions): (context: HookContext) => Promise<HookResult> {
  const checkUrl = options.checkUrl ?? DEFAULT_CHECK_URL;
  const checkOrigin = new URL(checkUrl).origin.toLowerCase();
  const ttl = options.ttlMs ?? 24 * 60 * 60 * 1000;
  const now = options.now ?? Date.now;
  const trusted = new Set((options.trusted ?? []).map(s => s.toLowerCase()));
  const seen = new Map<string, { at: number; decision: PrecheckDecision }>();
  const inflight = new Map<string, Promise<PrecheckDecision>>();
  const report = (e: PrecheckEvent) => {
    try {
      options.onReport?.(e);
    } catch {
      // logging must never break a payment
    }
  };

  return async ({ paymentRequired, selectedRequirements }) => {
    const resource = paymentRequired.resource?.url ?? "";
    const payTo = String(selectedRequirements.payTo ?? "");
    let host = "";
    try {
      host = new URL(resource).host.toLowerCase();
    } catch {
      host = "";
    }
    // Free local checks first (trusted sellers and the check service included).
    const local = localDecision(selectedRequirements, options);
    if (local.abort) {
      report({ type: "blocked_locally", resource, payTo, decision: local });
      return local;
    }
    // Never check the check service itself (the hook would call itself forever).
    if (host && `https://${host}` === checkOrigin) return report({ type: "skipped", resource, payTo, why: "self" });
    if (trusted.has(payTo.toLowerCase()) || (host && trusted.has(host)))
      return report({ type: "skipped", resource, payTo, why: "trusted" });
    if (options.minAmountAtomic !== undefined) {
      try {
        if (BigInt(selectedRequirements.amount) < options.minAmountAtomic)
          return report({ type: "skipped", resource, payTo, why: "below_min" });
      } catch {
        // amount not an integer: check it
      }
    }

    const key = `${resourceKey(resource)}|${payTo.toLowerCase()}|${selectedRequirements.network}`;
    const hit = seen.get(key);
    if (hit && now() - hit.at < ttl) {
      report({ type: "skipped", resource, payTo, why: "cached" });
      return hit.decision.abort ? hit.decision : undefined;
    }

    let pending = inflight.get(key);
    if (!pending) {
      pending = (async (): Promise<PrecheckDecision> => {
        const method = typeof options.method === "function" ? options.method(resource) : (options.method ?? "GET");
        const q = new URL(checkUrl);
        q.searchParams.set("url", resource);
        q.searchParams.set("method", method);
        try {
          const res = await options.paidFetch(q.toString(), { headers: { accept: "application/json" } });
          if (!res.ok) throw new Error(`check service answered ${res.status}`);
          const body = (await res.json()) as SellerReport;
          if (!body || !Array.isArray(body.checks)) throw new Error("check service returned an unexpected body");
          let decision = builtInDecision(body, selectedRequirements);
          if (!decision.abort && options.decide) decision = options.decide(body, selectedRequirements) ?? decision;
          seen.set(key, { at: now(), decision });
          report({ type: "checked", resource, payTo, report: body, decision });
          return decision;
        } catch (e) {
          const decision: PrecheckDecision =
            options.onUnavailable === "abort"
              ? { abort: true, reason: `x402-precheck: the seller check did not answer (${(e as Error).message}).` }
              : { abort: false };
          report({ type: "unavailable", resource, payTo, error: (e as Error).message, decision });
          return decision;
        } finally {
          inflight.delete(key);
        }
      })();
      inflight.set(key, pending);
    }
    const decision = await pending;
    return decision.abort ? decision : undefined;
  };
}

export default x402Precheck;
