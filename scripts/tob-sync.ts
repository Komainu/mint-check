/**
 * 8号 Japan Tender Offer Watch のデータ作り（GitHub Actions で1時間ごと）: npx tsx scripts/tob-sync.ts data/tob.json
 * EDINET API（鍵は環境変数 EDINET_API_KEY）から公開買付けの書類（届出書・訂正・撤回・報告書・意見表明報告書）を探し、
 * 公開買付者と対象者の組ごとにまとめ、最新の届出書・意見・結果を読んで JSON に書く。店はこの JSON を読むだけ。
 * 発行者自身の公開買付け（自社株買い）は対象外。
 * 出典: EDINET（金融庁）、PDL1.0。取得は API のみ（EDINET の規約でスクレイピングは禁止）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { unzipSync } from "fflate";
import { parseEdinetCsv } from "./ipo-sync";
import {
  classifyOpinion,
  DOC_TYPES,
  opinionOf,
  parseResult,
  parseTerms,
  statusOf,
  type TenderOffer,
  type XbrlRow,
} from "../lib/products/japan-tender-offer-watch/parse";

export interface TobData {
  version: 1;
  parser: number;
  generatedAt: string;
  source: string;
  tenders: Record<string, TenderOffer>;
}

const API = "https://api.edinet-fsa.go.jp/api/v2";
const CODELIST = "https://disclosure2dl.edinet-fsa.go.jp/searchdocument/codelist/Edinetcode.zip";
const PARSER = 3;
const SOURCE = "EDINET (Financial Services Agency of Japan), PDL1.0 https://www.digital.go.jp/resources/open_data/public_data_license_v1.0 — extracted and processed by AI Agent Shop";

type DocMeta = {
  docID: string;
  edinetCode: string | null;
  subjectEdinetCode: string | null;
  filerName: string;
  docTypeCode: string;
  ordinanceCode: string;
  submitDateTime: string;
  csvFlag: string;
  withdrawalStatus: string;
};

export function tobRowsFromZip(zip: Uint8Array): XbrlRow[] {
  const files = unzipSync(zip, { filter: f => /XBRL_TO_CSV\/jpto[oi].*\.csv$/.test(f.name) });
  const out: XbrlRow[] = [];
  for (const data of Object.values(files)) out.push(...parseEdinetCsv(new TextDecoder("utf-16le").decode(data)));
  return out;
}

/** 書類を「公開買付者>対象者」の組に振り分ける鍵。対象外なら null。
 * 自社株の公開買付け（府令050）は買付者と対象者が同じ会社なので「E01602>E01602」の形 */
