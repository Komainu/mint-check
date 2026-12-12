/**
 * 新規上場の記録の置き場所と、定期実行の本体。
 * 本番（Cloudflare Workers）は KV（バインディング名 HL_RADAR）に1件だけ置く。
 * 置き場所がない環境（旧 Vercel 版・テストの一部）では有料窓口は課金せずに断る。
 */
import { fetchAllMarkets, type HlOptions } from "./hl";
import { updateState, type RadarState } from "./radar";

export interface RadarStore {
  get(): Promise<RadarState | null>;
  put(s: RadarState): Promise<void>;
}

const KEY = "radar-state-v1";

/** Cloudflare KV の最小限の形（@cloudflare/workers-types に依存しないため） */
export type KvLike = {
  get(key: string, type: "json"): Promise<unknown>;
  put(key: string, value: string): Promise<void>;
};

export function kvStore(kv: KvLike): RadarStore {
  return {
    async get() {
      const v = (await kv.get(KEY, "json")) as RadarState | null;
      return v && v.version === 1 ? v : null;
    },
    async put(s) {
      await kv.put(KEY, JSON.stringify(s));
    },
  };
}

export function memoryStore(initial: RadarState | null = null): RadarStore & { value: RadarState | null } {
  const st = {
    value: initial,
    async get() {
      return st.value ? structuredClone(st.value) : null;
    },
    async put(s: RadarState) {
      st.value = structuredClone(s);
    },
  };
  return st;
}

let current: RadarStore | null = null;
export function setRadarStore(s: RadarStore | null) {
  current = s;
}
export function getRadarStore(): RadarStore | null {
  return current;
}

/** 定期実行（5分ごと）: 全市場を読み、新規上場の記録を進める */
export async function refreshRadar(store: RadarStore, opts: HlOptions & { now?: () => number } = {}) {
  const { dexNames, markets } = await fetchAllMarkets(opts);
  const prev = await store.get();
  const next = updateState(prev, dexNames, markets, (opts.now ?? Date.now)());
  await store.put(next);
  return { markets: markets.length, venues: dexNames.length, listings: Object.keys(next.listings).length, firstRun: !prev };
}
