/**
 * 5号商品: Japan Large Holding Watch（日本の大量保有報告書・変更報告書、いわゆる5%ルールの届出）
 * 企画: 2026-12-14、運営者の「新しい商品をどんどん追加して」（週2本以上）を受けて作成。
 * Bazaar に日本株データの店は客が多いが、証券コードで5%ルールの届出を返す店はなかった。
 * 公開後に説明・タグ・入出力・価格を変えたら manifest.version を上げ、OpenSea の記録も更新すること。
 *
 * データ: 金融庁 EDINET API v2（PDL1.0。出典と加工の表示を返事に入れる）。
 * GitHub Actions（.github/workflows/stake-data.yml、1時間ごと、Secrets の EDINET_API_KEY）が書類一覧と CSV を読み、
 * 枝 stake-data の stake.json に書く。この商品はその JSON を読むだけ（Workers の CPU 制限のため。7号と同じ作り）。
 * 記録が読めない・止まっている・まだ溜まっていないときは 503（課金なし）。
 */
import type { Product, ProductResult } from "@/lib/shop/types";
import { loadStakeStore } from "./data";
import type { DayRecord, StakeStore } from "./store";
import { buildSample, buildWatch, coverage, parseQuery, syncHealth, windowDays, windowEnd } from "./watch";

const NOT_CHARGED = "You were not charged.";
const price = () => process.env.STAKE_WATCH_PRICE || "$0.01";

