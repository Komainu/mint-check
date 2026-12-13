/**
 * 大量保有報告書の記録の置き場所と、定期実行（同期）の本体。
 * 本番（Cloudflare Workers）は Hyperliquid Funding Radar と同じ KV（バインディング名 HL_RADAR）に、
 * 別の名前（stake-…）で置く。KV の無料枠（書き込み 1日 1000 回）を守るため、
 * 同期は10分に1回、書き込みは変わった日の分と meta の1件だけ。
 *
 * 鍵: stake-meta-v1（日ごとの状態）、stake-day-v1:YYYY-MM-DD（その日の書類。40日で自動で消える）
 */
import { downloadCsvZip, listLargeHoldingDocs, type EdinetDoc, type EdinetOptions } from "./edinet";
import { parseReport, type ParsedReport } from "./parse";
import { csvRowsFromZip } from "./zip";

export const BACKFILL_DAYS = 31;
const DAY_TTL_SECONDS = 40 * 86_400;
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

export type KvLike = {
  get(key: string, type: "json"): Promise<unknown>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
};

const META_KEY = "stake-meta-v1";
const dayKey = (d: string) => `stake-day-v1:${d}`;

export function kvStakeStore(kv: KvLike): StakeStore {
  return {
    async getMeta() {
      const v = (await kv.get(META_KEY, "json")) as StakeMeta | null;
      return v && v.version === 1 ? v : null;
    },
    async putMeta(m) {
      await kv.put(META_KEY, JSON.stringify(m));
    },
    async getDay(date) {
      const v = (await kv.get(dayKey(date), "json")) as DayRecord | null;
      return v && v.version === 1 ? v : null;
    },
    async putDay(d) {
      await kv.put(dayKey(d.date), JSON.stringify(d), { expirationTtl: DAY_TTL_SECONDS });
    },
  };
}

export function memoryStakeStore(): StakeStore & { meta: StakeMeta | null; days: Map<string, DayRecord>; writes: number } {
  const s = {
    meta: null as StakeMeta | null,
    days: new Map<string, DayRecord>(),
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

export type SyncOptions = EdinetOptions & { now?: () => number; maxParse?: number; backfillDays?: number };

/**
 * 1回分の同期: 今日と昨日の一覧を読み直し、まだ読んでいない過去の日を1日ずつ足し、
 * 未読の書類を新しい順に最大 maxParse 件読む。
 */
export async function syncStakeWatch(store: StakeStore, opts: SyncOptions) {
  const now = (opts.now ?? Date.now)();
  const backfill = opts.backfillDays ?? BACKFILL_DAYS;
  const maxParse = opts.maxParse ?? 10;
  const meta: StakeMeta = (await store.getMeta()) ?? { version: 1, startedAt: now, lastSyncAt: 0, lastError: null, days: {} };
  const today = jstDay(now);

  const toList = [today, shiftDay(today, -1)];
  for (let i = 2; i < backfill; i++) {
    const d = shiftDay(today, -i);
    if (!meta.days[d]?.listedAt) {
      toList.push(d);
      break;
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
    }
  }
  for (const [d, rec] of loaded) if (meta.days[d]) meta.days[d] = { ...meta.days[d], count: rec.filings.length, pending: pendingOf(rec) };

  // 古い日は meta から外す（日の記録は KV の期限で消える）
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

/** 同期を動かす時刻か（5分ごとの定期実行のうち10分に1回） */
export function isStakeSyncTick(scheduledTime: number) {
  return Math.floor(scheduledTime / 300_000) % 2 === 0;
}
