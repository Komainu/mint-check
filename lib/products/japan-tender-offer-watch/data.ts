/**
 * 8号 Japan Tender Offer Watch の記録の読み込み。
 * GitHub Actions（.github/workflows/tob-data.yml）が1時間ごとに枝 tob-data の tob.json を書き直す。店はそれを読むだけ。
 */
import type { TobCase } from "./cases";

export const TOB_DATA_URL = "https://raw.githubusercontent.com/Komainu/mint-check/tob-data/tob.json";
export const TOB_SOURCE =
  "Source: EDINET, Financial Services Agency of Japan (https://disclosure2.edinet-fsa.go.jp/), used under the Public Data License 1.0 (PDL1.0). Extracted and processed by AI Agent Shop; not the original filings.";

export interface TobData {
  version: 1;
  generatedAt: string;
  source: string;
  /** 読み始めた日（これより前に始まった公開買付は載っていない） */
  coverageFrom?: string | null;
  cases: TobCase[];
}

type Loader = () => Promise<TobData>;

let cache: { at: number; data: TobData } | null = null;
const defaultLoader: Loader = async () => {
  if (cache && Date.now() - cache.at < 5 * 60_000) return cache.data;
  const res = await fetch(TOB_DATA_URL, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as TobData;
  cache = { at: Date.now(), data };
  return data;
};
let loader: Loader = defaultLoader;

export function loadTobData(): Promise<TobData> {
  return loader();
}

/** テスト用に差し替える（null で元に戻す） */
export function setTobLoader(l: Loader | null) {
  loader = l ?? defaultLoader;
  cache = null;
}
