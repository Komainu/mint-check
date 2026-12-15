/**
 * 10号商品: Japan Corporate Event Watch（日本の上場会社などの臨時報告書＝重要な出来事）
 * 企画: 2026-12-16 Tarou「10号を新しく作る」。日本株の店の流れ（5号 大量保有・7号 IPO・8号 TOB・9号 自社株買い）の続き。
 * データ: EDINET（金融庁、PDL1.0）。GitHub Actions（.github/workflows/event-data.yml）が1時間ごとに臨時報告書を読み、
 *   枝 event-data の events.json に書く。この商品はその JSON を読むだけ（Workers の CPU 制限のため）。
 * 出来事の事実と原文の要約だけを返す。良い悪いの判断はしない（投資助言にしない）。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import { EVENT_TYPES, type EventFiling } from "./parse";

export const EVENT_DATA_URL = "https://raw.githubusercontent.com/Komainu/mint-check/event-data/events.json";
const STALE_MS = 12 * 3600_000;
const NOT_CHARGED = "You were not charged.";
const price = () => process.env.EVENT_WATCH_PRICE || "$0.01";

type EventData = { version: 1; generatedAt: string; source: string; filings: Record<string, EventFiling> };
type Loader = () => Promise<EventData>;

let cache: { at: number; data: EventData } | null = null;
const defaultLoader: Loader = async () => {
  if (cache && Date.now() - cache.at < 5 * 60_000) return cache.data;
  const res = await fetch(EVENT_DATA_URL, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as EventData;
  cache = { at: Date.now(), data };
  return data;
};
let loader: Loader = defaultLoader;
export function setEventLoader(l: Loader | null) {
  loader = l ?? defaultLoader;
  cache = null;
}

export const EVENT_TYPE_NAMES = [...new Set(Object.values(EVENT_TYPES).map(t => t.type))];

/** 1行の形: 1通の報告書の中の1つの出来事 */
function rows(f: EventFiling) {
  return f.events.map(e => ({ docId: f.docId, filedAt: f.filedAt, company: f.company, amended: f.amended, ...e }));
}

async function load(now: number): Promise<{ data: EventData } | { error: ProductResult }> {
  let data: EventData;
  try {
    data = await loader();
  } catch {
    return { error: { status: 502, body: { error: `Event data could not be read. ${NOT_CHARGED}` } } };
  }
  if (!data.generatedAt || now - Date.parse(data.generatedAt) > STALE_MS) {
    return { error: { status: 503, body: { error: `Event data is out of date (last update ${data.generatedAt || "unknown"}). ${NOT_CHARGED}` } } };
  }
  return { data };
}

export async function runEventWatch(input: Record<string, string | null>, now = Date.now()): Promise<ProductResult> {
  const code = (input.code ?? "").trim().toUpperCase();
  const q = (input.q ?? "").trim();
  const type = (input.type ?? "").trim();
  const daysIn = (input.days ?? "").trim();
  if (code && !/^([0-9][0-9A-Z]{3}0?|E\d{5})$/.test(code)) {
    return { status: 400, body: { error: `code must be a 4-character securities code (e.g. 4911) or an EDINET code (E12345). ${NOT_CHARGED}` } };
  }
  if (daysIn && !/^\d{1,2}$/.test(daysIn)) return { status: 400, body: { error: `days must be 1-31. ${NOT_CHARGED}` } };
  const days = daysIn ? Math.min(31, Math.max(1, +daysIn)) : code || q ? 31 : 3;
  const loaded = await load(now);
  if ("error" in loaded) return loaded.error;
  const { data } = loaded;
  const since = new Date(now + 9 * 3600_000 - days * 86_400_000).toISOString().slice(0, 10);
  const norm = (t: string) => t.normalize("NFKC").toLowerCase().replace(/株式会社|\s/g, "");
  const c = code.startsWith("E") ? code.slice(0, 6) : code.slice(0, 4);
  const list = Object.values(data.filings)
    .filter(f => f.filedAt.slice(0, 10) >= since)
    .filter(f => !code || f.company.edinetCode === c || f.company.secCode === c)
    .filter(f => !q || norm(f.company.name).includes(norm(q)) || norm(f.company.nameEn ?? "").includes(norm(q)))
    .flatMap(rows)
    .filter(e => !type || e.type === type)
    .sort((a, b) => b.filedAt.localeCompare(a.filedAt));
  if (code && !list.length) return { status: 404, body: { error: `No extraordinary report for ${input.code} in the last ${days} days. ${NOT_CHARGED}` } };
  const counts: Record<string, number> = {};
  for (const e of list) counts[e.type] = (counts[e.type] ?? 0) + 1;
  return {
    status: 200,
    body: {
      count: list.length,
      days,
      counts,
      events: list.slice(0, 200),
      truncated: list.length > 200,
      updatedAt: data.generatedAt,
      source: data.source,
      disclaimer: "Facts and Japanese excerpts from extraordinary reports (rinji hokokusho). Not investment advice; nothing here rates the events.",
    },
  };
}

