/**
 * 日本の商品（5・7・8・9・10号）のデータ更新を、Cloudflare の5分ごとの定時から1時間に1回起動する（2026-12-17〜）。
 *
 * データは GitHub Actions（*-data.yml）が EDINET などから取ってデータ用の枝に書き、店はそれを読むだけ。
 * GitHub の定時実行（schedule）は混雑時に間引かれ、間隔が3〜11時間に開くことがあったため、
 * 店の側から workflow_dispatch で毎時起こす。GitHub の定時実行も残すので、どちらかが動けば更新される
 * （各 workflow は concurrency で同時に走らない）。
 *
 * 鍵（GH_DISPATCH_TOKEN）は Cloudflare の Secret に入れる。Komainu/mint-check の Actions だけ read/write の
 * fine-grained token。鍵の値はログにも返り値にも出さない。鍵がなければ何もしない。
 */

export const DATA_REPO = "Komainu/mint-check";

/** 毎時起こすデータ更新（.github/workflows/ のファイル名） */
export const DATA_WORKFLOWS = [
  "stake-data.yml", // 5号 Japan Large Holding Watch
  "ipo-data.yml", // 7号 Japan IPO Facts
  "tob-data.yml", // 8号 Japan Tender Offer Watch
  "buyback-data.yml", // 9号 Japan Share Buyback Watch
  "event-data.yml", // 10号 Japan Corporate Event Watch
  "fin-data.yml", // 11号 Japan Company Financials
  "offer-data.yml", // 12号 Japan Equity Offering Watch
  "holder-data.yml", // 14号 Japan Shareholder Map
  "filing-data.yml", // 15号 Japan Filing Feed
  "screen-data.yml", // 16号 Japan Stock Screener（fin-data を読んでまとめる。1つ前の回のデータを使う）
  "us-ipo-data.yml", // 17号 US IPO Pipeline
  "dossier-data.yml", // 13号 Japan Company Dossier（上の各データを読んでまとめる。1つ前の回のデータを使う）
] as const;

/** 5分ごとの定時のうち、毎時0〜4分の1回だけ起こす（scheduledTime がなければ起こさない） */
export function shouldDispatch(scheduledTime: number | undefined): boolean {
  if (typeof scheduledTime !== "number" || !Number.isFinite(scheduledTime)) return false;
  return new Date(scheduledTime).getUTCMinutes() < 5;
}

export type DispatchResult = { workflow: string; ok: boolean; status: number | null; error?: string };

/** 各データ更新の workflow_dispatch を呼ぶ。1つ失敗しても残りは呼ぶ */
export async function dispatchDataWorkflows(
  token: string,
  fetchImpl: typeof fetch = fetch,
  workflows: readonly string[] = DATA_WORKFLOWS,
  repo: string = DATA_REPO,
  ref = "main",
): Promise<DispatchResult[]> {
  return Promise.all(
    workflows.map(async (workflow): Promise<DispatchResult> => {
      try {
        const res = await fetchImpl(`https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "mint-check-worker",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ref }),
        });
        // 成功は 204。本文は GitHub の説明文だけなので、失敗時も状態番号だけ残す
        return { workflow, ok: res.status === 204, status: res.status };
      } catch (e) {
        return { workflow, ok: false, status: null, error: String(e).replaceAll(token, "***").slice(0, 200) };
      }
    }),
  );
}
