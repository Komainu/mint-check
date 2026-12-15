/**
 * 大量保有報告書の記録と、同期の本体。
 * 同期は GitHub Actions（.github/workflows/stake-data.yml、1時間ごと）が scripts/stake-sync.ts で動かし、
 * 結果を枝 stake-data（meta.json と日ごとのファイル）に書く。店（Workers）はそれを読むだけ。
 * Workers の無料プランは CPU 10ms のため、ZIP の展開と CSV の読み取りは店の中ではしない（7号と同じ作り）。
 */
import { downloadCsvZip, listLargeHoldingDocs, type EdinetDoc, type EdinetOptions } from "./edinet";
import { parseReport, type ParsedReport } from "./parse";
import { csvRowsFromZip } from "./zip";

export const BACKFILL_DAYS = 31;
const MAX_ATTEMPTS = 3;

export type ReportType = "new" | "change" | "amendment" | "other";

export type Filing = {
  docID: string;
  submitDateTime: string | null;
  filerName: string | null;
  filerEdinetCode: string | null;
  issuerEdinetCode: string | null;
  reportType: ReportType;
  special: boolean;
  description: string | null;
  parentDocID: string | null;
  /** pending = まだ読んでいない、ok = 読めた、failed = 3回失敗、no_csv = CSV 版がない */
  parse: "pending" | "ok" | "failed" | "no_csv";
  attempts: number;
  report: ParsedReport | null;
};

export type DayRecord = { version: 1; date: string; filings: Filing[] };

export type DayState = { listedAt: number; count: number; pending: number };
export type StakeMeta = {
  version: 1;
  startedAt: number;
  /** 当日の一覧を最後に読めた時刻。これが古いと有料窓口は課金せずに断る */
  lastSyncAt: number;
  lastError: string | null;
  days: Record<string, DayState>;
};

export interface StakeStore {
  getMeta(): Promise<StakeMeta | null>;
  putMeta(m: StakeMeta): Promise<void>;
  getDay(date: string): Promise<DayRecord | null>;
  putDay(d: DayRecord): Promise<void>;
}

/**
 * 枝 stake-data のファイル: meta.json（この形）と days/YYYY-MM-DD.json（DayRecord、書類がある日だけ）。
 * 店は meta.json と、頼まれた期間の日のファイルだけを読む（1つの大きな JSON にすると Workers の CPU 10ms を超えるため）。
 */
export type StakeIndex = {
  version: 1;
  /** 読み方を変えたら上げる。違えば全部読み直す */
  parser: number;
  generatedAt: string;
  source: string;
  meta: StakeMeta;
};
export type StakeFiles = { index: StakeIndex; days: Record<string, DayRecord> };

export function memoryStakeStore(
  snapshot?: { meta: StakeMeta | null; days: Record<string, DayRecord> } | null,
): StakeStore & { meta: StakeMeta | null; days: Map<string, DayRecord>; writes: number } {
  const s = {
    meta: (snapshot?.meta ?? null) as StakeMeta | null,
    days: new Map<string, DayRecord>(Object.entries(snapshot?.days ?? {})),
    writes: 0,
    async getMeta() {
      return s.meta ? structuredClone(s.meta) : null;
    },
    async putMeta(m: StakeMeta) {
      s.writes++;
      s.meta = structuredClone(m);
    },
    async getDay(date: string) {
      const d = s.days.get(date);
      return d ? structuredClone(d) : null;
    },
    async putDay(d: DayRecord) {
      s.writes++;
      s.days.set(d.date, structuredClone(d));
    },
  };
  return s;
}

/** 同期のあとの記録をファイルの形にする（meta に載っている日で、書類がある日だけ） */
export function toFiles(
  store: { meta: StakeMeta | null; days: Map<string, DayRecord> },
  extra: { parser: number; source: string; generatedAt: string },
): StakeFiles {
  const meta = store.meta ?? { version: 1, startedAt: 0, lastSyncAt: 0, lastError: null, days: {} };
  const days: Record<string, DayRecord> = {};
  for (const d of Object.keys(meta.days).sort()) {
    const rec = store.days.get(d);
    if (rec && rec.filings.length) days[d] = rec;
  }
  return { index: { version: 1, ...extra, meta }, days };
}

/** テスト用に差し替える置き場所。null なら店は枝 stake-data のファイルを読みに行く（data.ts） */
let current: StakeStore | null = null;
export function setStakeStore(s: StakeStore | null) {
  current = s;
}
export function getStakeStore(): StakeStore | null {
  return current;
}

/** 日本時間の日付 YYYY-MM-DD */
export function jstDay(ms: number) {
  return new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);
}
export function shiftDay(day: string, delta: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);
}

export function classify(d: Pick<EdinetDoc, "docTypeCode" | "docDescription">): { reportType: ReportType; special: boolean } {
  const desc = d.docDescription ?? "";
  const special = desc.includes("特例");
  if (d.docTypeCode === "360" || desc.startsWith("訂正")) return { reportType: "amendment", special };
  if (desc.includes("変更報告書")) return { reportType: "change", special };
  if (desc.includes("大量保有報告書")) return { reportType: "new", special };
  return { reportType: "other", special };
}

function toFiling(d: EdinetDoc): Filing {
  return {
    docID: d.docID,
    submitDateTime: d.submitDateTime,
    filerName: d.filerName,
    filerEdinetCode: d.edinetCode,
    issuerEdinetCode: d.issuerEdinetCode,
    ...classify(d),
    description: d.docDescription,
    parentDocID: d.parentDocID,
    parse: d.csvFlag === "1" ? "pending" : "no_csv",
    attempts: 0,
    report: null,
  };
}

