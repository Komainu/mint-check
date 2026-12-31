/**
 * 結果の短時間の使い回し（2026-11-22 追加、v0.15）
 *
 * 同じ商品・同じ入力の点検が短時間に何度も来たとき（エージェントのループなど）、
 * 1回目の結果を TTL のあいだ使い回して、RPC の消費と待ち時間を減らす。
 * - 使い回すのは status 200 の結果だけ。エラーは使い回さない。
 * - 同じ入力が同時に来たら、1回の点検を共有する（RPC を二重に叩かない）。
 * - 料金は毎回いただく（支払いの仕組みは変えない）。結果の checkedAt は実際に点検した時刻のまま。
 * - サーバーの各インスタンスの中だけの置き場。最大 MAX 件、古いものから捨てる。
 */

export const DEFAULT_TTL_MS = 60_000;

/**
 * 商品ごとの使い回し時間。x402 Seller Check は使い回さない
 * （売り手が設定を直してすぐ確かめ直すことが多く、古い結果を返すと混乱させるため）。
 */
export const TTL_BY_SLUG: Record<string, number> = { "x402-seller-check": 0, "base-token-watch": 0, "base-usdc-reconcile": 0 };
const MAX = 500;

type Result = { status: number; body: unknown };
type Entry = { at: number; result: Result };

const done = new Map<string, Entry>();
const pending = new Map<string, Promise<Result>>();

export function cacheKey(slug: string, input: Record<string, string | null>): string {
  const norm = Object.keys(input)
    .sort()
    .map(k => {
      const v = (input[k] ?? "").trim();
      // アドレスだけ大文字小文字をそろえる（URL のパスは区別する）
      return [k, /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : v];
    });
  return `${slug}:${JSON.stringify(norm)}`;
}

/** 結果を返す。hit は使い回したかどうか */
export async function cached(
  key: string,
  run: () => Promise<Result>,
  opts: { ttlMs?: number; now?: () => number } = {},
): Promise<{ result: Result; hit: boolean }> {
  const ttl = opts.ttlMs ?? DEFAULT_TTL_MS;
  const now = opts.now ?? Date.now;
  if (ttl <= 0) return { result: await run(), hit: false };
  const e = done.get(key);
  if (e && now() - e.at < ttl) return { result: e.result, hit: true };
  if (e) done.delete(key);

  const inflight = pending.get(key);
  if (inflight) return { result: await inflight, hit: true };

  const p = run();
  pending.set(key, p);
  try {
    const result = await p;
    if (result.status === 200) {
      done.set(key, { at: now(), result });
      while (done.size > MAX) done.delete(done.keys().next().value as string);
    }
    return { result, hit: false };
  } finally {
    pending.delete(key);
  }
}

/** テスト用 */
export function clearCache() {
  done.clear();
  pending.clear();
}
