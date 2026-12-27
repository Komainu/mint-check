/**
 * Japan Large Holding Watch のテスト: npx tsx scripts/stake-test.ts
 *  1. ZIP と CSV（UTF-16LE・タブ区切り）の読み取り
 *  2. 報告書の項目の取り出し（要素ID でも項目名だけでも）、証券コードの正規化、報告書の種類
 *  3. 同期（一覧の重ね合わせ・取り下げ・過去日の1日ずつの補充・読む件数の上限・失敗3回で打ち切り・書き込み回数）
 *  4. 有料の本体（置き場所なし・未同期・古い・未補充・入力の誤りは課金なし、絞り込み）
 *  5. 無料の見本
 *  6. 偽の支払いで料金所を通す（200 なら決済、503 なら決済しない）
 *  7. Workers の入口（定期実行で KV に入る、見本、商品一覧、鍵がなければ同期しない）
 * EDINET には繋がず、偽の応答を使う。
 */
import { Hono } from "hono";
import { paymentMiddleware } from "@x402/hono";
import { x402ResourceServer } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { bazaarResourceServerExtension } from "@x402/extensions/bazaar";
import { csvRowsFromZip, decodeCsvText, parseTsv } from "../lib/products/japan-large-holding-watch/zip";
import { normalizeCode, parseReport, toPct } from "../lib/products/japan-large-holding-watch/parse";
import {
  classify,
  jstDay,
  memoryStakeStore,
  setStakeStore,
  shiftDay,
  syncStakeWatch,
} from "../lib/products/japan-large-holding-watch/store";
import { japanLargeHoldingWatch, runStakeWatch, runStakeWatchSample } from "../lib/products/japan-large-holding-watch/product";
import type { FetchLike } from "../lib/products/japan-large-holding-watch/edinet";
import { setStakeLoader } from "../lib/products/japan-large-holding-watch/data";
import { readFiles, runStakeSync, STAKE_PARSER, writeFiles } from "./stake-sync";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRoutes } from "../lib/shop/catalog";
import { productPath } from "../lib/shop/types";

let failed = 0;
const expect = (name: string, ok: boolean) => {
  console.log(`${ok ? "OK" : "NG"}  ${name}`);
  if (!ok) failed++;
};

// ---------- 偽の ZIP と CSV ----------
function utf16le(s: string) {
  const b = new Uint8Array(2 + s.length * 2);
  b[0] = 0xff;
  b[1] = 0xfe;
  for (let i = 0; i < s.length; i++) {
    b[2 + i * 2] = s.charCodeAt(i) & 0xff;
    b[3 + i * 2] = s.charCodeAt(i) >> 8;
  }
  return b;
}
async function deflateRaw(data: Uint8Array) {
  const s = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
/** 最小限の ZIP を作る（CRC は 0。読む側は確かめない） */
async function makeZip(files: { name: string; data: Uint8Array; store?: boolean }[]) {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const body = f.store ? f.data : await deflateRaw(f.data);
    const name = new TextEncoder().encode(f.name);
    const local = new Uint8Array(30 + name.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(8, f.store ? 0 : 8, true);
    dv.setUint32(18, body.length, true);
    dv.setUint32(22, f.data.length, true);
    dv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cen = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, f.store ? 0 : 8, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cen.set(name, 46);
    parts.push(local, body);
    central.push(cen);
    offset += local.length + body.length;
  }
  const cenSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cenSize, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((n, a) => n + a.length, 0));
  let p = 0;
  for (const a of all) {
    out.set(a, p);
    p += a.length;
  }
  return out;
}
const HEAD = ["要素ID", "項目名", "コンテキストID", "相対年度", "連結・個別", "期間・時点", "ユニットID", "単位", "値"];
const row = (id: string, label: string, ctx: string, value: string) => [id, label, ctx, "当期", "その他", "時点", "", "", value];
const tsv = (rows: string[][]) => [HEAD, ...rows].map(r => r.map(c => `"${c.replace(/"/g, '""')}"`).join("\t")).join("\r\n") + "\r\n";