/** 無料の見本: 直近3日の種類ごとの件数と、新しい3件（要約は短く） */
export async function runEventSample(paidUrl: string, now = Date.now()): Promise<ProductResult> {
  const r = await runEventWatch({}, now);
  if (r.status !== 200) return { status: 503, body: { error: String((r.body as { error?: string }).error ?? "unavailable").replace(` ${NOT_CHARGED}`, "") } };
  const b = r.body as { counts: Record<string, number>; events: { company: unknown; type: string; label: string; date: string | null; filedAt: string }[]; updatedAt: string; source: string };
  return {
    status: 200,
    body: {
      sample: true,
      last3DaysCounts: b.counts,
      latest: b.events.slice(0, 3).map(e => ({ company: e.company, type: e.type, label: e.label, date: e.date, filedAt: e.filedAt })),
      fullData: { url: paidUrl, price: price(), what: "Every event of the last 31 days with summary, P&L impact text and shareholder-meeting vote results. Filter by code, q, type or days." },
      updatedAt: b.updatedAt,
      source: b.source,
    },
  };
}

export const japanCorporateEventWatch: Product = {
  slug: "japan-corporate-event-watch",
  serviceName: "Japan Corporate Event Watch",
  description:
    "Material events of Japanese listed companies from extraordinary reports on EDINET: impairments and one-off gains or losses with the P&L impact text, CEO changes, major-shareholder and parent changes, subsidiary deals, auditor changes, squeeze-outs, and AGM vote results with approval % and shareholder proposals. Default: last 3 days; ?code=, ?q=name, ?type=, ?days= (max 31). Facts and Japanese excerpts only, not investment advice. Source: EDINET (FSA), PDL1.0.",
  tags: ["japan", "corporate-events", "equities", "edinet", "shareholder-meeting"],
  price,

  bazaar: {
    inputExample: { code: "4911" },
    inputSchema: {
      properties: {
        code: {
          type: "string",
          description: "Optional. 4-character securities code (e.g. 4911) or EDINET code (E12345). Default window becomes 31 days.",
          pattern: "^([0-9][0-9A-Za-z]{3}0?|[Ee][0-9]{5})$",
        },
        q: { type: "string", description: "Optional. Company name search (Japanese or English)." },
        type: { type: "string", enum: EVENT_TYPE_NAMES, description: "Optional. Event type filter." },
        days: { type: "string", description: "Optional. Look-back window in days, 1-31 (default 3, or 31 with code/q)." },
      },
    },
    outputExample: {
      count: 1,
      events: [
        {
          docId: "S100ZO46",
          filedAt: "2026-12-15 15:30",
          company: { name: "Example Co., Ltd.", nameEn: "EXAMPLE CO.,LTD.", edinetCode: "E00000", secCode: "0000" },
          type: "shareholder_meeting_result",
          label: "株主総会の決議",
          date: "2026-12-15",
          proposals: [
            { no: 1, title: "定款一部変更の件", byShareholder: false, result: "approved", firstPct: 99.34, minPct: 99.34 },
            { no: 2, title: "取締役解任の件", byShareholder: true, result: "rejected", firstPct: 40.39, minPct: 40.39 },
          ],
          shareholderProposal: true,
        },
      ],
      updatedAt: "2026-12-16T00:00:00.000Z",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        code: { type: "string", description: "Optional securities code or EDINET code." },
        q: { type: "string", description: "Optional company name search." },
        type: { type: "string", description: "Optional event type, e.g. significant_event, shareholder_meeting_result, representative_director_change." },
        days: { type: "string", description: "Optional look-back window in days (1-31)." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        events: { type: "array", items: { type: "object" }, description: "Events with company, type, date, Japanese summary, P&L impact text and vote results." },
        counts: { type: "object", description: "Number of events per type in the window." },
        updatedAt: { type: "string" },
        source: { type: "string" },
      },
    },
  },

  async run(input) {
    return runEventWatch(input);
  },
};
