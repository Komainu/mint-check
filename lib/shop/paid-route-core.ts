/**
 * Vercel 版（paid-route.ts）と Cloudflare 版（worker/index.ts）で共通の、有料窓口の部品。
 * Next.js に依存しないこと（Workers の束に Next を入れないため）。
 */
import type { ProductInput } from "./types";

/** 商品が受け付ける入力の名前だけを、GET のクエリか POST の JSON 本文から読む */
export async function readInput(
  request: Request,
  keys: string[],
): Promise<ProductInput | { error: string }> {
  const out: ProductInput = {};
  if (request.method === "POST") {
    let body: unknown;
    try {
      body = await request.clone().json();
    } catch {
      return { error: "Body must be JSON, for example {\"address\":\"0x...\"}." };
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Body must be a JSON object." };
    const b = body as Record<string, unknown>;
    for (const k of keys) {
      const v = b[k];
      // 文字列だけの配列（例: Base Token Check Batch の addresses）はカンマでつなぐ（2026-12-25、CMD-48）
      out[k] =
        typeof v === "string"
          ? v
          : typeof v === "number" && Number.isFinite(v)
            ? String(v)
            : Array.isArray(v) && v.length > 0 && v.length <= 50 && v.every(x => typeof x === "string")
              ? v.join(",")
              : null;
    }
    return out;
  }
  const params = new URL(request.url).searchParams;
  for (const k of keys) out[k] = params.get(k);
  return out;
}