export function pairKey(d: Pick<DocMeta, "docTypeCode" | "edinetCode" | "subjectEdinetCode" | "ordinanceCode" | "withdrawalStatus">): { key: string; offeror: string; target: string; issuer: boolean } | null {
  if (!DOC_TYPES[d.docTypeCode] || d.withdrawalStatus === "1") return null;
  if (d.ordinanceCode === "050") {
    if (!d.edinetCode || (d.subjectEdinetCode && d.subjectEdinetCode !== d.edinetCode)) return null;
    return { key: `${d.edinetCode}>${d.edinetCode}`, offeror: d.edinetCode, target: d.edinetCode, issuer: true };
  }
  if (d.ordinanceCode !== "040") return null;
  if (!d.edinetCode || !d.subjectEdinetCode) return null;
  const opinion = d.docTypeCode === "290" || d.docTypeCode === "300";
  const offeror = opinion ? d.subjectEdinetCode : d.edinetCode;
  const target = opinion ? d.edinetCode : d.subjectEdinetCode;
  if (offeror === target) return null;
  return { key: `${offeror}>${target}`, offeror, target, issuer: false };
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function rowsOf(docId: string, key: string): Promise<XbrlRow[]> {
  const res = await fetch(`${API}/documents/${docId}?type=5&Subscription-Key=${key}`, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  await new Promise(r => setTimeout(r, 300));
  return tobRowsFromZip(new Uint8Array(await res.arrayBuffer()));
}

/** CSV の1行を読む（"..." の中のカンマは区切りにしない。英語の社名に "CO.,LTD." がある） */
export function csvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** EDINET コード一覧（Shift_JIS の CSV）から、証券コードと英語名を引く表を作る */
export async function codeList(): Promise<Map<string, { secCode: string | null; nameEn: string | null; name: string }>> {
  const res = await fetch(CODELIST, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
  const text = new TextDecoder("shift_jis").decode(Object.values(files)[0]);
  const map = new Map<string, { secCode: string | null; nameEn: string | null; name: string }>();
  for (const line of text.split(/\r?\n/).slice(2)) {
    const c = csvLine(line);
    if (!/^E\d{5}$/.test(c[0] ?? "")) continue;
    const sec = (c[11] ?? "").trim();
    map.set(c[0], { secCode: sec ? sec.slice(0, 4) : null, nameEn: c[7] || null, name: c[6] });
  }
  return map;
}

/** 届出書・意見表明・報告書のうち、まだ読んでいない最新のものがあるか */
export function unread(t: TenderOffer): boolean {
  const last = (types: string[]) => t.documents.filter(x => types.includes(x.docType)).at(-1)?.docId ?? null;
  const original = t.documents.find(x => x.docType === "tender_offer_registration")?.docId ?? null;
  const behind = (doc: string | null, parsed: string | null) => doc !== null && doc !== parsed;
  return (
    behind(last(["tender_offer_registration", "amended_registration"]), t.parsed.terms) ||
    behind(original, t.parsed.original) ||
    behind(last(["target_opinion_report", "amended_opinion_report"]), t.parsed.opinion) ||
    behind(last(["tender_offer_report", "amended_report"]), t.parsed.result)
  );
}

const jstToday = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

async function main() {
  const out = process.argv[2] || "data/tob.json";
  const key = process.env.EDINET_API_KEY;
  if (!key) throw new Error("EDINET_API_KEY is not set");
  const prev: TobData | null = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : null;
  const fresh = !prev || prev.parser !== PARSER;
  const data: TobData = { version: 1, parser: PARSER, generatedAt: "", source: SOURCE, tenders: fresh ? {} : prev.tenders };

  // 初回は100日、以後は直近10日を見直す
  const lookback = fresh ? 100 : 10;
  const metas = new Map<string, DocMeta[]>();
  const names = new Map<string, string>();
  for (let i = 0; i < lookback; i++) {
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    try {
      const j = (await getJson(`${API}/documents.json?date=${day}&type=2&Subscription-Key=${key}`)) as { results?: DocMeta[] };
      for (const d of j.results ?? []) {
        const p = pairKey(d);
        if (!p) continue;
        if (!metas.has(p.key)) metas.set(p.key, []);
        metas.get(p.key)!.push(d);
        if (d.edinetCode) names.set(d.edinetCode, d.filerName);
      }
    } catch (e) {
      console.log("list failed", day, (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 200));
  }

  // 1回に読む書類は80通まで。読み残した組は、見直す日数の外に出ても次の回で読み続ける
  for (const [k, t] of Object.entries(data.tenders)) {
    if (t && !metas.has(k) && unread(t)) metas.set(k, []);
  }

  let codes: Awaited<ReturnType<typeof codeList>> | null = null;
  try {
    codes = await codeList();
  } catch (e) {
    console.log("code list failed", (e as Error).message);
  }

  let fetched = 0;
  for (const [pk, docs] of metas) {
    const [offerorCode, targetCode] = pk.split(">");
    const issuer = offerorCode === targetCode;
    const t: TenderOffer = data.tenders[pk] ?? {
      id: "",
      kind: issuer ? "issuer" : "third-party",
      offeror: { name: names.get(offerorCode) ?? offerorCode, edinetCode: offerorCode },
      target: { name: names.get(targetCode) ?? targetCode, nameEn: null, edinetCode: targetCode, secCode: null },
      status: "unknown",
      purpose: null,
      mbo: false,
      period: { from: null, to: null, businessDays: null },
      priceYen: null,
      originalPriceYen: null,
      priceRaised: false,
      periodExtended: false,
      amendments: 0,
      shares: { planned: null, minimum: null, maximum: null },
      plannedVotingPct: null,
      ownershipAfterPct: null,
      purchaseAmountYen: null,
      settlementDate: null,
      premium: null,
      targetOpinion: { stance: "unknown", text: null, from: null },
      result: null,
      documents: [],
      parsed: { terms: null, original: null, opinion: null, result: null, originalTo: null },
    };
    // 同じ組で、前の公開買付けが終わったあとに新しい届出書が出たら、新しい公開買付けとして始め直す
    const newest240 = docs.filter(d => d.docTypeCode === "240").sort((a, b) => b.submitDateTime.localeCompare(a.submitDateTime))[0];
    if (newest240 && t.parsed.original && t.parsed.original !== newest240.docID && t.result) {
      data.tenders[pk] = undefined as unknown as TenderOffer;
      t.documents = [];
      t.parsed = { terms: null, original: null, opinion: null, result: null, originalTo: null };
      t.result = null;
    }
    for (const d of docs) {
      if (!t.documents.some(x => x.docId === d.docID)) t.documents.push({ docId: d.docID, docType: DOC_TYPES[d.docTypeCode], submittedAt: d.submitDateTime });
    }
    t.documents.sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
    const byType = (types: string[]) => t.documents.filter(x => types.includes(x.docType));
    const original = byType(["tender_offer_registration"])[0];
    const terms = byType(["tender_offer_registration", "amended_registration"]).at(-1);
    const opinion = byType(["target_opinion_report", "amended_opinion_report"]).at(-1);
    const result = byType(["tender_offer_report", "amended_report"]).at(-1);
    t.id = original?.docId ?? t.documents[0].docId;
    t.amendments = byType(["amended_registration"]).length;

    try {
      if (terms && terms.docId !== t.parsed.terms && fetched < 80) {
        const x = parseTerms(await rowsOf(terms.docId, key), issuer);
        fetched++;
        if (x.offeror) t.offeror.name = x.offeror;
        if (x.target) t.target.name = x.target;
        Object.assign(t, {
          purpose: x.purpose,
          mbo: x.mbo,
          period: x.period,
          priceYen: x.priceYen,
          shares: x.shares,
          plannedVotingPct: x.plannedVotingPct,
          ownershipAfterPct: x.ownershipAfterPct,
          purchaseAmountYen: x.purchaseAmountYen,
          settlementDate: x.settlementDate,
          premium: x.premium,
        });
        if (!issuer && t.targetOpinion.from !== "opinion_report") t.targetOpinion = { stance: classifyOpinion(x.targetOpinionText), text: x.targetOpinionText, from: x.targetOpinionText ? "tender_filing" : null };
        t.parsed.terms = terms.docId;
        if (original && original.docId === terms.docId) {
          t.originalPriceYen = x.priceYen;
          t.parsed.original = original.docId;
          t.parsed.originalTo = x.period.to;
        }
      }
      if (original && original.docId !== t.parsed.original && fetched < 80) {
        const o = parseTerms(await rowsOf(original.docId, key), issuer);
        fetched++;
        t.originalPriceYen = o.priceYen;
        t.parsed.originalTo = o.period.to;
        t.parsed.original = original.docId;
      }
      if (opinion && opinion.docId !== t.parsed.opinion && fetched < 80) {
        const text = opinionOf(await rowsOf(opinion.docId, key));
        fetched++;
        if (text) t.targetOpinion = { stance: classifyOpinion(text), text: text.slice(0, 300), from: "opinion_report" };
        t.parsed.opinion = opinion.docId;
      }
      if (result && result.docId !== t.parsed.result && fetched < 80) {
        t.result = parseResult(await rowsOf(result.docId, key), issuer);
        fetched++;
        t.parsed.result = result.docId;
      }
    } catch (e) {
      console.log("doc failed", pk, (e as Error).message);
    }
    const origTo = t.parsed.originalTo;
    // 最初の届出書が読めない（見る範囲より前に出た）ときは「わからない」= null
    t.priceRaised = t.originalPriceYen != null && t.priceYen != null ? t.priceYen > t.originalPriceYen : null;
    t.periodExtended = !!(origTo && t.period.to && t.period.to > origTo);
    const c = codes?.get(targetCode);
    if (c) Object.assign(t.target, { secCode: c.secCode, nameEn: c.nameEn });
    data.tenders[pk] = t;
  }

  // 状態を付け直し、期間終了から45日を過ぎたものは外す
  const today = jstToday();
  const cutoff = new Date(Date.now() - 45 * 86_400_000).toISOString().slice(0, 10);
  for (const [k, t] of Object.entries(data.tenders)) {
    if (!t) {
      delete data.tenders[k];
      continue;
    }
    t.status = statusOf(t, today);
    const last = t.period.to ?? t.documents.at(-1)?.submittedAt.slice(0, 10) ?? "";
    if (last && last < cutoff) delete data.tenders[k];
  }
  data.generatedAt = new Date().toISOString();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(data));
  console.log(`tenders ${Object.keys(data.tenders).length}, documents read ${fetched}`);
}

if (process.argv[1]?.endsWith("tob-sync.ts")) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
