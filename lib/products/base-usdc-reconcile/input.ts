import type { ProductInput } from "../../shop/types";

export const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const ADDRESS = "^0x[0-9a-fA-F]{40}$";
export const AMOUNT = "^(0|[1-9][0-9]{0,11})([.][0-9]{1,6})?$";
export const ISO = "^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$";
export const RADIUS = "^([1-9]|[1-9][0-9]|[12][0-9]{2}|300)$";
export const PRICE = "$0.001";
export const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export type Query = { recipient: string; sender?: string; at: string; radiusSec: number; amountAtomic: string };
const allowed = ["recipient", "amountUsdc", "at", "sender", "radiusSec"];
const validAddress = (v: string) => new RegExp(ADDRESS).test(v) && !/^0x0{40}$/.test(v);
export function parse(input: ProductInput): Query | string {
  const { recipient, sender, amountUsdc, at } = input;
  const radius = input.radiusSec ?? "30";
  if (Object.keys(input).some((k) => !allowed.includes(k)))
    return "Unexpected field. Use only recipient, amountUsdc, at, sender and radiusSec.";
  if (!recipient || !validAddress(recipient)) return "Use the nonzero recipient address on Base.";
  if (sender != null && !validAddress(sender)) return "Omit sender or supply a nonzero Base address.";
  if (sender?.toLowerCase() === recipient.toLowerCase()) return "Self-transfers are excluded.";
  if (!amountUsdc || !new RegExp(AMOUNT).test(amountUsdc))
    return "Pass amountUsdc as a positive decimal string with at most 6 decimal places.";
  const [whole, fraction = ""] = amountUsdc.split(".");
  const amountAtomic = String(BigInt(whole + fraction.padEnd(6, "0")));
  if (amountAtomic === "0") return "Zero-value transfers cannot match a payment.";
  if (
    !at ||
    !new RegExp(ISO).test(at) ||
    !Number.isFinite(Date.parse(at)) ||
    new Date(at).toISOString() !== at.slice(0, -1) + ".000Z"
  )
    return "Use UTC YYYY-MM-DDTHH:mm:ssZ for at.";
  if (!new RegExp(RADIUS).test(radius)) return "radiusSec must be an integer from 1 to 300.";
  if (Date.parse(at) - Number(radius) * 1000 < Date.parse("2026-11-06T00:00:00Z"))
    return "The search window must start on or after 2026-11-06 UTC.";
  return {
    recipient: recipient.toLowerCase(),
    sender: sender?.toLowerCase(),
    amountAtomic,
    at,
    radiusSec: Number(radius),
  };
}
export async function preflight(req: Request) {
  const params = new URL(req.url).searchParams;
  const input: ProductInput = {};
  if (req.method === "POST") {
    if (params.size) return { error: "Use only the JSON body for POST." };
    let body: unknown;
    try {
      const reader = req.clone().body?.getReader();
      if (!reader || Number(req.headers.get("content-length")) > 2048)
        return { error: "Expected JSON up to 2048 bytes." };
      const buf = new Uint8Array(2048);
      let pos = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (pos + value.length > buf.length) {
          void reader.cancel().catch(() => {});
          return { error: "Body too large." };
        }
        buf.set(value, pos);
        pos += value.length;
      }
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, pos)));
    } catch {
      return { error: "Invalid JSON." };
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Expected a JSON object." };
    for (const [k, v] of Object.entries(body)) {
      if (!allowed.includes(k) || !(typeof v === "string" || (k === "radiusSec" && Number.isSafeInteger(v))))
        return { error: "Use only the documented fields. Send amounts as decimal strings." };
      input[k] = String(v);
    }
  } else {
    for (const [k, v] of params) {
      if (!allowed.includes(k) || k in input) return { error: "Unexpected or duplicate query field." };
      input[k] = v;
    }
  }
  const q = parse(input);
  return typeof q === "string" ? { error: q } : { input };
}
