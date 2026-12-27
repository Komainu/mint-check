/**
 * 記録から、有料窓口と無料見本の返事を組み立てる（外部には繋がない）。
 */
import { ATTRIBUTION, viewerUrl } from "./edinet";
import { normalizeCode } from "./parse";
import { jstDay, shiftDay, type DayRecord, type Filing, type ReportType, type StakeMeta } from "./store";

/** 当日の一覧がこれより古ければ、記録が止まっているとみなす */
export const STALE_MS = 6 * 3_600_000;

export const DISCLAIMER =
  "Facts summarized from public filings under Japan's large shareholding (5%) rule. Not investment advice. Check the original filing before acting.";

export type Query = { code: string | null; filer: string | null; days: number; type: ReportType | "all"; limit: number };

export function parseQuery(input: Record<string, string | null>): { ok: true; q: Query } | { ok: false; error: string } {
  const code = input.code?.trim() ? normalizeCode(input.code.trim()) : null;
  if (input.code?.trim() && !code) return { ok: false, error: "code must be a Japanese securities code such as 7203 or 130A." };
  const filer = input.filer?.trim() ? input.filer.trim().normalize("NFKC").toLowerCase() : null;
  if (filer && filer.length > 80) return { ok: false, error: "filer must be 80 characters or fewer." };
  const days = input.days?.trim() ? Number(input.days) : 7;
  if (!Number.isInteger(days) || days < 1 || days > 30) return { ok: false, error: "days must be a whole number from 1 to 30." };
  const type = (input.type?.trim().toLowerCase() || "all") as Query["type"];
  if (!["all", "new", "change", "amendment"].includes(type)) return { ok: false, error: "type must be all, new, change or amendment." };
  const limit = input.limit?.trim() ? Number(input.limit) : 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) return { ok: false, error: "limit must be a whole number from 1 to 50." };
  return { ok: true, q: { code, filer, days, type, limit } };
}

export function syncHealth(meta: StakeMeta | null, now: number): { ok: true } | { ok: false; reason: string } {
  if (!meta || !meta.lastSyncAt) return { ok: false, reason: "The filing watch has not finished its first sync yet." };
  if (now - meta.lastSyncAt > STALE_MS) return { ok: false, reason: "The filing watch is behind (EDINET could not be read recently)." };
  return { ok: true };
}

/** 窓の日付（今日から days 日分、新しい順） */
export function windowDays(now: number, days: number) {
  const today = jstDay(now);
  return Array.from({ length: days }, (_, i) => shiftDay(today, -i));
}

/** 窓の全日が一覧済みか。まだなら何日分まで答えられるか */
export function coverage(meta: StakeMeta, now: number, days: number) {
  const win = windowDays(now, days);
  const missing = win.filter(d => !meta.days[d]?.listedAt);
  let ready = 0;
  for (const d of windowDays(now, 31)) {
    if (!meta.days[d]?.listedAt) break;
    ready++;
  }
  return { complete: missing.length === 0, readyDays: ready };
}

/**
 * 窓の終わりにする時刻。ふだんは今。日付が変わった直後は、その日の一覧が EDINET にまだ無い（一覧の返事が 404）ため、
 * 今日だけが未読なら昨日を窓の終わりにする（中身は日付が変わる前の返事と同じ期間）。
 * 本当の故障はこれまでどおり断る: 今日より前に抜けがあれば coverage が、
 * 最後にその日の一覧を読めてから6時間を超えたら syncHealth が止める（昼間に EDINET が読めないときと同じ猶予）。
 */
export function windowEnd(meta: StakeMeta, now: number) {
  const today = jstDay(now);
  return !meta.days[today]?.listedAt && meta.days[shiftDay(today, -1)]?.listedAt ? now - 86_400_000 : now;
}

const toIso = (s: string | null) => {
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/);
  return m ? `${m[1]}T${m[2]}:${m[3]}:00+09:00` : null;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

