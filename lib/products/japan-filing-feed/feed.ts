/**
 * 15号 Japan Filing Feed の共通部分: EDINET の書類一覧（documents.json）の1行を、店に置く短い形に直す・店の返事の形に戻す。
 * データ作り（scripts/filing-sync.ts）と商品（product.ts）の両方が使う。外には繋がない。
 */

/** EDINET の書類一覧の1行（使う項目だけ） */
export type DocMeta = {
  docID: string;
  edinetCode: string | null;
  secCode: string | null;
  filerName: string | null;
  fundCode: string | null;
  ordinanceCode: string | null;
  formCode: string | null;
  docTypeCode: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  submitDateTime: string | null;
  docDescription: string | null;
  issuerEdinetCode: string | null;
  subjectEdinetCode: string | null;
  parentDocID: string | null;
  withdrawalStatus: string | null;
  disclosureStatus?: string | null;
  xbrlFlag: string | null;
  pdfFlag: string | null;
  csvFlag: string | null;
  englishDocFlag: string | null;
};

/** 店に置く1行（短い名前で保存して大きさを抑える） */
export type StoredFiling = {
  id: string;
  /** 提出日時（日本時間 "YYYY-MM-DD HH:MM"） */
  at: string;
  /** 書類種別コード */
  dt: string;
  /** 書類の名前（EDINET の docDescription） */
  d: string;
  /** 提出者の EDINET コードと名前。個人の提出者は残さない（f は ""、fn は "individual"、i は 1） */
  f: string;
  fn: string;
  /** 対象の会社（大量保有の発行者・公開買付けの相手方）の EDINET コード。なければ省く */
  s?: string;
  ps?: string;
  pe?: string;
  /** 元の書類（訂正なら訂正前、公開買付報告書・意見表明報告書なら届出書。EDINET の parentDocID） */
  p?: string;
  /** 1: 取下げ書・取り下げられた書類 */
  w?: 1;
  /** 1: XBRL がある */
  x?: 1;
  /** 1: 英文の書類がある */
  en?: 1;
  /** 1: 提出者は個人 */
  i?: 1;
};

/** 枝 filing-data の meta.json */
export type FilingMeta = {
  version: 1;
  parser: number;
  generatedAt: string;
  source: string;
  /** 日付 → 件数（新しい順）。一覧を読めなかった日は入れない */
  days: Record<string, number>;
  /** 最後に読み直した日（この日より前は確定とみなす） */
  rechecked: string[];
  /** いちばん新しい書類の提出日時 */
  latestFiledAt: string | null;
  companies: number;
};

/** 会社の名前の表: EDINET コード → [証券コード, 社名, 英語名] */
export type CompanyRow = [string | null, string, string | null];

/** 書類種別コード → [英語の種類, 日本語の名前, 訂正か] */
export const DOC_TYPES: Record<string, [string, string, boolean]> = {
  "010": ["securities_notice", "有価証券通知書", false],
  "020": ["securities_notice_change", "変更通知書（有価証券通知書）", true],
  "030": ["securities_registration", "有価証券届出書", false],
  "040": ["securities_registration", "訂正有価証券届出書", true],
  "050": ["registration_withdrawal", "届出の取下げ願い", false],
  "060": ["shelf_registration_notice", "発行登録通知書", false],
  "070": ["shelf_registration_notice", "変更通知書（発行登録通知書）", true],
  "080": ["shelf_registration", "発行登録書", false],
  "090": ["shelf_registration", "訂正発行登録書", true],
  "100": ["shelf_supplement", "発行登録追補書類", false],
  "110": ["shelf_withdrawal", "発行登録取下届出書", false],
  "120": ["annual_report", "有価証券報告書", false],
  "130": ["annual_report", "訂正有価証券報告書", true],
  "135": ["confirmation_letter", "確認書", false],
  "136": ["confirmation_letter", "訂正確認書", true],
  "140": ["quarterly_report", "四半期報告書", false],
  "150": ["quarterly_report", "訂正四半期報告書", true],
  "160": ["semiannual_report", "半期報告書", false],
  "170": ["semiannual_report", "訂正半期報告書", true],
  "180": ["extraordinary_report", "臨時報告書", false],
  "190": ["extraordinary_report", "訂正臨時報告書", true],
  "200": ["parent_company_report", "親会社等状況報告書", false],
  "210": ["parent_company_report", "訂正親会社等状況報告書", true],
  "220": ["share_buyback_report", "自己株券買付状況報告書", false],
  "230": ["share_buyback_report", "訂正自己株券買付状況報告書", true],
  "235": ["internal_control_report", "内部統制報告書", false],
  "236": ["internal_control_report", "訂正内部統制報告書", true],
  "240": ["tender_offer", "公開買付届出書", false],
  "250": ["tender_offer", "訂正公開買付届出書", true],
  "260": ["tender_offer_withdrawal", "公開買付撤回届出書", false],
  "270": ["tender_offer_result", "公開買付報告書", false],
  "280": ["tender_offer_result", "訂正公開買付報告書", true],
  "290": ["tender_offer_opinion", "意見表明報告書", false],
  "300": ["tender_offer_opinion", "訂正意見表明報告書", true],
  "310": ["tender_offer_answer", "対質問回答報告書", false],
  "320": ["tender_offer_answer", "訂正対質問回答報告書", true],
  "330": ["tender_offer_exemption", "別途買付け禁止の特例を受けるための申出書", false],
  "340": ["tender_offer_exemption", "訂正別途買付け禁止の特例を受けるための申出書", true],
  "350": ["large_holding_report", "大量保有報告書・変更報告書", false],
  "360": ["large_holding_report", "訂正大量保有報告書", true],
  "370": ["record_date_notice", "基準日の届出書", false],
  "380": ["record_date_notice", "変更の届出書", true],
};

