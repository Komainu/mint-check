/**
 * Japan Stock Screener のテスト: npx tsx scripts/screen-test.ts
 * 外には接続しない。会社の数字は fin-data（11号）と同じ形で作った見本（会社名・番号は架空）。
 */
import type { CompanyFinancials, FiscalYear } from "../lib/products/japan-company-financials/parse";
import {
  buildRecord,
  decode,
  dividendIncreaseYears,
  encode,
  NUMBER_FIELDS,
  NUM_COLUMNS,
  normStandard,
  parseWhere,
  pct,
  revenueCagr,
  screen,
  SECTOR_EN,
  toRecord,
  type ScreenRecord,
} from "../lib/products/japan-stock-screener/screen";
import { japanStockScreener, runScreener, runScreenerSample, setScreenLoader } from "../lib/products/japan-stock-screener/product";
import { buildScreen, parseSectors } from "./screen-sync";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};

const fy = (periodEnd: string, v: Record<string, number | null>, o: Partial<FiscalYear> = {}): FiscalYear => ({
  periodEnd,
  basis: "consolidated",
  standard: "Japan GAAP",
  values: v,
  ...o,
});
const co = (e: string, sec: string, name: string, annual: FiscalYear[], extra: Partial<CompanyFinancials> = {}): CompanyFinancials => ({
  edinetCode: e,
  secCode: sec,
  name,
  nameEn: null,
  accountingStandard: "Japan GAAP",
  annual,
  annualSource: null,
  interim: null,
  growth: { revenuePct: null, netIncomePct: null },
  updatedAt: "2026-12-23T00:00:00.000Z",
  ...extra,
});

// 1. 計算
expect("pct: 100→110 は 10", pct(110, 100) === 10);
expect("pct: 前が0以下・空なら null", pct(10, 0) === null && pct(10, -5) === null && pct(null, 5) === null);

const a1 = co(
  "E10001",
  "1001",
  "架空電機株式会社",
  [
    fy("2022-03-31", {
      revenue: 1000,
      operatingIncome: 100,
      netIncome: 60,
      dividendPerShare: 20,
      operatingCashFlow: 90,
      investingCashFlow: -30,
    }),
    fy("2023-03-31", {
      revenue: 1100,
      operatingIncome: 120,
      netIncome: 70,
      dividendPerShare: 22,
    }),
    fy("2024-03-31", {
      revenue: 1210,
      operatingIncome: 130,
      netIncome: 80,
      dividendPerShare: 25,
    }),
    fy("2025-03-31", {
      revenue: 1331,
      operatingIncome: 140,
      netIncome: 90,
      dividendPerShare: 25,
    }),
    fy("2026-03-31", {
      revenue: 1464.1,
      operatingIncome: 150,
      netIncome: 99,
      dividendPerShare: 30,
      roe: 12.5,
      equityRatio: 55,
      per: 14.2,
      operatingCashFlow: 200,
      investingCashFlow: -50,
    }),
  ],
  {
    nameEn: "KAKU DENKI CO.,LTD.",
    interim: {
      periodEnd: "2026-09-30",
      current: { revenue: 800, netIncome: 50 },
      priorYearSame: { revenue: 700, netIncome: 40 },
      basis: "consolidated",
      docId: "S1",
      submittedAt: "2026-11-10 15:00",
    },
  },
);
const r1 = buildRecord(a1, "電気機器")!;
expect("最新期の数字", r1.periodEnd === "2026-03-31" && r1.revenue === 1464.1 && r1.roe === 12.5 && r1.per === 14.2);
expect("業種の英語名", r1.sector === "電気機器" && r1.sectorEn === "Electric Appliances");
expect("売上の前期比 10%", r1.revenueGrowth === 10);
expect("純利益の前期比 10%", r1.netIncomeGrowth === 10);
expect("営業利益率 10.2%", r1.operatingMargin === 10.2);
expect("フリーキャッシュフロー 150", r1.freeCashFlow === 150);
expect("連続増配は 1年（25→25 で止まる）", r1.dividendIncreaseYears === 1);
expect("増配率 20%", r1.dividendGrowth === 20);
expect("売上の年平均成長率 10%", r1.revenueCagr === 10);
expect("期の数 5", r1.years === 5);
expect("半期の前年同期比（売上 14.3%・純利益 25%）", r1.halfRevenueGrowth === 14.3 && r1.halfNetIncomeGrowth === 25 && r1.halfPeriodEnd === "2026-09-30");

