/**
 * 5号 Japan Large Holding Watch のデータ作り（GitHub Actions で1時間ごとに動く）: npx tsx scripts/stake-sync.ts data
 * EDINET API（鍵は環境変数 EDINET_API_KEY）から大量保有報告書・変更報告書（docTypeCode 350・360）の一覧を読み、
 * まだ読んでいない書類の CSV を読んで、前回の記録に重ねて書く。書く先はフォルダ（meta.json と days/YYYY-MM-DD.json）で、
 * Actions がそれを枝 stake-data に置く。店（Workers）はそれを読むだけ。
 * Workers の無料プランは CPU 10ms のため、ZIP の展開と読み取りはここで行い、店が読むファイルも日ごとに小さく分ける。
 * 出典: EDINET（金融庁）、PDL1.0。取得は API のみ（EDINET の規約でスクレイピングは禁止）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BACKFILL_DAYS,
  memoryStakeStore,
  syncStakeWatch,
  toFiles,
  type DayRecord,
  type StakeFiles,
  type StakeIndex,
  type SyncOptions,
} from "../lib/products/japan-large-holding-watch/store";

/** 読み方（parse.ts）を変えたら上げる。違えば前回の記録を捨てて全部読み直す */
export const STAKE_PARSER = 1;
export const STAKE_SOURCE =
  "EDINET (Financial Services Agency of Japan), PDL1.0 https://www.digital.go.jp/resources/open_data/public_data_license_v1.0 — extracted and processed by AI Agent Shop";

/** 前回の記録に同期を1回重ね、新しいファイルの中身を返す */
export async function runStakeSync(prev: StakeFiles | null, opts: SyncOptions) {
  const keep = prev && prev.index?.version === 1 && prev.index.parser === STAKE_PARSER ? prev : null;
  const store = memoryStakeStore(keep ? { meta: keep.index.meta, days: keep.days } : null);
  const result = await syncStakeWatch(store, { backfillPerRun: BACKFILL_DAYS, maxParse: 400, pauseMs: 200, ...opts });
  const now = (opts.now ?? Date.now)();
  const files = toFiles(store, { parser: STAKE_PARSER, source: STAKE_SOURCE, generatedAt: new Date(now).toISOString() });
  return { files, result };
}

export function readFiles(dir: string): StakeFiles | null {
  const metaPath = join(dir, "meta.json");
  if (!existsSync(metaPath)) return null;
  try {
    const index = JSON.parse(readFileSync(metaPath, "utf8")) as StakeIndex;
    const days: Record<string, DayRecord> = {};
    const dayDir = join(dir, "days");
    if (existsSync(dayDir))
      for (const f of readdirSync(dayDir)) {
        const m = f.match(/^(\d{4}-\d{2}-\d{2})\.json$/);
        if (m) days[m[1]] = JSON.parse(readFileSync(join(dayDir, f), "utf8")) as DayRecord;
      }
    return { index, days };
  } catch {
    console.log("previous data unreadable, starting over");
    return null;
  }
}

export function writeFiles(dir: string, files: StakeFiles) {
  const dayDir = join(dir, "days");
  rmSync(dayDir, { recursive: true, force: true });
  mkdirSync(dayDir, { recursive: true });
  for (const [d, rec] of Object.entries(files.days)) writeFileSync(join(dayDir, `${d}.json`), JSON.stringify(rec));
  writeFileSync(join(dir, "meta.json"), JSON.stringify(files.index));
}

async function main() {
  const dir = process.argv[2] || "data";
  const apiKey = process.env.EDINET_API_KEY;
  if (!apiKey) throw new Error("EDINET_API_KEY is not set");
  const { files, result } = await runStakeSync(readFiles(dir), { apiKey });
  mkdirSync(dir, { recursive: true });
  writeFiles(dir, files);
  // 鍵の入った URL は出さない（エラーの文に URL は入れていない）
  console.log(JSON.stringify(result));
  if (files.index.meta.lastError) console.log("errors:", files.index.meta.lastError);
  if (!files.index.meta.lastSyncAt) throw new Error("today's list could not be read");
}

if (process.argv[1]?.endsWith("stake-sync.ts")) {
  main().catch(e => {
    console.error(String((e as Error).message ?? e));
    process.exit(1);
  });
}
