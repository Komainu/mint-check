import type { ProductInput } from "../../shop/types";
import { isSource, SOURCES } from "./sources";

export const HASH = "^0x[0-9a-fA-F]{64}$";
export const ADDRESS = "^0x[0-9a-fA-F]{40}$";
export const NUMBER = "^[1-9][0-9]{0,11}$";
export const BPS = "^(off|0|[1-9][0-9]{0,3}|10000)$";
export const DEFAULT_BPS = "100";
const fields = ["address", "sinceBlock", "sinceHash", "supplyBps", "ref"];
export type Query = { address: string; sinceBlock?: number; sinceHash?: string; supplyBps: string; ref?: string };

export function parseQuery(input: ProductInput): Query | string {
  const { address, sinceBlock, sinceHash, supplyBps, ref } = input;
  if (Object.keys(input).some((k) => !fields.includes(k))) return "Unknown field. Use " + fields.join(", ") + ".";
  if (!address || !new RegExp(ADDRESS).test(address) || /^0x0{40}$/.test(address))
    return "Use a nonzero Base token address (0x + 40 hex).";
  if (sinceBlock != null && !new RegExp(NUMBER).test(sinceBlock))
    return "sinceBlock must be a positive decimal block number.";
  if (sinceHash != null && (!sinceBlock || !new RegExp(HASH).test(sinceHash)))
    return "Use sinceHash (0x + 64 hex) with sinceBlock.";
  if (supplyBps != null && !new RegExp(BPS).test(supplyBps))
    return "supplyBps must be off or an integer from 0 to 10000.";
  if (ref != null && !isSource(ref)) return "Unknown ref. Omit it or use " + SOURCES.join(", ") + ".";
  return {
    address: address.toLowerCase(),
    sinceBlock: sinceBlock ? Number(sinceBlock) : undefined,
    sinceHash: sinceHash?.toLowerCase(),
    supplyBps: supplyBps ?? DEFAULT_BPS,
    ref: ref ?? undefined,
  };
}

// sinceBlock の誤記や空値で、意図せず初回料金が発生するのを防ぐ。
async function readStrict(request: Request): Promise<ProductInput | string> {
  const params = new URL(request.url).searchParams;
  const input: ProductInput = {};
  if (request.method === "POST") {
    if (params.size) return "Use only a JSON body for POST.";
    let body: unknown;
    try {
      const bytes = new Uint8Array(2048);
      if (Number(request.headers.get("content-length")) > bytes.length) return "Body too large.";
      const stream = request.clone().body?.getReader();
      if (!stream) return "Expected JSON.";
      let size = 0;
      while (true) {
        const { done, value } = await stream.read();
        if (done) break;
        if (size + value.length > bytes.length) {
          void stream.cancel().catch(() => {});
          return "Body too large.";
        }
        bytes.set(value, size);
        size += value.length;
      }
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
    } catch {
      return "Expected JSON.";
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return "Expected a JSON object.";
    for (const [k, v] of Object.entries(body)) {
      if (
        !fields.includes(k) ||
        !(typeof v === "string" || ((k === "supplyBps" || k === "sinceBlock") && Number.isSafeInteger(v)))
      )
        return "Unknown field or invalid value. Pass next as the entire JSON body.";
      input[k] = String(v);
    }
  } else {
    for (const [k, v] of params) {
      if (!fields.includes(k) || k in input) return "Unknown or duplicate query field.";
      input[k] = v;
    }
  }
  const parsed = parseQuery(input);
  return typeof parsed === "string" ? parsed : input;
}
export async function preflight(request: Request) {
  const result = await readStrict(request);
  return typeof result === "string" ? { error: result } : { input: result };
}
