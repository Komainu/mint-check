# AIエージェントの店（x402）— 作業の決まり

Base で x402 の有料 API（オンチェーンの点検）を売る店のリポジトリ。運営者は Tarou（日本語）。記録の正本は Notion の「AIエージェントの店（x402）」ページと「司令部」。返事・コメント・コミットの説明は日本語で書く。

## 何があるか

- `lib/products/` 商品（Mint Check・x402 Seller Check・Tokenized Stock Check・Hyperliquid Funding Radar・Base Token Check・Japan IPO Facts・Japan Large Holding Watch・Japan Tender Offer Watch・Japan Share Buyback Watch・Japan Corporate Event Watch・Japan Company Financials・Japan Equity Offering Watch・Japan Company Dossier・Japan Shareholder Map・Japan Filing Feed・Japan Stock Screener・US IPO Pipeline）。商品を足すときは `npm run new-product`
- `lib/shop/` 料金所・売上記録（Notion へ自動で1行）・照会対象の記録・発見用ファイル（`/SKILL.md`・`/llms.txt`・`/openapi.json`・`/.well-known/x402`）
- `worker/index.ts` 本番の入口（Cloudflare Workers、https://mint-check.xakahiro.workers.dev ）。Hyperliquid Funding Radar の新規上場の記録は KV（`HL_RADAR`）と5分ごとの定期実行（`scheduled`）で持つ。402 の回数（店に来たが払わなかった回数）は Durable Object（`VISIT_STATS`、`worker/visit-stats-do.ts`）に数だけ持ち、`/api/ops/visit-stats`（鍵なし、数だけ。2026-12-20 Tarou 決定）で読む。`app/` は旧 Vercel 版で同じ `lib/` を使う
- Japan IPO Facts のデータは GitHub Actions（`.github/workflows/ipo-data.yml`、1時間ごと、Secrets の `EDINET_API_KEY`）が EDINET API から作り、枝 `ipo-data` の `ipo.json` に置く。店はそれを読むだけ（Workers の CPU 制限のため）。評価の印は付けない（投資助言にしない）
- Japan Tender Offer Watch も同じ作り（`.github/workflows/tob-data.yml`、枝 `tob-data` の `tob.json`）。他社株の公開買付けと自社株の公開買付け（kind で区別、自社株は「自社>自社」の組）。無料の見本は `/api/japan-tender-offer-watch/sample`。「応募すべきか」は言わない
- Japan Share Buyback Watch（自己株券買付状況報告書、毎月）も同じ作り（`.github/workflows/buyback-data.yml`、`scripts/buyback-sync.ts`）。枝 `buyback-data` に `state.json`（同期の記録）・`index.json`（一覧）・`c/<EDINETコード>.json`（会社ごと）を置く。表の数字が続けて書かれる（「2,319,0009,999,923,200」）ので、株数と金額は1株の値段がもっともらしい分け方で読む。読み方を変えたら `PARSER` を上げると全部読み直す。無料の見本は `/api/japan-share-buyback-watch/sample`。「買うべきか」は言わない
- Japan Corporate Event Watch も同じ作り（`.github/workflows/event-data.yml`、枝 `event-data` の `events.json`、直近31日）。国内の会社の臨時報告書だけ。出来事の種類は報告内容の要素名で決める。良い悪いは言わない
- Japan Company Financials も同じ作り（`.github/workflows/fin-data.yml`、`scripts/fin-sync.ts`）。上場会社の有価証券報告書・半期報告書の「主要な経営指標等の推移」から最大5期分。枝 `fin-data` に `state.json`・`index.json`（[EDINET, 証券コード, 社名, 英語名]）・`c/<EDINETコード>.json`。初回は約400日分の一覧を読み、1回450通ずつ新しい順に読む（全社そろうまで十数回）。割安・割高は言わない。期ごとに連結か単体かを1つに決め、指標ごとに混ぜない（1株配当・配当性向・発行済株式数だけ提出会社の値）。IFRS の `EquityToAssetRatioIFRS…` は比率ではなく1株当たり親会社所有者帰属持分（比率は `RatioOfOwnersEquityToGrossAssetsIFRS…`）。会社独自の `…KeyFinancialData` も読む（2026-12-22 原本で確認）。日本基準の主要な経営指標には営業利益がないので、ない期は同じ期・同じ基準の損益計算書（`jppfs_cor:OperatingIncome`・`jpigp_cor:OperatingProfitLossIFRS`）で補う（当期・前期だけ、2026-12-24）。一部の書類だけ読み直すときは `PARSER` を上げず、`FIXES` に名前を足す（次の回で一度だけ `applyFixes` が動く）
- Japan Equity Offering Watch も同じ作り（`.github/workflows/offer-data.yml`、`scripts/offer-sync.ts`、枝 `offer-data` の `offers.json`、直近180日）。上場会社の有価証券届出書と訂正（新株・自己株式の処分・新株予約権）。表の数字が続けて書かれるので「総額＝諸費用＋手取」「資本組入額は払込額の半分以上」で分ける。割当先の個人は名前を出さず "individual"。良い悪いは言わない
- Japan Company Dossier（13号）は上の日本の商品7つのまとめ。`.github/workflows/dossier-data.yml`（1時間ごと、EDINET の鍵は不要）が `scripts/dossier-sync.ts` で各商品のデータ用の枝を読み、各商品の本体（`runFinancials` など）をそのまま会社ごとに呼んで、枝 `dossier-data` に `index.json`（[EDINET, 証券コード, 社名, 英語名, 出来事のある区分の数]）・`c/<EDINETコード>.json` を置く。各商品の読み方を変えると、次の回からまとめにも入る。元データが半分以上の会社で読めない区分があれば書かずに止まる。日付が変わった直後は今日の大量保有の一覧が EDINET にまだ無いので、昨日までの30日で作る（`untilLastListed`、2026-12-26）。良い悪いは言わない
- Japan Shareholder Map（14号）も同じ作り（`.github/workflows/holder-data.yml`、`scripts/holder-sync.ts`、枝 `holder-data` に `state.json`・`index.json`・`c/<EDINETコード>.json`）。有価証券報告書の大株主・所有者別状況・自己株式・政策保有株式と、銘柄名を社名と突き合わせた heldBy（誰に政策保有されているか）。1回に最大10社。大株主の個人は "individual"。良い悪いは言わない
- Japan Filing Feed（15号）も同じ作り（`.github/workflows/filing-data.yml`、`scripts/filing-sync.ts`、枝 `filing-data` に `meta.json`・`days/<日付>.json`・`c/<EDINETコード>.json`・`companies.json`）。EDINET の書類一覧（documents.json）だけを読み、書類の中身は読まない。上場会社が提出者か対象の会社（issuer・subject）の書類だけ、投資信託は外す。初回31日、以後は直近3日の一覧を毎回読み直す。`since` で前回より後だけ、何もなければ 404（課金なし）。良い悪いは言わない
- Japan Stock Screener（16号）は11号の枝 `fin-data` のまとめ。`.github/workflows/screen-data.yml`（1時間ごと、EDINET の鍵は不要）が `scripts/screen-sync.ts` で全社の最新の通期1行と計算（前期比・連続増配・半期の前年同期比など）を作り、枝 `screen-data` に `screen.json`（説明）・`screen.bin`（数字、Float64 の列ごとの並び）・`screen.tsv`（社名）を置く。大きな JSON にしないのは Workers の CPU 制限のため。前期比は同じ基準・同じ会計基準で期末の間が1年のときだけ。1株配当は分割の調整をしない。割安・割高は言わない
- US IPO Pipeline（17号）は SEC EDGAR から作る（`.github/workflows/us-ipo-data.yml`、`scripts/us-ipo-sync.ts`、枝 `us-ipo-data` に `meta.json`・`deals.json`・`c/<CIK>.json`・`state.json`）。登録番号（333-）ごとに1件。S-1・F-1 は売出し・追加の公募・投資商品にも使われるので、届出の前から開示している会社と、表紙が新規公開でないものは外す。段階は提出の一覧で決め、仮条件・公開価格・株数などは目論見書の表紙から読む。読み方が割れたら null。値決めは 424B4・424B1 だけ（424B3 は売出しに使われる）。取り下げは RW（RW WD で取り消し、AW は訂正の取り下げなので見ない）。SEC の決まりで User-Agent に名前と連絡先が要る（Secrets の `SEC_USER_AGENT`、コード・ログに書かない）、取得は1秒5回まで。読み方を変えたら `PARSER` を上げる。上場日の予想・良い悪いは言わない
- Japan Large Holding Watch（大量保有報告書）のデータも同じ作り: GitHub Actions（`.github/workflows/stake-data.yml`、1時間ごと、同じ Secrets の `EDINET_API_KEY`）が `scripts/stake-sync.ts` で書類一覧と CSV を読み、枝 `stake-data` の `stake.json` に置く。店はそれを読むだけ。データは PDL1.0 で、出典と加工の表示を返事に入れる
- `packages/x402-precheck/` 無料の部品（npm `x402-precheck`）
- `packages/x402-precheck-mcp/` MCP サーバー（npm `@sankaku1128/x402-precheck-mcp`、公式 MCP Registry `io.github.Komainu/x402-precheck-mcp`）。名前は頭の `@sankaku1128/` まで必ず書く