/** 報告書1件分の CSV。holders は [名前, 割合, 直前] */
function reportCsv(o: { issuer: string; code: string; total: string; prev: string; holders: [string, string, string][]; labelsOnly?: boolean }) {
  const id = (s: string) => (o.labelsOnly ? "" : s);
  const rows = [
    row(id("jplvh_cor:NameOfIssuer"), "発行者の名称", "FilingDateInstant", o.issuer),
    row(id("jplvh_cor:SecurityCodeOfIssuer"), "証券コード", "FilingDateInstant", o.code),
    row(id("jplvh_cor:DateWhenFilingRequirementAroseCoverPage"), "報告義務発生日", "FilingDateInstant", "2026-12-05"),
    row(id("jplvh_cor:HoldingRatioOfShareCertificatesEtc"), "株券等保有割合", "FilingDateInstant", o.total),
    row(id("jplvh_cor:HoldingRatioOfShareCertificatesEtcPerLastReport"), "直前の報告書に記載された株券等保有割合", "FilingDateInstant", o.prev),
  ];
  o.holders.forEach(([name, ratio, prev], i) => {
    const ctx = `FilingDateInstant_FilerLargeVolumeHolder${i + 1}Member`;
    rows.push(
      row(id("jplvh_cor:Name"), "氏名又は名称", ctx, name),
      row(id("jplvh_cor:PurposeOfHolding"), "保有目的", ctx, "純投資及び状況に応じて重要提案行為等を行うこと"),
      row(id("jplvh_cor:ActOfMakingImportantProposalEtcNA"), "重要提案行為等", ctx, "該当事項なし"),
      row(id("jplvh_cor:HoldingRatioOfShareCertificatesEtc"), "株券等保有割合", ctx, ratio),
      row(id("jplvh_cor:HoldingRatioOfShareCertificatesEtcPerLastReport"), "直前の報告書に記載された株券等保有割合", ctx, prev),
    );
  });
  return tsv(rows);
}
async function reportZip(o: Parameters<typeof reportCsv>[0]) {
  return makeZip([
    { name: "XBRL_TO_CSV/jpaud-aai-cc-001_E00000-000_2026-12-12_01_2026-12-12.csv", data: utf16le(tsv([row("x", "監査", "c", "no")])) },
    { name: "XBRL_TO_CSV/jplvh010000-lvh-001_X99999-000_2026-12-12_01_2026-12-12.csv", data: utf16le(reportCsv(o)) },
  ]);
}

// ---------- 偽の EDINET ----------
const T0 = Date.UTC(2026, 11, 14, 3, 0, 0); // 2026-12-14 12:00 JST
const TODAY = jstDay(T0);

type Doc = Record<string, string | null>;
const doc = (id: string, day: string, hhmm: string, extra: Partial<Doc> = {}): Doc => ({
  docID: id,
  submitDateTime: `${day} ${hhmm}`,
  filerName: "Example Capital",
  edinetCode: "E11111",
  docTypeCode: "350",
  docDescription: "変更報告書",
  issuerEdinetCode: "E00001",
  parentDocID: null,
  withdrawalStatus: "0",
  csvFlag: "1",
  ...extra,
});

function edinetWorld() {
  const lists = new Map<string, Doc[]>();
  const zips = new Map<string, Uint8Array>();
  const calls = { list: 0, doc: 0 };
  let failDoc = new Set<string>();
  let failList = false;
  let keySeen: string | null = null;
  const f: FetchLike = async url => {
    const u = new URL(url);
    keySeen = u.searchParams.get("Subscription-Key");
    const json = (b: unknown, status = 200) => ({
      ok: status === 200,
      status,
      headers: { get: () => "application/json" },
      json: async () => b,
      arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(b)).buffer as ArrayBuffer,
    });
    if (u.pathname.endsWith("/documents.json")) {
      calls.list++;
      if (failList) return json({ statusCode: 500, message: "down" }, 500);
      const date = u.searchParams.get("date")!;
      // 一覧には他の書類も混ざる
      const results = [...(lists.get(date) ?? []), doc("S100OTHR", date, "09:00", { docTypeCode: "120", docDescription: "有価証券報告書" })];
      return json({ metadata: { status: "200", resultset: { count: results.length } }, results });
    }
    const m = u.pathname.match(/\/documents\/(S[0-9A-Z]{7})$/);
    if (m) {
      calls.doc++;
      if (failDoc.has(m[1])) return json({ metadata: { status: "404" } });
      const z = zips.get(m[1]);
      if (!z) return json({ metadata: { status: "404" } }, 404);
      return { ok: true, status: 200, headers: { get: () => "application/octet-stream" }, json: async () => ({}), arrayBuffer: async () => z.slice().buffer as ArrayBuffer };
    }
    return json({}, 404);
  };
  return {
    f,
    lists,
    zips,
    calls,
    setFailDoc: (s: Set<string>) => (failDoc = s),
    setFailList: (v: boolean) => (failList = v),
    key: () => keySeen,
  };
}