export const TYPE_NAMES = [...new Set(Object.values(DOC_TYPES).map(t => t[0]))];
export const EDINET_VIEW = "https://disclosure2.edinet-fsa.go.jp/WZEK0040.aspx";
export const SOURCE =
  "EDINET (Financial Services Agency of Japan), PDL1.0 https://www.digital.go.jp/resources/open_data/public_data_license_v1.0 — list of filings, processed by AI Agent Shop";

const empty = (v: string | null | undefined) => v === null || v === undefined || v.trim() === "";

/**
 * 上場会社に関わる書類だけ、短い形にする。投資信託（fundCode あり）・非開示・種別の分からない書類・上場会社の関わらない書類は null。
 * 上場かどうか: 書類の証券コード、または会社の表（EDINET コードリスト）に証券コードがあるか。
 */
export function toStored(d: DocMeta, listed: (e: string) => boolean, individual: (e: string) => boolean = () => false): StoredFiling | null {
  if (!d.docID || !d.docTypeCode || !d.submitDateTime || !d.edinetCode) return null;
  if (!empty(d.fundCode)) return null;
  if (!DOC_TYPES[d.docTypeCode]) return null;
  const subject = [d.issuerEdinetCode, d.subjectEdinetCode].find(e => !empty(e) && e !== d.edinetCode) ?? null;
  const filerListed = !empty(d.secCode) || listed(d.edinetCode);
  const subjectListed = subject !== null && listed(subject);
  if (!filerListed && !subjectListed) return null;
  // 個人の提出者（大量保有報告書など）は名前も EDINET コードも残さない（12号・14号と同じ決まり、2026-12-23 Tarou）
  const person = !filerListed && individual(d.edinetCode);
  const out: StoredFiling = { id: d.docID, at: d.submitDateTime.slice(0, 16), dt: d.docTypeCode, d: (d.docDescription ?? "").trim(), f: person ? "" : d.edinetCode, fn: person ? "individual" : (d.filerName ?? "").trim() };
  if (person) out.i = 1;
  if (subject) out.s = subject;
  if (!empty(d.periodStart)) out.ps = d.periodStart!;
  if (!empty(d.periodEnd)) out.pe = d.periodEnd!;
  if (!empty(d.parentDocID)) out.p = d.parentDocID!;
  if (d.withdrawalStatus === "1" || d.withdrawalStatus === "2") out.w = 1;
  if (d.xbrlFlag === "1") out.x = 1;
  if (d.englishDocFlag === "1") out.en = 1;
  return out;
}

type Party = { edinetCode: string | null; secCode: string | null; name: string; nameEn: string | null };

const party = (e: string, fallbackName: string | null, companies: Record<string, CompanyRow>): Party => {
  const c = companies[e];
  return { edinetCode: e, secCode: c?.[0] ?? null, name: c?.[1] ?? fallbackName ?? "", nameEn: c?.[2] ?? null };
};

/** 返事の1行 */
export function expand(f: StoredFiling, companies: Record<string, CompanyRow>) {
  const [type, typeJa, amendment] = DOC_TYPES[f.dt] ?? ["other", "", false];
  return {
    docId: f.id,
    filedAt: f.at,
    type,
    typeJa,
    docTypeCode: f.dt,
    title: f.d,
    amendment,
    parentDocId: f.p ?? null,
    withdrawn: f.w === 1,
    filer: f.i ? { edinetCode: null, secCode: null, name: "individual", nameEn: null } : party(f.f, f.fn, companies),
    subject: f.s ? party(f.s, null, companies) : null,
    period: f.ps || f.pe ? { start: f.ps ?? null, end: f.pe ?? null } : null,
    xbrl: f.x === 1,
    english: f.en === 1,
    url: `${EDINET_VIEW}?${f.id},,`,
  };
}

/** 書類が関わる上場会社の EDINET コード（提出者・対象の会社） */
export function partiesOf(f: StoredFiling, listed: (e: string) => boolean): string[] {
  return [f.f, f.s].filter((e): e is string => !!e && listed(e)).filter((e, i, a) => a.indexOf(e) === i);
}