// 決算期の変更（期末の間が1年でない）と、連結→単体の切り替えでは比べない
const a2 = co("E10002", "1002", "架空商事株式会社", [
  fy("2024-03-31", { revenue: 500, netIncome: 10, dividendPerShare: 5 }),
  fy("2025-03-31", { revenue: 600, netIncome: 12, dividendPerShare: 6 }),
  fy("2025-12-31", { revenue: 450, netIncome: 9, dividendPerShare: 7 }),
]);
const r2 = buildRecord(a2, "卸売業")!;
expect("決算期の変更: 前期比・増配率・連続増配を出さない", r2.revenueGrowth === null && r2.dividendGrowth === null && r2.dividendIncreaseYears === 0);
expect("決算期の変更: 年平均成長率も出さない", r2.revenueCagr === null);
const a3 = co("E10003", "1003", "架空化学株式会社", [
  fy("2025-03-31", { revenue: 500, netIncome: 10 }, { basis: "non_consolidated" }),
  fy("2026-03-31", { revenue: 900, netIncome: 30 }),
]);
expect("単体→連結: 前期比を出さない", buildRecord(a3, null)!.revenueGrowth === null);
expect("通期のない会社は行を作らない", buildRecord(co("E10009", "1009", "架空", []), null) === null);
expect(
  "通期より古い半期は使わない",
  buildRecord(
    co("E10004", "1004", "架空", [fy("2026-03-31", { revenue: 1 })], {
      interim: {
        periodEnd: "2025-09-30",
        current: { revenue: 1 },
        priorYearSame: { revenue: 1 },
        basis: "consolidated",
        docId: "S",
        submittedAt: "",
      },
    }),
    null,
  )!.halfPeriodEnd === null,
);
expect("dividendIncreaseYears: 配当が空なら null", dividendIncreaseYears([fy("2026-03-31", { dividendPerShare: null })]) === null);
expect("revenueCagr: 2期では出さない", revenueCagr(a3.annual.slice(0, 1)) === null);

// 2. where の読み方
const w = parseWhere("roe>=10, equityRatio>40;per<=15,periodEnd>=2026-03-31");
expect("where: 4つ読める", w.ok && w.conds.length === 4 && w.conds[1].op === ">" && w.conds[3].value === "2026-03-31");
expect("where: 知らない項目は誤り", !parseWhere("foo>=1").ok);
expect("where: 数でない値は誤り", !parseWhere("roe>=abc").ok);
expect("where: periodEnd は日付", !parseWhere("periodEnd>=2026").ok);
expect("where: 13個以上は誤り", !parseWhere(Array(13).fill("roe>=1").join(",")).ok);
expect(
  "where: 空は条件なし",
  (() => {
    const p = parseWhere("");
    return p.ok && p.conds.length === 0;
  })(),
);
expect(
  "会計基準の呼び方",
  normStandard("JGAAP") === "Japan GAAP" && normStandard("us-gaap") === "US GAAP" && normStandard("ifrs") === "IFRS" && normStandard("x") === null,
);