## 公開のしくみ（大事）

- **main に入ったものは自動で本番に出る**: Cloudflare Workers と Vercel（店）、npm（`packages/` の版が上がっていれば GitHub Actions が公開）、MCP Registry（`server.json` が変わったら）
- だから main への取り込みは、必ず Tarou の「公開して」のあと。作業は枝で行い、Tarou に変更点とテスト結果を見せてから
- 版を上げる場所: 店は `package.json`（と `package-lock.json` の先頭2か所）。MCP は `packages/x402-precheck-mcp/package.json`・`server.json`（2か所）・`src/core.ts` の `VERSION`

## 変えてはいけないもの（変えるなら Tarou に確認）

- 価格、402 の説明文、マニフェスト（変えると OpenSea のツール登録のハッシュが合わなくなる）、受取アドレス `PAY_TO`
- MCP の支払い上限の既定値（1回 0.05 ドル・合計 1 ドル）

## 秘密の値

- CDP の鍵・Alchemy の鍵入り URL・Notion のトークンは Cloudflare / Vercel の Secret にだけ置く。コード・コミット・チャット・ログに書かない
- `.env` と `.env.local` はコミットしない（`.env.example` だけ）
- 過去に鍵が画面に写って作り直したことがある。スクリーンショットにも注意

## テスト

- `npm test`（全部）。終了コードで合否を見る（途中で「すべて通過」と出る試験がある）
- MCP の型検査: `npx tsc --noEmit -p packages/x402-precheck-mcp/tsconfig.json`
- ルートの型検査 `npx tsc --noEmit` と本番の組み立て `npx next build` も通ること。**Cloudflare と Vercel は `next build` の型検査で失敗すると公開されない**（2026-12-06〜12-10 はこれで公開が止まっていた）。`packages/` はルートの型検査から外し、各パッケージの tsconfig で検査する

## お金と外への発信

- 試し買い・送金・署名・掲載の申し込み・Slack や X への投稿は、内容と総額を示して Tarou の承認を得てから
- 売上記録の「区分」: 外部客／巡回／運営者。外部客でも、30日で数百の売り手に少額を払うウォレットは巡回とみなす（巡回の一覧は `lib/shop/sales-log.ts` の `CRAWLER_FULL`）