export const japanLargeHoldingWatch: Product = {
  slug: "japan-large-holding-watch",
  serviceName: "Japan Large Holding Watch",
  description:
    "Who just crossed 5% in a Japanese listed company? Recent large shareholding reports and change reports (Japan's 5% rule) from EDINET, the FSA filing system: issuer name and securities code, filer, report type, total holding ratio now and in the last report with the change, each holder's ratio, purpose and important proposals (activist signals), plus a link to the filing. Filter by code, filer, days (up to 30) or type. Free sample at /sample. Facts only, not advice.",
  tags: ["japan", "edinet", "large-shareholding", "5-percent-rule", "activist"],
  price,

  bazaar: {
    inputExample: { code: "7203", days: 30 },
    inputSchema: {
      properties: {
        code: { type: "string", description: "Japanese securities code of the target company, such as 7203 or 130A. Optional." },
        filer: { type: "string", description: "Part of the filer or holder name, in English or Japanese. Optional." },
        days: { type: "integer", minimum: 1, maximum: 30, description: "How many days back to look, in Japan time (default 7, max 30)." },
        type: { type: "string", enum: ["all", "new", "change", "amendment"], description: "Report type filter (default all)." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "How many filings to return, newest first (default 20, max 50)." },
      },
    },
    outputExample: {
      checkedAt: "2026-12-14T03:00:00.000Z",
      filter: { code: null, filer: null, days: 7, type: "all", limit: 20 },
      window: { from: "2026-12-08", to: "2026-12-14", timezone: "Asia/Tokyo" },
      summary: { filings: 412, new: 61, change: 329, amendment: 22, increases: 188, decreases: 171, notYetParsedInWindow: 0 },
      filings: [
        {
          docID: "S100XXXX",
          submittedAt: "2026-12-12T15:02:00+09:00",
          reportType: "change",
          specialReport: false,
          amendsDocID: null,
          issuer: { name: "Example Holdings Inc.", code: "1234", edinetCode: "E00000" },
          filer: { name: "Example Capital Management", edinetCode: "E11111" },
          totalRatioPct: 7.12,
          previousTotalRatioPct: 5.98,
          changePct: 1.14,
          obligationDate: "2026-12-05",
          holders: [
            {
              name: "Example Capital Management",
              ratioPct: 7.12,
              previousRatioPct: 5.98,
              purpose: "Pure investment; may make important proposals to enhance corporate value.",
              importantProposals: "None",
            },
          ],
          details: "parsed",
          url: "https://disclosure2.edinet-fsa.go.jp/WZEK0040.aspx?S100XXXX,,",
        },
      ],
      coverage: { lastSyncAt: "2026-12-14T02:50:00.000Z", watchingSince: "2026-12-14T00:00:00.000Z" },
      attribution: "Source: EDINET, Financial Services Agency of Japan, used under PDL1.0. Processed and summarized.",
      disclaimer: "Facts summarized from public filings. Not investment advice.",
    },
  },

  manifest: {
    version: "0.1.0",
    inputs: {
      type: "object",
      properties: {
        code: { type: "string", description: "Japanese securities code of the target company (optional)." },
        filer: { type: "string", description: "Part of the filer or holder name (optional)." },
        days: { type: "integer", minimum: 1, maximum: 30, description: "Days back in Japan time (default 7)." },
        type: { type: "string", enum: ["all", "new", "change", "amendment"], description: "Report type (default all)." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Filings to return (default 20)." },
      },
    },
    outputs: {
      type: "object",
      properties: {
        checkedAt: { type: "string" },
        filter: { type: "object" },
        window: { type: "object", description: "Date range covered, Japan time." },
        summary: { type: "object", description: "Counts by report type and of increases and decreases." },
        filings: { type: "array", description: "Filings newest first: issuer, filer, ratios now and before, change, holders, purpose, link." },
        coverage: { type: "object" },
        attribution: { type: "string" },
        disclaimer: { type: "string" },
      },
    },
  },

  async run(input) {
    return runStakeWatch(input, { untilLastListed: true });
  },
};

async function readWindow(store: StakeStore, days: string[]): Promise<DayRecord[]> {
  const recs = await Promise.all(days.map(d => store.getDay(d)));
  return recs.filter((r): r is DayRecord => r !== null);
}

/**
 * 有料の本体（テストで時刻を差し替えられる）。
 * untilLastListed（5号の窓口と13号のまとめ）: 日付が変わった直後で今日の一覧がまだ無ければ、昨日までの期間で答える。
 * 期間は window に、今日の分がまだ無いことは coverage.note に書く。
 */
export async function runStakeWatch(input: Record<string, string | null>, deps: { now?: () => number; untilLastListed?: boolean } = {}): Promise<ProductResult> {
  const parsed = parseQuery(input);
  if (!parsed.ok) return { status: 400, body: { error: `${parsed.error} ${NOT_CHARGED}` } };
  const q = parsed.q;

  const now = (deps.now ?? Date.now)();
  let store: StakeStore;
  try {
    store = await loadStakeStore(now);
  } catch {
    return { status: 503, body: { error: `The filing data could not be read. ${NOT_CHARGED}` } };
  }
  try {
    const meta = await store.getMeta();
    const health = syncHealth(meta, now);
    if (!health.ok) return { status: 503, body: { error: `${health.reason} ${NOT_CHARGED}` } };
    const end = deps.untilLastListed ? windowEnd(meta!, now) : now;
    const cov = coverage(meta!, end, q.days);
    if (!cov.complete) {
      const hint = cov.readyDays > 0 ? ` Try days=${cov.readyDays} or less.` : "";
      return { status: 503, body: { error: `History is still being built; only the last ${cov.readyDays} day(s) are ready.${hint} ${NOT_CHARGED}` } };
    }
    const days = await readWindow(store, windowDays(end, q.days));
    return { status: 200, body: buildWatch(meta!, days, q, now, end) };
  } catch {
    return { status: 503, body: { error: `The filing watch could not be read. ${NOT_CHARGED}` } };
  }
}

/** 無料の見本: 直近に読めた3件と、7日分の件数 */
export async function runStakeWatchSample(paidUrl: string, deps: { now?: () => number } = {}): Promise<ProductResult> {
  const now = (deps.now ?? Date.now)();
  try {
    const store = await loadStakeStore(now);
    const meta = await store.getMeta();
    const days = await readWindow(store, windowDays(meta ? windowEnd(meta, now) : now, 7));
    return { status: 200, body: buildSample(meta, days, now, paidUrl, price()) };
  } catch {
    return { status: 503, body: { error: "The filing watch could not be read." } };
  }
}