/** 一覧を日の記録に重ねる。取り下げ（withdrawalStatus が 0 以外）は消す。変わったら true */
export function mergeList(rec: DayRecord, docs: EdinetDoc[]): boolean {
  let changed = false;
  const byId = new Map(rec.filings.map(f => [f.docID, f]));
  for (const d of docs) {
    const withdrawn = d.withdrawalStatus !== null && d.withdrawalStatus !== "0";
    if (withdrawn) {
      if (byId.delete(d.docID)) changed = true;
      continue;
    }
    const f = byId.get(d.docID);
    if (!f) {
      byId.set(d.docID, toFiling(d));
      changed = true;
    } else if (f.parse === "no_csv" && d.csvFlag === "1") {
      // CSV 版があとから作られた
      f.parse = "pending";
      changed = true;
    }
  }
  if (changed) rec.filings = [...byId.values()].sort((a, b) => (b.submitDateTime ?? "").localeCompare(a.submitDateTime ?? ""));
  return changed;
}

const pendingOf = (rec: DayRecord) => rec.filings.filter(f => f.parse === "pending").length;

export type SyncOptions = EdinetOptions & {
  now?: () => number;
  maxParse?: number;
  backfillDays?: number;
  /** 1回に足す過去の日数（Actions では全部） */
  backfillPerRun?: number;
  /** EDINET への呼び出しの間を空ける（ミリ秒） */
  pauseMs?: number;
};

/**
 * 1回分の同期: 今日と昨日の一覧を読み直し、まだ読んでいない過去の日を backfillPerRun 日ずつ足し、
 * 未読の書類を新しい順に最大 maxParse 件読む。
 */
export async function syncStakeWatch(store: StakeStore, opts: SyncOptions) {
  const now = (opts.now ?? Date.now)();
  const backfill = opts.backfillDays ?? BACKFILL_DAYS;
  const maxParse = opts.maxParse ?? 10;
  const perRun = opts.backfillPerRun ?? 1;
  const pause = () => (opts.pauseMs ? new Promise(r => setTimeout(r, opts.pauseMs)) : Promise.resolve());
  const meta: StakeMeta = (await store.getMeta()) ?? { version: 1, startedAt: now, lastSyncAt: 0, lastError: null, days: {} };
  const today = jstDay(now);

  const toList = [today, shiftDay(today, -1)];
  for (let i = 2, added = 0; i < backfill && added < perRun; i++) {
    const d = shiftDay(today, -i);
    if (!meta.days[d]?.listedAt) {
      toList.push(d);
      added++;
    }
  }

  const loaded = new Map<string, DayRecord>();
  const dirty = new Set<string>();
  const load = async (d: string) => {
    if (!loaded.has(d)) loaded.set(d, (await store.getDay(d)) ?? { version: 1, date: d, filings: [] });
    return loaded.get(d)!;
  };

  const errors: string[] = [];
  for (const d of toList) {
    try {
      const docs = await listLargeHoldingDocs(d, opts);
      const rec = await load(d);
      if (mergeList(rec, docs)) dirty.add(d);
      meta.days[d] = { listedAt: now, count: rec.filings.length, pending: pendingOf(rec) };
      if (d === today) meta.lastSyncAt = now;
    } catch (e) {
      errors.push(`${d}: ${String((e as Error).message ?? e)}`.slice(0, 160));
    }
    await pause();
  }

  // 未読の書類を新しい日から読む
  let parsed = 0;
  let failed = 0;
  const pendingDays = Object.keys(meta.days)
    .filter(d => meta.days[d].pending > 0)
    .sort()
    .reverse();
  outer: for (const d of pendingDays) {
    const rec = await load(d);
    for (const f of rec.filings) {
      if (f.parse !== "pending") continue;
      if (parsed + failed >= maxParse) break outer;
      try {
        const rows = await csvRowsFromZip(await downloadCsvZip(f.docID, opts));
        if (!rows) throw new Error("no csv in zip");
        f.report = parseReport(rows);
        f.parse = "ok";
        parsed++;
      } catch (e) {
        f.attempts++;
        if (f.attempts >= MAX_ATTEMPTS) f.parse = "failed";
        failed++;
        errors.push(`${f.docID}: ${String((e as Error).message ?? e)}`.slice(0, 160));
      }
      dirty.add(d);
      await pause();
    }
  }
  for (const [d, rec] of loaded) if (meta.days[d]) meta.days[d] = { ...meta.days[d], count: rec.filings.length, pending: pendingOf(rec) };

  // 古い日は meta から外す（stake.json には meta に載っている日だけ書く）
  const oldest = shiftDay(today, -(backfill + 3));
  for (const d of Object.keys(meta.days)) if (d < oldest) delete meta.days[d];

  for (const d of dirty) await store.putDay(loaded.get(d)!);
  meta.lastError = errors.length ? errors.slice(0, 3).join(" | ") : null;
  await store.putMeta(meta);
  return {
    listed: toList.length - errors.filter(e => /^\d{4}-/.test(e)).length,
    parsed,
    failed,
    pending: Object.values(meta.days).reduce((n, s) => n + s.pending, 0),
    daysCovered: Object.keys(meta.days).length,
    writes: dirty.size + 1,
    errors: errors.length,
  };
}