// 3. 保存の形（往復）
const recs = [r1, r2, buildRecord(a3, null)!].map(r => r as ScreenRecord);
const enc = encode(recs, {
  version: 1,
  generatedAt: "2026-12-24T00:00:00.000Z",
  finUpdatedAt: "2026-12-23T23:00:00.000Z",
  source: "EDINET",
});
expect("bin の大きさ = 社数×列×8", enc.bin.byteLength === 3 * NUM_COLUMNS.length * 8);
const ab = enc.bin.buffer.slice(enc.bin.byteOffset, enc.bin.byteOffset + enc.bin.byteLength) as ArrayBuffer;
const t = decode(enc.meta, ab, enc.tsv);
const back = toRecord(t, 0);
expect("往復で同じ値（1社目）", JSON.stringify(back) === JSON.stringify(r1));
expect("往復で null は null", toRecord(t, 2).sector === null && toRecord(t, 2).dividendIncreaseYears === null);
let threw = false;
try {
  decode({ ...enc.meta, count: 4 }, ab, enc.tsv);
} catch {
  threw = true;
}
expect("件数が合わなければ読まない（3つのファイルの食い違い）", threw);

// 4. 絞り込み
const cw = (x: string) => {
  const p = parseWhere(x);
  if (!p.ok) throw new Error(p.error);
  return p.conds;
};
const q = (o: Partial<Parameters<typeof screen>[1]>) => screen(t, { conds: [], sort: "revenue", order: "desc", ...o }).map(i => toRecord(t, i).secCode);
expect("条件なしは売上の大きい順", q({}).join() === "1001,1003,1002");
expect("roe>=10 は1社", q({ conds: cw("roe>=10") }).join() === "1001");
expect("値がない会社は条件に合わない", q({ conds: cw("roe<=100") }).length === 1);
expect("業種（日本語の一部）", q({ sector: "電気" }).join() === "1001");
expect("業種（英語）", q({ sector: "wholesale" }).join() === "1002");
expect("会計基準", q({ standard: "Japan GAAP" }).length === 3 && q({ standard: "IFRS" }).length === 0);
expect("社名（日本語）", q({ q: "商事" }).join() === "1002");
expect("社名（英語、Co., Ltd. を除く）", q({ q: "kaku denki co" }).join() === "1001");
expect(
  "periodEnd の条件",
  q({
    conds: cw("periodEnd<2026-01-01"),
  }).join() === "1002",
);
expect("並べ方: 値がない会社は最後", q({ sort: "roe", order: "asc" })[0] === "1001");

