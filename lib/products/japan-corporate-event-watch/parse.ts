/**
 * 10号商品 Japan Corporate Event Watch の読み取り部分（外に接続しない純粋な関数）。
 * EDINET の臨時報告書（国内の会社）の XBRL→CSV から、どの種類の出来事か・いつか・中身の要約を取り出す。
 * 出来事の種類は、報告内容の要素名（内閣府令19条2項の各号に対応）で決める。文の読み取りは要約と主な数字だけで、判断はしない。
 */
import { normalize, type XbrlRow } from "../japan-ipo-facts/parse";

export type { XbrlRow };

/** 要素名 → 種類（英語の短い名前）と日本語の見出し */
export const EVENT_TYPES: Record<string, { type: string; label: string }> = {
  EventWithSignificantEffectsOnFinancialPositionBusinessPerformanceAndCashFlowsTextBlock: { type: "significant_event", label: "財政状態・経営成績に著しい影響を与える事象" },
  EventWithSignificantEffectsOnFinancialPositionBusinessPerformanceAndCashFlowsOfGroupTextBlock: { type: "significant_event_group", label: "連結会社の財政状態・経営成績に著しい影響を与える事象" },
  ChangesInParentCompaniesOrSpecifiedSubsidiariesTextBlock: { type: "parent_or_subsidiary_change", label: "親会社・特定子会社の異動" },
  ChangesInMajorShareholderTextBlock: { type: "major_shareholder_change", label: "主要株主の異動" },
  DecisionOnAcquisitionOfSubsidiaryTextBlock: { type: "subsidiary_acquisition", label: "子会社取得の決定" },
  ResolutionOfShareholdersMeetingTextBlock: { type: "shareholder_meeting_result", label: "株主総会の決議" },
  ChangesInRepresentativeDirectorsTextBlock: { type: "representative_director_change", label: "代表取締役の異動" },
  FinancialCovenantsTextBlock: { type: "financial_covenants", label: "財務上の特約が付された金銭消費貸借契約" },
  FinancialCovenantsOfConsolidatedSubsidiariesTextBlock: { type: "financial_covenants_subsidiary", label: "連結子会社の財務上の特約" },
  IssueOfStockOptionsNotSubjectToSecuritiesRegistrationTextBlock: { type: "stock_options", label: "届出を要しない新株予約権の発行" },
  ChangeInIndependentAuditorsTextBlock: { type: "auditor_change", label: "監査公認会計士等の異動" },
  NotificationOfRequestForSaleOfSharesFromSpecialControllingShareholdersOrDecisionOnWhetherToApproveRequestForSaleOfSharesOrNotTextBlock: { type: "squeeze_out_request", label: "特別支配株主の株式等売渡請求" },
  DecisionOnTransferOrAcquisitionOfBusinessTextBlock: { type: "business_transfer", label: "事業の譲渡・譲受けの決定" },
  DecisionOnHoldingShareholdersMeetingForPurposeOfReverseStockSplitTextBlock: { type: "reverse_split_meeting", label: "株式併合を目的とする株主総会の招集の決定" },
};

/** 一覧にない要素名は CamelCase を snake_case にして種類にする（新しい様式でも落とさない） */
export function typeOf(local: string): { type: string; label: string } {
  if (EVENT_TYPES[local]) return EVENT_TYPES[local];
  const base = local.replace(/TextBlock$/, "").replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return { type: base, label: local };
}

export interface Proposal {
  no: number;
  title: string | null;
  /** 表で「株主提案」と書かれた議案 */
  byShareholder: boolean;
  result: "approved" | "rejected" | null;
  /** 表の最初の賛成（または反対）割合。役員選任のように候補者が複数いるときは最初の人の値 */
  firstPct: number | null;
  /** その議案の中の最も低い割合 */
  minPct: number | null;
}

export interface CorporateEvent {
  type: string;
  label: string;
  /** 出来事の日（発生日・異動日・開催日・決議日など）。読めなければ null */
  date: string | null;
  /** 報告内容の要約（原文の頭、日本語） */
  summary: string;
  /** 損益への影響の段落（著しい影響を与える事象のとき） */
  impact: string | null;
  /** 株主総会の決議のとき */
  proposals?: Proposal[];
  shareholderProposal?: boolean;
}

