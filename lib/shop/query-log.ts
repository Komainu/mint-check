/**
 * 照会対象の記録（2026-11-22 追加）
 *
 * 売上記録に「客が何を調べたか」（NFT・トークンのアドレス、x402 の窓口 URL）を足すための仲立ち。
 * 支払いは「品物を返したあとで決済」の順なので、品物を作るときに照会対象を覚え、
 * 決済が済んだあとの売上記録で取り出す。目印は支払いの署名に入っている nonce（1回ごとに違う番号）。
 * - 同じリクエストの中でだけ使う小さな置き場（最大200件、古いものから捨てる）。
 * - x402 の窓口 URL は origin とパスだけにする（クエリに鍵などが入っていても残さない）。
 */

const MAX = 200;
const store = new Map<string, string>();

/** 照会対象を記録用の文字列にする。値がなければ null */
export function describeTarget(input: Record<string, string | null>): string | null {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(input)) {
    if (v == null || v === "") continue;
    // まとめ照会（Base Token Check Batch）は件数の印 batch=N を先頭に置く（2026-12-25、CMD-48）
    if (k === "addresses") {
      const list = v.split(/[\s,;]+/).filter(Boolean);
      parts.push(`batch=${list.length} ${list.join(",")}`);
      continue;
    }
    let value = v.trim().slice(0, 300);
    if (/^https?:\/\//i.test(value)) {
      try {
        const u = new URL(value);
        value = `${u.origin}${u.pathname}`;
      } catch {
        value = value.split(/[?#]/)[0];
      }
    }
    parts.push(k === "address" ? value : `${k}=${value}`);
  }
  return parts.length ? parts.join(" ").slice(0, 500) : null;
}

/** 支払いの見出し（PAYMENT-SIGNATURE または X-PAYMENT）から nonce を取り出す */
export function nonceFromPaymentHeader(header: string | null): string | null {
  if (!header) return null;
  try {
    const json = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    return nonceFromPayload(json);
  } catch {
    return null;
  }
}

/** 支払いの中身から nonce を取り出す（EIP-3009 の authorization.nonce） */
export function nonceFromPayload(paymentPayload: unknown): string | null {
  const p = paymentPayload as { payload?: { authorization?: { nonce?: unknown } } } | null;
  const n = p?.payload?.authorization?.nonce;
  return typeof n === "string" && n.length > 0 ? n.toLowerCase() : null;
}

/**
 * 経路の印（2026-12-10 追加、CMD-25）
 * 店の MCP サーバー（@sankaku1128/x402-precheck-mcp）は、店を呼ぶときに見出し
 * `x-shop-client: x402-precheck-mcp/<版>` を付ける。決まった形に合うときだけ、照会対象の末尾に ` via=mcp` を足す。
 * 合わない値は捨てる（外から来た文字を記録に入れないため）。名乗るだけの印なので参考情報として扱う。
 */
const MCP_CLIENT = /^x402-precheck-mcp\/\d+\.\d+\.\d+$/;

export function viaTag(clientHeader: string | null | undefined): string | null {
  return clientHeader && MCP_CLIENT.test(clientHeader.trim()) ? "via=mcp" : null;
}

/** 照会対象に経路の印を足す。どちらもなければ null */
export function withVia(target: string | null, clientHeader: string | null | undefined): string | null {
  const via = viaTag(clientHeader);
  if (!via) return target;
  return target ? `${target} ${via}` : via;
}

export function rememberTarget(nonce: string | null, target: string | null) {
  if (!nonce || !target) return;
  store.set(nonce, target);
  while (store.size > MAX) store.delete(store.keys().next().value as string);
}

export function takeTarget(nonce: string | null): string | null {
  if (!nonce) return null;
  const t = store.get(nonce) ?? null;
  store.delete(nonce);
  return t;
}