async function main() {
  // 5. 窓口（runScreener）
  const NOW = Date.parse("2026-12-24T01:00:00Z");
  setScreenLoader(async () => t);
  const ok = await runScreener({ where: "revenue>=100", sort: "revenue", limit: "2" }, NOW);
  const ob = ok.body as {
    count: number;
    total: number;
    truncated: boolean;
    companies: ScreenRecord[];
    disclaimer: string;
  };
  expect("200・件数・続きあり", ok.status === 200 && ob.count === 2 && ob.total === 3 && ob.truncated && ob.companies[0].secCode === "1001");
  expect("但し書きに投資助言でない旨", ob.disclaimer.includes("Not investment advice"));
  const off = await runScreener({ offset: "2" }, NOW);
  expect("offset で3社目", off.status === 200 && (off.body as { companies: ScreenRecord[] }).companies[0].secCode === "1002");
  const none = await runScreener({ where: "roe>=99" }, NOW);
  expect("合う会社がなければ 404 で課金なし", none.status === 404 && String((none.body as { error: string }).error).includes("not charged"));
  const bad = await Promise.all([
    runScreener({ where: "foo>1" }, NOW),
    runScreener({ sort: "name" }, NOW),
    runScreener({ order: "up" }, NOW),
    runScreener({ standard: "xx" }, NOW),
    runScreener({ limit: "1000" }, NOW),
    runScreener({ q: "a" }, NOW),
  ]);
  expect(
    "入力の誤りは 400 で課金なし（6種）",
    bad.every(r => r.status === 400 && String((r.body as { error: string }).error).includes("not charged")),
  );
  expect("JGAAP で絞れる", (await runScreener({ standard: "JGAAP" }, NOW)).status === 200);
  expect("古いデータは 503", (await runScreener({}, Date.parse("2026-12-25T01:00:00Z"))).status === 503);
  setScreenLoader(async () => {
    throw new Error("down");
  });
  expect("読めなければ 502", (await runScreener({}, NOW)).status === 502);
  setScreenLoader(async () => t);
  const smp = await runScreenerSample("https://example.test/api/japan-stock-screener", NOW);
  const sb = smp.body as {
    coverage: number;
    companiesBySector: Record<string, number>;
    example: { top3: unknown[] };
    fullData: { price: string };
  };
  expect("見本: 社数・業種ごとの数・価格", smp.status === 200 && sb.coverage === 3 && sb.companiesBySector["電気機器"] === 1 && sb.fullData.price === "$0.01");
  expect(
    "見本: 上位は3社まで、名前と ROE だけ",
    sb.example.top3.length <= 3 && sb.example.top3.every(x => Object.keys(x as object).join() === "code,name,periodEnd,roe"),
  );

  // 6. データ作り
  const csv = [
    "ダウンロード実行日,2026年12月24日現在,件数,3件",
    "ＥＤＩＮＥＴコード,提出者種別,上場区分,連結の有無,資本金,決算日,提出者名,提出者名（英字）,提出者名（ヨミ）,所在地,提出者業種,証券コード,提出者法人番号",
    "E10001,内国法人・組合,上場,有,100,3月31日,架空電機株式会社,KAKU DENKI,カクウデンキ,東京都,電気機器,10010,1",
    "E10002,内国法人・組合,上場,有,100,3月31日,架空商事株式会社,KAKU,カクウ,東京都,卸売業,10020,1",
    "E20001,内国法人・組合,非上場,無,100,3月31日,架空投資,,カクウ,東京都,その他金融業,,1",
  ].join("\n");
  const sectors = parseSectors(csv);
  expect("コード一覧: 証券コードのある会社だけ業種を読む", sectors.E10001 === "電気機器" && sectors.E10002 === "卸売業" && !("E20001" in sectors));
  const store: Record<string, CompanyFinancials> = {
    E10001: a1,
    E10002: a2,
    E10003: a3,
  };
  const built = buildScreen(
    {
      generatedAt: "2026-12-23T23:00:00.000Z",
      companies: [["E10002"], ["E10001"], ["E10003"], ["E10099"]],
    },
    e => store[e] ?? null,
    sectors,
    NOW,
  );
  expect(
    "全社まとめ: 3社、証券コード順、業種つき",
    built.meta.count === 3 && built.tsv.split("\n")[0].startsWith("E10001\t1001") && built.meta.sectors.join() === "卸売業,電気機器",
  );
  expect("全社まとめ: 元の更新時刻を残す", built.meta.finUpdatedAt === "2026-12-23T23:00:00.000Z");
  expect("東証33業種の英語名がそろう", Object.keys(SECTOR_EN).length >= 33);

  // 7. 商品の決まり
  expect("説明は500文字以内", japanStockScreener.description.length <= 500);
  expect("タグは5つ以内・32文字以内", japanStockScreener.tags.length <= 5 && japanStockScreener.tags.every(x => x.length <= 32));
  expect("表示名は ASCII・32文字以内", /^[\x20-\x7e]{1,32}$/.test(japanStockScreener.serviceName));
  expect("価格は $0.01", japanStockScreener.price() === "$0.01");
  expect("入力の項目", Object.keys(japanStockScreener.bazaar.inputSchema.properties).join() === "where,sector,standard,q,sort,order,limit,offset");
  expect("説明に28項目", japanStockScreener.description.includes(`${NUMBER_FIELDS.length} figures`));

  if (failed) {
    console.log(`\n${failed} 件失敗`);
    process.exit(1);
  }
  console.log("\nすべて通過");
}
main().catch(e => {
  console.error(e);
  process.exit(1);
});
