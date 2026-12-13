/**
 * EDINET API v2 を読むだけの部品（書類一覧と、書類の CSV 版 ZIP）。
 * 仕様: EDINET API 仕様書 Version 2（金融庁）。利用には無料の Subscription-Key が要る（Secret: EDINET_API_KEY）。
 * データの利用条件: 公共データ利用規約（PDL1.0）。出典の表示と、加工したことの表示が要る。
 */

export const EDINET_API = "https://api.edinet-fsa.go.jp/api/v2";
export const EDINET_VIEW = "https://disclosure2.edinet-fsa.go.jp";

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export type EdinetOptions = { apiKey?: string; fetchImpl?: FetchLike; apiBase?: string; timeoutMs?: number };

/** 書類一覧の1件（使う項目だけ） */
export type EdinetDoc = {
  docID: string;
  submitDateTime: string | null;
  filerName: string | null;
  edinetCode: string | null;
  docTypeCode: string | null;
  docDescription: string | null;
  issuerEdinetCode: string | null;
  parentDocID: string | null;
  withdrawalStatus: string | null;
  csvFlag: string | null;
};

/** 大量保有報告書の系統（350 = 大量保有報告書・変更報告書、360 = その訂正） */
export const LARGE_HOLDING_TYPES = new Set(["350", "360"]);

async function get(path: string, opts: EdinetOptions) {
  if (!opts.apiKey) throw new Error("EDINET_API_KEY is not set");
  const f = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const sep = path.includes("?") ? "&" : "?";
  const url = `${opts.apiBase ?? EDINET_API}${path}${sep}Subscription-Key=${encodeURIComponent(opts.apiKey)}`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 15_000);
  try {
    const res = await f(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`EDINET HTTP ${res.status}`);
    return res;
  } finally {
    clearTimeout(t);
  }
}

const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** その日（JST の YYYY-MM-DD）に出た書類のうち、大量保有報告書の系統だけ */
export async function listLargeHoldingDocs(date: string, opts: EdinetOptions): Promise<EdinetDoc[]> {
  const res = await get(`/documents.json?date=${date}&type=2`, opts);
  const body = (await res.json()) as { metadata?: { status?: string; message?: string }; results?: unknown[]; statusCode?: number; message?: string };
  const status = String(body?.metadata?.status ?? body?.statusCode ?? "");
  if (status !== "200") throw new Error(`EDINET list error ${status}: ${String(body?.metadata?.message ?? body?.message ?? "")}`.slice(0, 200));
  const out: EdinetDoc[] = [];
  for (const raw of body.results ?? []) {
    const r = raw as Record<string, unknown>;
    const d: EdinetDoc = {
      docID: str(r.docID) ?? "",
      submitDateTime: str(r.submitDateTime),
      filerName: str(r.filerName),
      edinetCode: str(r.edinetCode),
      docTypeCode: str(r.docTypeCode),
      docDescription: str(r.docDescription),
      issuerEdinetCode: str(r.issuerEdinetCode),
      parentDocID: str(r.parentDocID),
      withdrawalStatus: str(r.withdrawalStatus),
      csvFlag: str(r.csvFlag),
    };
    if (d.docID && d.docTypeCode && LARGE_HOLDING_TYPES.has(d.docTypeCode)) out.push(d);
  }
  return out;
}

/** 書類の CSV 版 ZIP（type=5）。ZIP でない返事（エラーの JSON）は失敗にする */
export async function downloadCsvZip(docID: string, opts: EdinetOptions): Promise<Uint8Array> {
  if (!/^S[0-9A-Z]{7}$/.test(docID)) throw new Error("bad docID");
  const res = await get(`/documents/${docID}?type=5`, opts);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error("EDINET did not return a zip");
  return buf;
}

/** 人が開く書類のページ */
export function viewerUrl(docID: string) {
  return `${EDINET_VIEW}/WZEK0040.aspx?${docID},,`;
}

export const ATTRIBUTION =
  "Source: EDINET, Financial Services Agency of Japan (https://disclosure2.edinet-fsa.go.jp/), used under the Public Data License 1.0 (PDL1.0). Processed and summarized by AI Agent Shop; not the original filing.";
