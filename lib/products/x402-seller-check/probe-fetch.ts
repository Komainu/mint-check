/**
 * Cloudflare Workers 用の点検の送り方（2026-11-28〜）。Node の https と DNS の差し込み（httpsProber）は
 * Workers では動かないので、標準の fetch で1回だけ送る。
 *   - https・443 のみ・資格情報なし・内部アドレスの URL は、送る前に validateTargetUrl で弾く（共通）
 *   - Workers の fetch は Cloudflare の外の公開ネットワークにしか出られない（内部網には届かない）
 *   - リダイレクトは追わない（redirect: "manual"）。本文は 64KB まで、8秒で打ち切る
 */
import type { ProbeResponse, Prober } from "./probe";

const TIMEOUT_MS = 8000;
const MAX_BODY = 64 * 1024;

export function makeFetchProber(fetcher: typeof fetch = fetch): Prober {
  return async (url, method) => {
    const started = Date.now();
    const res = await fetcher(url.toString(), {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "user-agent": "x402-seller-check/0.1 (+https://mint-check.xakahiro.workers.dev)",
        accept: "application/json",
        ...(method === "POST" ? { "content-type": "application/json" } : {}),
      },
      body: method === "POST" ? "{}" : undefined,
    });
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    // 本文は上限まで読んだら切る
    let body = "";
    if (res.body) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BODY) {
          chunks.push(value.slice(0, value.length - (size - MAX_BODY)));
          await reader.cancel().catch(() => undefined);
          break;
        }
        chunks.push(value);
      }
      const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let o = 0;
      for (const c of chunks) {
        all.set(c, o);
        o += c.length;
      }
      body = new TextDecoder().decode(all);
    }
    const out: ProbeResponse = { status: res.status, headers, body, latencyMs: Date.now() - started };
    return out;
  };
}

/** Cloudflare Workers の上で動いているか */
export function onCloudflareWorkers(): boolean {
  return typeof navigator !== "undefined" && (navigator as { userAgent?: string }).userAgent === "Cloudflare-Workers";
}