const jpDate = (s: string | undefined | null): string | null => {
  if (!s) return null;
  const m = /(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/.exec(s);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
};

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

function strip(v: string): string {
  return normalize(v)
    .replace(/^\s*2\s*【報告内容】\s*/, "")
    .replace(/\s*以\s*上\s*$/, "")
    .trim();
}

export function eventDate(text: string): string | null {
  const m = /(?:発生年月日|異動の年月日|異動年月日|開催された年月日|決議した年月日|決定した年月日|取締役会決議日|決議日|年月日)[^0-9]{0,15}(\d{4}年\s*\d{1,2}月\s*\d{1,2}日)/.exec(text);
  return jpDate(m?.[1] ?? null);
}

export function latestDate(text: string): string | null {
  const all = [...text.matchAll(/\d{4}年\s*\d{1,2}月\s*\d{1,2}日/g)].map(m => jpDate(m[0])!).sort();
  return all.at(-1) ?? null;
}

/** 株主総会の決議: 議案ごとの可決・否決と割合 */
export function parseMeeting(text: string): { proposals: Proposal[]; shareholderProposal: boolean } {
  const titles = new Map<number, string>();
  const sec2 = text.split(/\(3\)\s*(?:当該)?決議事項に対する/)[0];
  for (const m of sec2.matchAll(/第(\d+)号議案\s*([^第]{1,60}?の件)/g)) if (!titles.has(+m[1])) titles.set(+m[1], m[2].trim());
  const sec3 = text.split(/\(3\)\s*(?:当該)?決議事項に対する/)[1]?.split(/\(4\)/)[0] ?? "";
  const proposals: Proposal[] = [];
  const starts = [...sec3.matchAll(/第(\d+)号議案/g)];
  starts.forEach((m, i) => {
    const p = sec3.slice(m.index!, starts[i + 1]?.index ?? sec3.length);
    const before = sec3.slice(Math.max(0, m.index! - 14), m.index!);
    const no = +m[1];
    const hits = [...p.matchAll(/(可決|否決)/g)];
    const pcts: number[] = [];
    // 「可決90.0」「否決(40.39%)」のほか、「可決可決可決92.391.891.9」「可決99.1199.15」のように結果と割合が続けて並ぶ様式がある。
    // 結果の数と、小数の桁（2桁→1桁の順）で切ったときに数字の列を過不足なく覆うかで切り方を決める
    for (const m of p.matchAll(/((?:(?:可決|否決)\s*)+)\(?\s*([\d.]+)/g)) {
      const k = (m[1].match(/可決|否決/g) ?? []).length;
      const digits = m[2].replace(/\.$/, "");
      for (const dec of [2, 1]) {
        const parts = digits.match(new RegExp(`\\d{1,3}\\.\\d{${dec}}`, "g")) ?? [];
        if (parts.join("") === digits && (parts.length === k || k === 1) && parts.every(x => +x <= 100)) {
          pcts.push(...parts.map(Number));
          break;
        }
      }
      if (!digits.includes(".") && +digits <= 100 && k === 1) pcts.push(+digits);
    }
    const valid = pcts.filter(x => x >= 0 && x <= 100);
    proposals.push({
      no,
      title: titles.get(no) ?? null,
      byShareholder: /株主提案/.test(before) && !/会社提案/.test(before),
      result: hits[0] ? (hits[0][1] === "可決" ? "approved" : "rejected") : null,
      firstPct: valid[0] ?? null,
      minPct: valid.length ? Math.min(...valid) : null,
    });
  });
  // 表に議案番号がない様式でも、(2) の議案名だけは返す
  if (!proposals.length) for (const [no, title] of titles) proposals.push({ no, title, byShareholder: false, result: null, firstPct: null, minPct: null });
  return { proposals: proposals.sort((a, b) => a.no - b.no), shareholderProposal: /株主提案/.test(text) };
}

/** 臨時報告書の CSV の行から、出来事の一覧を作る */
export function parseEvents(rows: XbrlRow[]): CorporateEvent[] {
  const out: CorporateEvent[] = [];
  for (const r of rows) {
    if (!r.element.includes("esr_cor:") || !r.element.endsWith("TextBlock")) continue;
    const local = r.element.split(":")[1];
    if (local === "ReasonForFilingTextBlock" || /CoverPage/.test(local)) continue;
    const t = strip(r.value);
    if (!t) continue;
    const { type, label } = typeOf(local);
    // 代表取締役の異動は生年月日が先に出るので、出てくる日付のうち最も新しいものを使う
    const date = type === "representative_director_change" ? latestDate(t) : eventDate(t);
    const e: CorporateEvent = { type, label, date, summary: "", impact: null };
    const content = /当該事象の内容\s*(.+?)(?:\(3\)|3\s*[.．]\s*当該事象の損益|$)/.exec(t)?.[1];
    e.summary = clip((content ?? t).trim(), 400);
    const impact = /損益(?:及び連結損益)?に与える影響(?:額)?\s*(.+?)$/.exec(t)?.[1];
    if (impact) e.impact = clip(impact.trim(), 300);
    if (type === "shareholder_meeting_result") Object.assign(e, parseMeeting(t));
    out.push(e);
  }
  return out;
}

/** 店が返す1通の臨時報告書 */
export interface EventFiling {
  docId: string;
  filedAt: string;
  company: { name: string; nameEn: string | null; edinetCode: string; secCode: string | null };
  amended: boolean;
  events: CorporateEvent[];
}