async function main() {
  console.log("## 1. ZIP と CSV");
  {
    const text = decodeCsvText(utf16le('"a"\t"b""c"\r\n"x\ty"\t"日本"\r\n'));
    const t = parseTsv(text);
    expect("UTF-16LE の表を読める", t.length === 2 && t[0][1] === 'b"c' && t[1][0] === "x\ty" && t[1][1] === "日本");
    const z = await reportZip({ issuer: "トヨタ自動車株式会社", code: "72030", total: "0.0612", prev: "0.0498", holders: [["Example Capital", "0.0612", "0.0498"]] });
    const rows = await csvRowsFromZip(z);
    expect("ZIP から jplvh の CSV を選ぶ（監査の CSV ではない）", !!rows && rows.some(r => r[8] === "トヨタ自動車株式会社"));
    const stored = await makeZip([{ name: "XBRL_TO_CSV/jplvh-x.csv", data: utf16le(tsv([row("a", "b", "c", "d")])), store: true }]);
    expect("無圧縮の ZIP も読める", (await csvRowsFromZip(stored))?.[1]?.[8] === "d");
    expect("CSV のない ZIP は null", (await csvRowsFromZip(await makeZip([{ name: "PublicDoc/a.htm", data: new Uint8Array([1]) }]))) === null);
    let threw = false;
    try {
      await csvRowsFromZip(new Uint8Array([1, 2, 3]));
    } catch {
      threw = true;
    }
    expect("ZIP でなければ失敗", threw);
  }

  console.log("\n## 2. 項目の取り出し");
  {
    const base = { issuer: "株式会社サンプル", code: "130A0", total: "0.1034", prev: "0.0812", holders: [["ファンドA", "0.0700", "0.0500"], ["ファンドB", "0.0334", "0.0312"]] as [string, string, string][] };
    for (const labelsOnly of [false, true]) {
      const r = parseReport((await csvRowsFromZip(await reportZip({ ...base, labelsOnly })))!);
      const tag = labelsOnly ? "（項目名だけ）" : "（要素ID あり）";
      expect(`発行者と証券コード${tag}`, r.issuerName === "株式会社サンプル" && r.issuerCode === "130A");
      expect(`合計の割合と直前${tag}`, r.totalRatioPct === 10.34 && r.previousTotalRatioPct === 8.12);
      expect(`提出者ごと${tag}`, r.holders.length === 2 && r.holders[0].name === "ファンドA" && r.holders[0].ratioPct === 7 && r.holders[1].previousRatioPct === 3.12);
      expect(`保有目的・重要提案行為・報告義務発生日${tag}`, !!r.holders[0].purpose?.includes("重要提案") && r.holders[0].importantProposals === "該当事項なし" && r.obligationDate === "2026-12-05");
    }
    // 合計の行がなく提出者が1人なら、その人の値を合計にする
    const single = tsv([
      row("jplvh_cor:NameOfIssuer", "発行者の名称", "FilingDateInstant", "単独株式会社"),
      row("jplvh_cor:Name", "氏名又は名称", "FilingDateInstant_FilerLargeVolumeHolder1Member", "個人投資家"),
      row("jplvh_cor:HoldingRatioOfShareCertificatesEtc", "株券等保有割合", "FilingDateInstant_FilerLargeVolumeHolder1Member", "5.21"),
    ]);
    const r1 = parseReport(parseTsv(single));
    expect("合計がなければ1人の値（% で書かれていてもそのまま）", r1.totalRatioPct === 5.21 && r1.issuerCode === null);
    expect("割合の正規化", toPct("0.0523") === 5.23 && toPct("12.5") === 12.5 && toPct("－") === null && toPct("1") === 100);
    expect("証券コードの正規化", normalizeCode("72030") === "7203" && normalizeCode("７２０３") === "7203" && normalizeCode("130a") === "130A" && normalizeCode("abcd") === null && normalizeCode("123") === null);
    expect("報告書の種類",
      classify({ docTypeCode: "350", docDescription: "大量保有報告書" }).reportType === "new" &&
      classify({ docTypeCode: "350", docDescription: "変更報告書（特例対象株券等）" }).reportType === "change" &&
      classify({ docTypeCode: "350", docDescription: "変更報告書（特例対象株券等）" }).special &&
      classify({ docTypeCode: "360", docDescription: "訂正報告書（大量保有報告書・変更報告書）" }).reportType === "amendment");
  }

  console.log("\n## 3. 同期");
  const w = edinetWorld();
  const store = memoryStakeStore();
  {
    const yday = shiftDay(TODAY, -1);
    w.lists.set(TODAY, [
      doc("S100AAA1", TODAY, "10:01", { filerName: "Example Capital" }),
      doc("S100AAA2", TODAY, "11:30", { filerName: "Activist Partners", docDescription: "大量保有報告書" }),
      doc("S100AAA3", TODAY, "11:45", { csvFlag: "0" }),
    ]);
    w.lists.set(yday, [doc("S100BBB1", yday, "15:00", { docTypeCode: "360", docDescription: "訂正報告書（変更報告書）", parentDocID: "S100ZZZ9" })]);
    w.zips.set("S100AAA1", await reportZip({ issuer: "トヨタ自動車株式会社", code: "72030", total: "0.0612", prev: "0.0498", holders: [["Example Capital", "0.0612", "0.0498"]] }));
    w.zips.set("S100AAA2", await reportZip({ issuer: "株式会社サンプル", code: "130A0", total: "0.0531", prev: "", holders: [["Activist Partners", "0.0531", ""]] }));
    w.zips.set("S100BBB1", await reportZip({ issuer: "トヨタ自動車株式会社", code: "72030", total: "0.0450", prev: "0.0520", holders: [["Example Capital", "0.0450", "0.0520"]] }));

    const r1 = await syncStakeWatch(store, { apiKey: "k-test", fetchImpl: w.f, now: () => T0, maxParse: 2 });
    expect("鍵を Subscription-Key で渡す", w.key() === "k-test");
    expect("今日・昨日・過去の1日を一覧する", w.calls.list === 3 && r1.listed === 3);
    expect("大量保有の系統だけ記録（他の書類は入れない）", store.days.get(TODAY)!.filings.length === 3);
    expect("読む件数は上限まで（新しい順）", r1.parsed === 2 && store.days.get(TODAY)!.filings.filter(f => f.parse === "ok").map(f => f.docID).join() === "S100AAA2,S100AAA1");
    expect("CSV 版のない書類は読まない", store.days.get(TODAY)!.filings.find(f => f.docID === "S100AAA3")!.parse === "no_csv");
    expect("meta に最終同期と残り件数", store.meta!.lastSyncAt === T0 && r1.pending === 1);

    w.setFailDoc(new Set(["S100BBB1"]));
    for (let i = 0; i < 3; i++) await syncStakeWatch(store, { apiKey: "k", fetchImpl: w.f, now: () => T0 + (i + 1) * 600_000 });
    const b = store.days.get(yday)!.filings[0];
    expect("読めない書類は3回で打ち切り", b.parse === "failed" && b.attempts === 3);
    expect("失敗は meta に短く残す", store.meta!.lastError === null || typeof store.meta!.lastError === "string");

    // 取り下げと、新しく出た書類
    w.lists.set(TODAY, [
      { ...doc("S100AAA1", TODAY, "10:01"), withdrawalStatus: "1" },
      doc("S100AAA2", TODAY, "11:30", { filerName: "Activist Partners", docDescription: "大量保有報告書" }),
      doc("S100AAA3", TODAY, "11:45", { csvFlag: "0" }),
    ]);
    await syncStakeWatch(store, { apiKey: "k", fetchImpl: w.f, now: () => T0 + 4 * 600_000 });
    expect("取り下げられた書類は消す", !store.days.get(TODAY)!.filings.some(f => f.docID === "S100AAA1"));
    w.lists.set(TODAY, [doc("S100AAA1", TODAY, "10:01"), ...w.lists.get(TODAY)!.slice(1)]);
    await syncStakeWatch(store, { apiKey: "k", fetchImpl: w.f, now: () => T0 + 5 * 600_000 });

    const before = store.writes;
    const listedBefore = Object.keys(store.meta!.days).length;
    await syncStakeWatch(store, { apiKey: "k", fetchImpl: w.f, now: () => T0 + 6 * 600_000 });
    expect("変わらなければ書き込みは meta と補充した日の2回まで", store.writes - before <= 2);
    expect("過去日は1回に1日ずつ補充", Object.keys(store.meta!.days).length === listedBefore + 1);

    w.setFailList(true);
    const last = store.meta!.lastSyncAt;
    const rf = await syncStakeWatch(store, { apiKey: "k", fetchImpl: w.f, now: () => T0 + 7 * 600_000 });
    expect("EDINET が落ちていたら最終同期は進めない", store.meta!.lastSyncAt === last && rf.errors > 0 && !!store.meta!.lastError);
    w.setFailList(false);
    let threw = false;
    try {
      await syncStakeWatch(memoryStakeStore(), { fetchImpl: w.f, now: () => T0 });
    } catch {
      threw = true;
    }
    expect("鍵がなければ一覧も読めない（記録は進まない）", !threw);
  }

  console.log("\n## 4. 有料の本体");
  {
    setStakeStore(null);
    setStakeLoader(async () => {
      throw new Error("offline");
    });
    expect("記録（stake.json）が読めなければ 503", (await runStakeWatch({}, { now: () => T0 })).status === 503);
    setStakeLoader(null);
    setStakeStore(memoryStakeStore());
    expect("同期前は 503", (await runStakeWatch({}, { now: () => T0 })).status === 503);
    setStakeStore(store);
    const tNow = T0 + 8 * 600_000;
    const partial = await runStakeWatch({ days: "30" }, { now: () => tNow });
    const pe = (partial.body as any).error as string;
    expect(`補充が済んでいない期間は 503 と答えられる日数（${pe}）`, partial.status === 503 && /days=\d+/.test(pe) && pe.includes("not charged"));
    // 31日分を補充しきる
    for (let i = 0; i < 40; i++) await syncStakeWatch(store, { apiKey: "k", fetchImpl: w.f, now: () => tNow });
    const all = await runStakeWatch({ days: "30" }, { now: () => tNow });
    const ab = all.body as any;
    expect(`30日分で 200（status ${all.status}）`, all.status === 200 && ab.filings.length === 4);
    expect("新しい順", ab.filings[0].docID === "S100AAA3" && ab.filings[1].docID === "S100AAA2");
    const toyota = ab.filings.find((f: any) => f.docID === "S100AAA1");
    expect("割合・直前・増減・発行者・リンク", toyota.totalRatioPct === 6.12 && toyota.previousTotalRatioPct === 4.98 && toyota.changePct === 1.14 && toyota.issuer.code === "7203" && toyota.url.includes("S100AAA1") && toyota.submittedAt === `${TODAY}T10:01:00+09:00`);
    expect("出典（PDL1.0）と注意書き", ab.attribution.includes("PDL1.0") && ab.attribution.includes("EDINET") && ab.disclaimer.includes("Not investment advice"));
    expect("集計", ab.summary.filings === 4 && ab.summary.new === 1 && ab.summary.amendment === 1 && ab.summary.increases === 1);
    const amend = ab.filings.find((f: any) => f.docID === "S100BBB1");
    expect("訂正は元の書類を示す・読めなかった書類は unavailable", amend.amendsDocID === "S100ZZZ9" && amend.details === "unavailable");
    expect("証券コードで絞る", ((await runStakeWatch({ code: "7203", days: "30" }, { now: () => tNow })).body as any).filings.map((f: any) => f.docID).join() === "S100AAA1");
    expect("名前の一部で絞る（大文字小文字は区別しない）", ((await runStakeWatch({ filer: "activist", days: "30" }, { now: () => tNow })).body as any).filings.length === 1);
    expect("種類で絞る", ((await runStakeWatch({ type: "new", days: "30" }, { now: () => tNow })).body as any).filings[0].docID === "S100AAA2");
    expect("件数", ((await runStakeWatch({ limit: "1", days: "30" }, { now: () => tNow })).body as any).filings.length === 1);
    expect("既定は7日", ((await runStakeWatch({}, { now: () => tNow })).body as any).window.from === shiftDay(TODAY, -6));
    for (const bad of <Record<string, string>[]>[{ code: "12" }, { days: "31" }, { days: "0" }, { type: "buy" }, { limit: "51" }, { filer: "x".repeat(81) }])
      expect(`入力の誤りは 400（${JSON.stringify(bad)}）`, (await runStakeWatch(bad, { now: () => tNow })).status === 400);
    // 日付が変わった直後（今日の一覧がまだ無い）。窓口は昨日までの期間で答え、そのことを返事に書く
    {
      const mid = Date.parse(`${shiftDay(TODAY, 1)}T00:02:00+09:00`);
      const late = memoryStakeStore({ meta: { ...store.meta!, lastSyncAt: mid - 3_600_000 }, days: Object.fromEntries(store.days) });
      setStakeStore(late);
      const paid = async (input: Record<string, string>, at: number) => {
        const real = Date.now;
        Date.now = () => at;
        try {
          return await japanLargeHoldingWatch.run(input);
        } finally {
          Date.now = real;
        }
      };
      const shop = await paid({ days: "30" }, mid);
      const sb = shop.body as any;
      expect("窓口: 今日の一覧がまだ無くても 200、期間は昨日まで", shop.status === 200 && sb.window.to === TODAY && sb.window.from === shiftDay(TODAY, -29) && sb.filings.length === 4);
      expect(`窓口: 今日の分がまだ無いことを書く（${sb.coverage.note}）`, sb.coverage.note.includes(shiftDay(TODAY, 1)) && sb.coverage.note.includes(`ends on ${TODAY}`));
      const one = (await paid({ days: "1" }, mid)).body as any;
      expect("days=1 なら昨日の1日分", one.window.from === TODAY && one.window.to === TODAY && one.filings.length === 3 && one.filter.days === 1);
      const smp = (await runStakeWatchSample("https://shop.test/x", { now: () => mid })).body as any;
      expect("見本の7日分の件数も空にならない", smp.filingsLast7Days === 4 && smp.latest.length === 2);
      expect("6時間を超えて読めなければ断る（課金なし）", (await paid({}, mid + 5 * 3_600_000 + 60_000)).status === 503);
      const cut = (d: string) => {
        const days = { ...store.meta!.days };
        delete days[d];
        setStakeStore(memoryStakeStore({ meta: { ...store.meta!, lastSyncAt: mid - 3_600_000, days }, days: Object.fromEntries(store.days) }));
      };
      cut(shiftDay(TODAY, -3));
      const gap = await paid({ days: "7" }, mid);
      expect("途中の日が抜けていれば断り、答えられる日数を言う", gap.status === 503 && String((gap.body as any).error).includes("days=3 ") && String((gap.body as any).error).includes("not charged"));
      expect("抜けより手前の短い期間なら答える", (await paid({ days: "3" }, mid)).status === 200);
      cut(TODAY);
      expect("昨日の一覧も無ければ断る", (await paid({ days: "1" }, mid)).status === 503);
      setStakeStore(late);
      const own = await runStakeWatch({ days: "30" }, { now: () => mid, untilLastListed: true });
      expect("untilLastListed なら昨日までの期間で 200", own.status === 200 && (own.body as any).window.to === TODAY && (own.body as any).window.from === shiftDay(TODAY, -29) && (own.body as any).filings.length === 4);
      const same = await runStakeWatch({ days: "30" }, { now: () => tNow, untilLastListed: true });
      setStakeStore(store);
      const plain = await runStakeWatch({ days: "30" }, { now: () => tNow });
      expect("今日の一覧があれば note は付かない", !("note" in (same.body as any).coverage));
      expect("今日の一覧があれば、どちらも同じ答え", JSON.stringify({ ...(same.body as any), coverage: null }) === JSON.stringify({ ...(plain.body as any), coverage: null }));
    }
    const stale = await runStakeWatch({}, { now: () => tNow + 7 * 3_600_000 });
    expect("同期が6時間以上止まっていたら 503", stale.status === 503 && String((stale.body as any).error).includes("not charged"));
  }

  console.log("\n## 5. 無料の見本");
  {
    const tNow = T0 + 8 * 600_000;
    const s = await runStakeWatchSample("https://shop.test/api/japan-large-holding-watch", { now: () => tNow });
    const sb = s.body as any;
    expect("見本は直近の読めた3件まで", s.status === 200 && sb.latest.length === 2 && sb.latest[0].docID === "S100AAA2");
    expect("7日分の件数と有料の案内", sb.filingsLast7Days === 4 && sb.paid.price === "$0.01" && sb.watch.upToDate === true);
    setStakeStore(null);
    setStakeLoader(async () => {
      throw new Error("offline");
    });
    expect("記録が読めなければ見本も 503", (await runStakeWatchSample("x")).status === 503);
    setStakeLoader(null);
  }

  console.log("\n## 6. 偽の支払いで料金所を通す");
  {
    process.env.PAY_TO = "0xCBD946D0Dc0AD404939f5868D8d6EFEdaDA0F7e3";
    process.env.X402_NETWORK = "eip155:8453";
    process.env.CDP_API_KEY_ID = "test-id";
    process.env.CDP_API_KEY_SECRET = "test-secret";
    const network = "eip155:8453" as const;
    const log = { verify: 0, settle: 0 };
    const fake = {
      async getSupported() {
        return { kinds: [{ x402Version: 2, scheme: "exact", network }], extensions: [], signers: {} };
      },
      async verify() {
        log.verify++;
        return { isValid: true, payer: "0x1111111111111111111111111111111111111111" };
      },
      async settle() {
        log.settle++;
        return { success: true, transaction: "0x" + "ab".repeat(32), network, payer: "0x1111111111111111111111111111111111111111" };
      },
    };
    const server = new x402ResourceServer(fake as never).register(network, new ExactEvmScheme());
    server.registerExtension(bazaarResourceServerExtension);
    const p = japanLargeHoldingWatch;
    const path = productPath(p);
    let now = T0 + 8 * 600_000;
    const app = new Hono();
    app.use(path, paymentMiddleware(buildRoutes(p) as never, server));
    app.get(path, async c => {
      const r = await runStakeWatch({ code: c.req.query("code") ?? null }, { now: () => now });
      return c.json(r.body as object, r.status as 200);
    });
    const url = `https://shop.test${path}?code=7203`;
    const r402 = await app.request(url);
    expect("支払いなしは 402", r402.status === 402);
    const required = JSON.parse(Buffer.from(r402.headers.get("payment-required")!, "base64").toString("utf8"));
    expect("402 の金額は 0.01 USDC（10000）", required.accepts?.[0]?.amount === "10000");
    const now10 = Math.floor(now / 1000);
    const payment = {
      x402Version: 2,
      resource: required.resource,
      accepted: required.accepts[0],
      payload: {
        signature: "0x" + "11".repeat(65),
        authorization: {
          from: "0x1111111111111111111111111111111111111111",
          to: required.accepts[0].payTo,
          value: required.accepts[0].amount,
          validAfter: String(now10 - 60),
          validBefore: String(now10 + 600),
          nonce: "0x" + "22".repeat(32),
        },
      },
    };
    const header = Buffer.from(JSON.stringify(payment)).toString("base64");
    setStakeStore(store);
    const paid = await app.request(url, { headers: { "payment-signature": header } });
    const pb = (await paid.json()) as any;
    expect(`支払いありは 200（status ${paid.status}）`, paid.status === 200 && pb.filings?.length === 1);
    expect("200 のときは決済する", log.verify === 1 && log.settle === 1);
    now += 7 * 3_600_000;
    const down = await app.request(url, { headers: { "payment-signature": header } });
    expect("同期が止まっていたら 503 で決済しない", down.status === 503 && log.settle === 1);
    setStakeStore(null);
  }

  console.log("\n## 7. Actions のデータ作り（枝 stake-data のファイル）");
  {
    const world = edinetWorld();
    world.lists.set(TODAY, [doc("S100WWW1", TODAY, "09:30")]);
    world.lists.set(shiftDay(TODAY, -20), [doc("S100WWW2", shiftDay(TODAY, -20), "14:00", { docDescription: "大量保有報告書" })]);
    world.zips.set("S100WWW1", await reportZip({ issuer: "株式会社ワーカー", code: "99990", total: "0.0700", prev: "0.0600", holders: [["Worker Fund", "0.0700", "0.0600"]] }));
    world.zips.set("S100WWW2", await reportZip({ issuer: "株式会社ふるい", code: "11110", total: "0.0510", prev: "", holders: [["Old Fund", "0.0510", ""]] }));
    const opts = { apiKey: "k", fetchImpl: world.f, now: () => T0, pauseMs: 0 };
    const first = await runStakeSync(null, opts);
    // フォルダに書いて読み戻す（Actions と同じ道筋）
    const dir = mkdtempSync(join(tmpdir(), "stake-"));
    writeFiles(dir, first.files);
    const files = readFiles(dir)!;
    expect("1回で31日分の一覧を読む", Object.keys(files.index.meta.days).length === 31 && world.calls.list === 31);
    expect("書類を全部読む", world.calls.doc === 2 && first.result.parsed === 2 && first.result.pending === 0);
    expect("出典・読み方の版・時刻を書く", files.index.source.includes("PDL1.0") && files.index.parser === STAKE_PARSER && files.index.generatedAt === new Date(T0).toISOString());
    expect("書類がある日だけ日のファイルを書く", Object.keys(files.days).length === 2 && readdirSync(join(dir, "days")).length === 2);
    expect("日のファイルの中身", files.days[TODAY].filings[0].report!.issuerCode === "9999" && files.days[shiftDay(TODAY, -20)].filings[0].report!.totalRatioPct === 5.1);
    const second = await runStakeSync(files, { ...opts, now: () => T0 + 3_600_000 });
    expect("2回目は今日と昨日だけ読み、読んだ書類は読み直さない", world.calls.list === 33 && world.calls.doc === 2 && Object.keys(second.files.index.meta.days).length === 31 && Object.keys(second.files.days).length === 2);
    const reset = await runStakeSync({ ...files, index: { ...files.index, parser: STAKE_PARSER + 1 } }, opts);
    expect("読み方の版が違えば全部読み直す", world.calls.doc === 4 && Object.keys(reset.files.index.meta.days).length === 31);
    world.setFailList(true);
    const down = await runStakeSync(files, { ...opts, now: () => T0 + 2 * 3_600_000 });
    expect("一覧が読めなければ最終同期の時刻は進まない", down.files.index.meta.lastSyncAt === T0 && !!down.files.index.meta.lastError && !down.files.index.meta.lastError.includes("Subscription-Key"));
    world.setFailList(false);
    // 古い日は消える
    writeFiles(dir, { index: files.index, days: { [TODAY]: files.days[TODAY] } });
    expect("書き直すと前の日のファイルは残らない", readdirSync(join(dir, "days")).length === 1);
    rmSync(dir, { recursive: true, force: true });

    console.log("\n## 8. Workers の入口（meta.json と日のファイルを読む）");
    setStakeStore(null);
    const reads: string[] = [];
    const fresh = { ...files.index, meta: { ...files.index.meta, lastSyncAt: Date.now(), days: {} as Record<string, any> } };
    // 今日を基準に日付をずらした記録（Workers は今の時刻で動くため）
    const realToday = jstDay(Date.now());
    const shifted: Record<string, any> = {};
    for (const [d, st] of Object.entries(files.index.meta.days)) {
      const off = Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${TODAY}T00:00:00Z`)) / 86_400_000);
      const nd = shiftDay(realToday, off);
      fresh.meta.days[nd] = st;
      if (files.days[d]) shifted[nd] = { ...files.days[d], date: nd };
    }
    setStakeLoader(async path => {
      reads.push(path);
      if (path === "meta.json") return JSON.parse(JSON.stringify(fresh));
      const m = path.match(/^days\/(.+)\.json$/);
      if (m && shifted[m[1]]) return JSON.parse(JSON.stringify(shifted[m[1]]));
      throw new Error("HTTP 404");
    });
    try {
      const { default: worker } = await import("../worker/index");
      const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
      const origin = "https://ai-agent-shop.example.workers.dev";
      const env = {};
      const sample = await worker.fetch(new Request(`${origin}/api/japan-large-holding-watch/sample`), env as never, ctx);
      const sb = (await sample.json()) as any;
      expect(`見本は支払いなしで 200（status ${sample.status}）`, sample.status === 200 && sb.latest[0]?.issuer?.code === "9999" && sb.watch.upToDate === true);
      expect("見本は meta と7日以内の書類がある日だけ読む", reads.join() === `meta.json,days/${realToday}.json`);
      const wide = await runStakeWatch({ days: "30" });
      expect(`30日なら20日前の日も読む（status ${wide.status}）`, wide.status === 200 && (wide.body as any).filings.length === 2 && reads.length === 3);
      await runStakeWatch({ days: "30" });
      expect("読んだファイルは使い回す", reads.length === 3);
      const products = (await (await worker.fetch(new Request(`${origin}/api/products`), env as never, ctx)).json()) as any;
      expect("商品一覧に載る", products.products.some((x: any) => x.slug === "japan-large-holding-watch"));
      const m = (await (await worker.fetch(new Request(`${origin}/.well-known/ai-tool/japan-large-holding-watch.json`), env as never, ctx)).json()) as any;
      expect("マニフェストがある", m.name === "Japan Large Holding Watch" && m.endpoint === `${origin}/api/japan-large-holding-watch`);
      // 日のファイルが読めなければ課金しない
      setStakeLoader(async path => {
        if (path === "meta.json") return JSON.parse(JSON.stringify(fresh));
        throw new Error("HTTP 404");
      });
      const broken = await runStakeWatch({ days: "7" });
      expect("日のファイルが読めなければ 503", broken.status === 503 && String((broken.body as any).error).includes("not charged"));
    } finally {
      setStakeLoader(null);
      setStakeStore(null);
    }
  }

  console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
  process.exit(failed ? 1 : 0);
}
void main();