export function present(f: Filing) {
  const r = f.report;
  const total = r?.totalRatioPct ?? null;
  const prev = r?.previousTotalRatioPct ?? null;
  return {
    docID: f.docID,
    submittedAt: toIso(f.submitDateTime),
    reportType: f.reportType,
    specialReport: f.special,
    amendsDocID: f.reportType === "amendment" ? f.parentDocID : null,
    issuer: { name: r?.issuerName ?? null, code: r?.issuerCode ?? null, edinetCode: f.issuerEdinetCode },
    filer: { name: f.filerName, edinetCode: f.filerEdinetCode },
    totalRatioPct: total,
    previousTotalRatioPct: prev,
    changePct: total !== null && prev !== null ? round2(total - prev) : null,
    obligationDate: r?.obligationDate ?? null,
    holders: (r?.holders ?? []).map(h => ({
      name: h.name,
      ratioPct: h.ratioPct,
      previousRatioPct: h.previousRatioPct,
      purpose: h.purpose,
      importantProposals: h.importantProposals,
    })),
    details: f.parse === "ok" ? "parsed" : f.parse === "pending" ? "pending" : "unavailable",
    url: viewerUrl(f.docID),
  };
}

function matches(f: Filing, q: Query) {
  if (q.type !== "all" && f.reportType !== q.type) return false;
  if (q.code && f.report?.issuerCode !== q.code) return false;
  if (q.filer) {
    const names = [f.filerName, ...(f.report?.holders ?? []).map(h => h.name)]
      .filter((n): n is string => !!n)
      .map(n => n.normalize("NFKC").toLowerCase());
    if (!names.some(n => n.includes(q.filer!))) return false;
  }
  return true;
}

export function buildWatch(meta: StakeMeta, days: DayRecord[], q: Query, now: number, end = now) {
  const all = days.flatMap(d => d.filings);
  const hits = all.filter(f => matches(f, q)).sort((a, b) => (b.submitDateTime ?? "").localeCompare(a.submitDateTime ?? ""));
  const win = windowDays(end, q.days);
  // 増減だけ数える（全件を present しない。Workers の CPU を節約）
  const changes = hits
    .map(f => (f.report && f.report.totalRatioPct !== null && f.report.previousTotalRatioPct !== null ? f.report.totalRatioPct - f.report.previousTotalRatioPct : null))
    .filter((c): c is number => c !== null && Math.abs(c) >= 0.005);
  return {
    checkedAt: new Date(now).toISOString(),
    filter: { code: q.code, filer: q.filer, days: q.days, type: q.type, limit: q.limit },
    window: { from: win[win.length - 1], to: win[0], timezone: "Asia/Tokyo" },
    summary: {
      filings: hits.length,
      new: hits.filter(f => f.reportType === "new").length,
      change: hits.filter(f => f.reportType === "change").length,
      amendment: hits.filter(f => f.reportType === "amendment").length,
      increases: changes.filter(c => c > 0).length,
      decreases: changes.filter(c => c < 0).length,
      // 証券コードや名前で絞ると、まだ中身を読んでいない書類は当たらない
      notYetParsedInWindow: all.filter(f => f.parse === "pending").length,
    },
    filings: hits.slice(0, q.limit).map(present),
    coverage: {
      lastSyncAt: new Date(meta.lastSyncAt).toISOString(),
      watchingSince: new Date(meta.startedAt).toISOString(),
      ...(end === now ? {} : { note: `Today's EDINET list (${jstDay(now)}, Japan time) is not available yet, so the window ends on ${win[0]}.` }),
    },
    attribution: ATTRIBUTION,
    disclaimer: DISCLAIMER,
  };
}

export function buildSample(meta: StakeMeta | null, days: DayRecord[], now: number, paidUrl: string, price: string) {
  const parsed = days
    .flatMap(d => d.filings)
    .filter(f => f.parse === "ok")
    .sort((a, b) => (b.submitDateTime ?? "").localeCompare(a.submitDateTime ?? ""));
  const health = syncHealth(meta, now);
  return {
    checkedAt: new Date(now).toISOString(),
    latest: parsed.slice(0, 3).map(present),
    filingsLast7Days: health.ok && meta && coverage(meta, windowEnd(meta, now), 7).complete ? days.reduce((n, d) => n + d.filings.length, 0) : null,
    watch: meta
      ? { lastSyncAt: meta.lastSyncAt ? new Date(meta.lastSyncAt).toISOString() : null, upToDate: health.ok }
      : { lastSyncAt: null, upToDate: false },
    paid: { url: paidUrl, price, inputs: "code, filer, days (1-30), type (all|new|change|amendment), limit (1-50)" },
    attribution: ATTRIBUTION,
    disclaimer: DISCLAIMER,
  };
}
