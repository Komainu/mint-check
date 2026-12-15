/**
 * 大量保有報告書・変更報告書の CSV（XBRL を CSV にしたもの）から、要る項目だけを取り出す。
 * 列: 要素ID, 項目名, コンテキストID, 相対年度, 連結・個別, 期間・時点, ユニットID, 単位, 値
 * 要素ID（jplvh_cor:…）と項目名（日本語の見出し）の両方で探す。どちらかが変わっても拾えるようにするため。
 * 提出者ごとの値はコンテキストID に "LargeVolumeHolderN" を含む行にある。
 */

export type Holder = {
  name: string | null;
  ratioPct: number | null;
  previousRatioPct: number | null;
  purpose: string | null;
  importantProposals: string | null;
};

export type ParsedReport = {
  issuerName: string | null;
  issuerCode: string | null;
  obligationDate: string | null;
  totalRatioPct: number | null;
  previousTotalRatioPct: number | null;
  holders: Holder[];
};

type Row = { id: string; label: string; ctx: string; value: string };

function toRows(table: string[][]): Row[] {
  if (!table.length) return [];
  const head = table[0].map(h => h.trim());
  const col = (names: string[], fallback: number) => {
    const i = head.findIndex(h => names.includes(h));
    return i >= 0 ? i : fallback;
  };
  const iId = col(["要素ID"], 0);
  const iLabel = col(["項目名"], 1);
  const iCtx = col(["コンテキストID"], 2);
  const iVal = col(["値"], head.length - 1);
  const start = head.includes("要素ID") ? 1 : 0;
  return table.slice(start).map(r => ({
    id: (r[iId] ?? "").trim(),
    label: (r[iLabel] ?? "").trim(),
    ctx: (r[iCtx] ?? "").trim(),
    value: (r[iVal] ?? "").trim(),
  }));
}

const clean = (v: string) => {
  const s = v.replace(/\s+/g, " ").trim();
  return s === "" || s === "－" || s === "-" || s === "―" ? null : s;
};

/** XBRL の割合は小数（0.0523 = 5.23%）。1 を超える値は既に % とみなす */
export function toPct(v: string | null | undefined): number | null {
  if (v == null) return null;
  const s = v.replace(/[,%％\s]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  const pct = Math.abs(n) <= 1 ? n * 100 : n;
  return Math.round(pct * 100) / 100;
}

// 何を探すか: 要素ID の末尾、または項目名
const IS = {
  issuerName: (r: Row) => /:NameOfIssuer$/.test(r.id) || r.label === "発行者の名称",
  issuerCode: (r: Row) => /:SecurityCodeOfIssuer$/.test(r.id) || r.label === "証券コード",
  obligationDate: (r: Row) => /DateWhenFilingRequirementArose/.test(r.id) || r.label.startsWith("報告義務発生日"),
  holderName: (r: Row) => /:Name$/.test(r.id) || r.label === "氏名又は名称",
  previousRatio: (r: Row) =>
    /HoldingRatioOfShareCertificatesEtcPerLastReport/.test(r.id) || r.label.startsWith("直前の報告書に記載された株券等保有割合"),
  ratio: (r: Row) =>
    (/:HoldingRatioOfShareCertificatesEtc$/.test(r.id) || /^株券等保有割合/.test(r.label)) && !IS.previousRatio(r),
  purpose: (r: Row) => /:PurposeOfHolding$/.test(r.id) || r.label === "保有目的",
  proposals: (r: Row) => /ImportantProposal/.test(r.id) || r.label.startsWith("重要提案行為等"),
};

const holderKey = (ctx: string) => {
  const m = ctx.match(/LargeVolumeHolder(\d+)Member/);
  return m ? Number(m[1]) : null;
};

export function parseReport(table: string[][]): ParsedReport {
  const rows = toRows(table);
  const first = (test: (r: Row) => boolean, where: (r: Row) => boolean = () => true) => {
    const r = rows.find(x => test(x) && where(x) && clean(x.value) !== null);
    return r ? clean(r.value) : null;
  };
  const noHolder = (r: Row) => holderKey(r.ctx) === null;

  const holders = new Map<number, Holder>();
  for (const r of rows) {
    const k = holderKey(r.ctx);
    if (k === null) continue;
    const h = holders.get(k) ?? { name: null, ratioPct: null, previousRatioPct: null, purpose: null, importantProposals: null };
    const v = clean(r.value);
    if (v === null) continue;
    if (IS.previousRatio(r)) h.previousRatioPct ??= toPct(v);
    else if (IS.ratio(r)) h.ratioPct ??= toPct(v);
    else if (IS.purpose(r)) h.purpose ??= v.slice(0, 200);
    else if (IS.proposals(r)) h.importantProposals ??= v.slice(0, 200);
    else if (IS.holderName(r)) h.name ??= v;
    holders.set(k, h);
  }
  const list = [...holders.entries()].sort((a, b) => a[0] - b[0]).map(([, h]) => h);

  // 合計（提出者と共同保有者）は holder 以外のコンテキストの割合。なければ提出者が1人のときだけその値
  let total = toPct(first(IS.ratio, noHolder));
  let prevTotal = toPct(first(IS.previousRatio, noHolder));
  if (total === null && list.length === 1) total = list[0].ratioPct;
  if (prevTotal === null && list.length === 1) prevTotal = list[0].previousRatioPct;

  const code = first(IS.issuerCode, noHolder);
  return {
    issuerName: first(IS.issuerName, noHolder),
    issuerCode: code ? normalizeCode(code) : null,
    obligationDate: normalizeDate(first(IS.obligationDate)),
    totalRatioPct: total,
    previousTotalRatioPct: prevTotal,
    holders: list.slice(0, 20),
  };
}

/** 証券コード: 全角を半角に、5桁で末尾0なら4桁に（EDINET の secCode は5桁で末尾0） */
export function normalizeCode(v: string): string | null {
  const s = v
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .toUpperCase()
    .replace(/\s/g, "");
  if (!/^[0-9][0-9A-Z]{3}0?$/.test(s)) return null;
  return s.length === 5 ? s.slice(0, 4) : s;
}

function normalizeDate(v: string | null): string | null {
  if (!v) return null;
  const m = v.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/);
  if (!m) return null;
  return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
}
