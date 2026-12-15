/**
 * 店が読む記録: GitHub Actions が作る枝 stake-data の meta.json と days/YYYY-MM-DD.json。
 * meta.json は5分、日のファイルは meta.json の generatedAt が変わるまで使い回す。頼まれた期間の日だけ読む。
 * テストでは setStakeStore で置き場所を差し替える（そのときはそちらを使う）。
 */
import { getStakeStore, type DayRecord, type StakeIndex, type StakeMeta, type StakeStore } from "./store";

export const STAKE_DATA_BASE = "https://raw.githubusercontent.com/Komainu/mint-check/stake-data";
const CACHE_MS = 5 * 60_000;

export type StakeFetch = (path: string) => Promise<unknown>;

const defaultFetch: StakeFetch = async path => {
  const res = await fetch(`${STAKE_DATA_BASE}/${path}`, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};
let get: StakeFetch = defaultFetch;
let cache: { at: number; index: StakeIndex; days: Map<string, Promise<DayRecord>> } | null = null;

/** テスト用: ファイルの読み方を差し替える（null で元に戻す） */
export function setStakeLoader(f: StakeFetch | null) {
  get = f ?? defaultFetch;
  cache = null;
}

async function index(now: number) {
  if (cache && now - cache.at < CACHE_MS) return cache;
  const idx = (await get("meta.json")) as StakeIndex;
  if (!idx || idx.version !== 1 || !idx.meta?.days) throw new Error("unexpected stake data");
  const keepDays = cache && cache.index.generatedAt === idx.generatedAt ? cache.days : new Map<string, Promise<DayRecord>>();
  cache = { at: now, index: idx, days: keepDays };
  return cache;
}

/** 記録の置き場所（読むだけ）。meta.json が読めなければ例外 */
export async function loadStakeStore(now = Date.now()): Promise<StakeStore> {
  const override = getStakeStore();
  if (override) return override;
  const c = await index(now);
  const meta: StakeMeta = c.index.meta;
  return {
    async getMeta() {
      return meta;
    },
    async getDay(date) {
      if (!meta.days[date]?.count) return null;
      let p = c.days.get(date);
      if (!p) {
        p = (get(`days/${date}.json`) as Promise<DayRecord>).then(r => {
          if (!r || r.version !== 1 || r.date !== date) throw new Error("unexpected day data");
          return r;
        });
        p.catch(() => c.days.delete(date));
        c.days.set(date, p);
      }
      return p;
    },
    async putMeta() {
      throw new Error("read only");
    },
    async putDay() {
      throw new Error("read only");
    },
  };
}
