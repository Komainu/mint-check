# AIエージェントの店（x402）v0.34.3

x402で情報を1回ごとに売る店です。商品ごとに有料APIを持ち、料金所・カタログ（Bazaar）登録・OpenSea（ERC-8257）のマニフェストは店の共通部分が受け持ちます。
企画・成績・判断の記録は Notion の「AIエージェントの店（x402）」にあります。

## Base USDC Reconcile（19号）

x402 の決済中に応答が途切れ、取引番号が手元にないときに使います。Base のネイティブ USDC の送金記録を、受取先・正確な金額・おおよその時刻から探します。買い手と販売者の両方が使えます。

- [日本語の無料デモ](https://mint-check.xakahiro.workers.dev/api/base-usdc-reconcile/demo?lang=ja) · [English demo](https://mint-check.xakahiro.workers.dev/api/base-usdc-reconcile/demo) · [固定JSON](https://mint-check.xakahiro.workers.dev/api/base-usdc-reconcile/sample)。デモ・見本は無料で、外部APIを呼びません。
- 2026年12月30日 23:46:14 JST を中心とする実例では、同じ送金元から同じ受取先に 0.002 USDC が前後5分で90件、前後30秒で5件、前後5秒で1件ありました。検索後の絞り込み、CSV保存、問い合わせ文の作成は端末内で行います。実例と実際の注文の対応は不明です。
- **候補1件でも、注文の決済や納品は未確認です。** 0件も未払いを証明しません。リレイヤーのアドレスと USDC の送金元は異なる場合があります。元の注文番号・販売者の記録と照合してください。

### 呼び出しの例

GET と POST に対応します。検索条件をURLに残さないため、JSON の POST を推奨します。次は開発環境での見積もり専用の例です。支払い設定の入った環境では HTTP 402 が返ります。支払いの署名は付けません。

```bash
curl -i -H 'Content-Type: application/json' -d '{"recipient":"0x9fb365e4e9385e2a39febad70368267e6f571d9a","amountUsdc":"0.002","at":"2026-12-30T14:46:14Z","sender":"0x8000dce4a82e68053326c1f2853d00081084efeb","radiusSec":"5"}' http://localhost:3000/api/base-usdc-reconcile
```

`recipient` は受取先、`amountUsdc` は小数6桁までの正の文字列、`at` は UTC 秒単位。`sender` と `radiusSec` は任意です。時間幅は前後1〜300秒、既定は30秒。開始を含み、終了を含みません。検索開始は 2026-11-06 00:00 UTC 以降です。発行・自己送金は対象外です。

| 応答 | 内容 | 店が行う決済 |
|---|---|---|
| 200 | 1〜100件、時差順。取引番号、ログ番号、送金元、ブロック、BaseScan リンクを含む | 1回 0.001 USDC |
| 400 / 402 | 入力不正 / 未署名の見積もり | なし |
| 404 NO_MATCH | 範囲内に候補なし | なし |
| 409 WINDOW_NOT_READY | 終了境界が safe に入るまで待つ | なし |
| 422 TOO_MANY | 送金元を指定するか範囲を縮小 | なし |
| 502 RPC_UNAVAILABLE | 参照先の障害やデータ不整合 | なし |

検索には事前に x402 の承認が必要です。署名後に通信が途切れた場合や決済仲介側の応答が不明な場合は、上のアプリ固有エラーと区別し、再署名の前に決済を別途確認してください。`count` は送金ログ数、`transactionCount` は重複を除く取引数です。1つの取引に複数のログが含まれることがあります。照合条件を店の売上記録には残しません。ノード側には検索するブロック範囲と対象アドレスを送ります。

### 公開前後の確認

- Workers の `/api/health?check=base-usdc-reconcile` は固定の10分間を本番と同じ処理で読み、90件すべての取引番号・ブロック・ログ番号・送金元・時刻と時差を検証します。検索条件を指定できません。成功・失敗とも同じインスタンス内で15分間共有し、確認時刻を返します。決済の確認は含みません。

- `npm test` は決済仲介とデータ取得を模擬します。`node --import tsx scripts/reconcile-smoke.ts` は指定した RPC から実例を再取得し、全候補を照合します。秘密鍵は不要です。公開前に本番用の接続先でも実行してください。
- 19号は `USDC_RECONCILE_RPC_URL` があれば優先し、なければ店の `BASE_RPC_URL`、どちらもなければ Base の公開 RPC を使います。1回の検索で送信先を変えません。前後のブロック時刻と safe を確認し、最大3,000ブロックの eth_getLogs で照合します。Alchemy がブロック範囲の制限を返した場合は、同じ接続先で alchemy_getAssetTransfers を使い、USDCの最小単位とログ番号を検査します。続きのページがある、1,000件以上、応答1.5 MB超の場合は、不完全な候補を返さず範囲の縮小を求めます。
- 200msブロック期の基準ブロックから秒を計算し、両端とその外側の時刻を検証します。異常時は候補なしにしません。ノードの応答を使うため、独立した完全性証明は提供しません。

## Base Token Watch（18号候補）

Base の ERC-20 を定期的に調べるエージェント向けです。権限の詳細を調べるときは Base Token Check、前回からの変化を調べるときは Base Token Watch を使います。

- [無料デモ](https://mint-check.xakahiro.workers.dev/api/base-token-watch/demo?lang=ja&ref=github) · [English demo](https://mint-check.xakahiro.workers.dev/api/base-token-watch/demo?ref=github) · [USDCの固定見本（JSON）](https://mint-check.xakahiro.workers.dev/api/base-token-watch/sample?ref=github) は本番反映後のURLです。開発中は `npm run dev` で同じパスをローカルで開けます。
- デモは支払いもウォレット接続も不要です。2026年12月29〜30日のBase上のUSDCの実例では、発行量が約0.117%減りました。再照会で1%以上の変化を指定した場合は無料、0.1%以上なら課金対象です。試したいトークンのアドレスを入力すると、見積もり用コマンドだけを端末内で作り直します。

### 料金と手順

| 入力と結果 | 返す内容 | 決済 |
|---|---|---|
| 初回（`sinceBlock` なし） | 変化がなくても、safe ブロックと432,000ブロック前の比較結果 | 0.005 USDC |
| 再照会（`sinceBlock` あり）で条件に一致 | 変更点、比較した値、次回の基準 | 0.005 USDC |
| 再照会で該当なし | 404 `NO_MATCH` と元の基準 | 0 |
| 入力不備、基準の相違、読取不能、上流障害 | 400 / 409 / 422 / 502 | 0 |

1. 支払いを伴わない見積もりは次のコマンドで取得します（HTTP 402）。

```bash
curl -i 'https://mint-check.xakahiro.workers.dev/api/base-token-watch?address=0x833589fcd6edb6e08f4c7c32d4f71b54bda02913&supplyBps=100&ref=github'
```

2. 実際の照会には、毎回 x402 対応クライアントで支払いの承認が必要です。支払い先と金額を確認してください。以下は承認処理を行う fetch を引数で受け取る例です。初回の input には `{address, supplyBps: "100", ref: "github"}` を渡します。
3. 回答の `next` をトークン別に保存し、次からはそのオブジェクトをそのまま input に渡します。**基準を省略すると再び初回料金がかかります。** 404 `NO_MATCH` は正常な結果です。基準を動かさず、小さな変化が積み上がったときに検出します。

```js
async function checkToken(fetchWithPayment, input) {
  const response = await fetchWithPayment("https://mint-check.xakahiro.workers.dev/api/base-token-watch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const report = await response.json();
  if (response.status === 404 && report.code === "NO_MATCH" && report.next) {
    return { next: report.next, report: null };
  }
  if (response.status !== 200 || !report.next) {
    throw new Error(report.code || "Verify settlement before retrying");
  }
  return { next: report.next, report };
}
```

- 既知の基準があれば、最初から10進数の `sinceBlock` と任意の `sinceHash` で再照会できます。409 `WAIT_FOR_BLOCK` なら基準を保って待ち、409 `BASELINE_MISMATCH` なら元のブロックを確認します。決済結果が不明な場合は再署名前に成立状況を確認してください。
- `supplyBps` は `"100"` で1%以上（既定）、`"10"` で0.1%以上、`"0"` で任意の純増減、`"off"` で供給量を除外します。判定は丸め前の整数で行います。供給量ゼロからの増加は供給量が有効なら対象、比率は null です。
- `owner()`、`paused()`、ERC-1967の実装先・管理者・ビーコン、旧式プロキシの実装先・管理者、小数桁の変更は発行量の条件によらず対象です。小数桁変更時は発行量の差を null とします。課金理由は `settlementReason` と `matchedFields`、取得できなかった項目は `notMeasured` で確認できます。
- 自動通知はありません。2時点の間に元に戻った変更、独自権限、ビーコン内の変更は見逃し得ます。安全性や売買の判定はしません。
- 過去のブロックを読めるBase RPCが必要です。既存の `BASE_RPC_URL` を利用します。新しいトークンではデプロイ後のブロックを基準にしてください。単体試験は `node --import tsx scripts/token-watch-test.ts` で実行できます。

## 既存商品の例

全商品は `/api/products` で確認できます。

| 商品 | 有料API | 価格 | 状態 |
|---|---|---|---|
| Mint Check | `/api/mint-check` | 0.02 USDC | 販売中（Bazaar 掲載、OpenSea ツール番号933） |
| x402 Seller Check | `/api/x402-seller-check` | 0.01 USDC | 販売中（2026-11-19 公開、Bazaar 掲載、OpenSea ツール番号945） |
| Tokenized Stock Check | `/api/tokenized-stock-check` | 0.01 USDC | 販売中（2026-11-21 公開、OpenSea ツール番号946） |

無料のページ:

- `/api/products` … 商品の一覧（名前・説明・価格・マニフェストの場所）
- `/.well-known/ai-tool/<slug>.json` … OpenSea 用のマニフェスト

## 商品の呼び方

```
GET  /api/<slug>?key=value
POST /api/<slug>   本文 {"key":"value"}
```

支払いなしで呼ぶと 402 と値段が返ります。商品がエラー（400番台以上）を返したときは課金されません。

## 新しい商品の足し方

```bash
npm run new-product -- holder-check "Holder Check"   # slug と、表示名から作るスラッグを一致させる
# lib/products/holder-check/product.ts の TODO と run を書く
npm test                                             # 全商品の検査
```

ひな形の本体は「未実装（501、課金なし）」を返します。中身を書くまで公開しないでください。

検査（`npm test`）が確かめること:

- 説明文が500文字以内（CDP が超過を拒否する）、表示名とタグがカタログの条件を満たす
- マニフェストが OpenSea 公式の検証に通る、slug と OpenSea のスラッグが一致する
- 支払いなしの GET・POST に 402 を返し、表示名・タグ・説明・価格が載る
- **Mint Check の出力が OpenSea 登録時から1文字も変わっていない**（`scripts/fixtures/mint-check-v0.5.json` と照合）

## 公開済み商品を変えるときの注意

説明・タグ・入出力・価格、環境変数の `PAY_TO`・`X402_NETWORK`・`PRICE` はマニフェストに含まれ、そのハッシュが OpenSea に記録されています。変えると OpenSea の検証表示が外れるので、`manifest.version` を上げ、オンチェーンの記録も更新してください。Mint Check の場合は検査が失敗して知らせます。

## 構成

| ファイル | 役割 |
|---|---|
| `lib/shop/payment.ts` | 料金所（ネットワーク・ファシリテーターの切り替え）。全商品で共有 |
| `lib/shop/catalog.ts` | Bazaar 用のルート設定、OpenSea 用のマニフェスト |
| `lib/shop/paid-route.ts` | 商品1つ分の有料API（GET・POST の入力読み取りを含む） |
| `lib/shop/sales-log.ts` | 決済が成立するたびに Notion の売上記録へ1行書く（客への返事のあと） |
| `lib/shop/facilitator-log.ts` | 決済の失敗時に詳細を Vercel のログへ（署名は書かない） |
| `lib/shop/types.ts` | 商品の型 |
| `lib/products/index.ts` | 商品の一覧 |
| `lib/products/mint-check/` | Mint Check の定義（`product.ts`）とチェック本体（`checks.ts`） |
| `app/api/<slug>/route.ts` | 商品ごとの有料API（3行） |
| `app/api/manifest/[slug]/route.ts` | マニフェスト |
| `app/api/products/route.ts` | 商品一覧 |
| `scripts/shop-test.ts` | 店全体の検査 |
| `scripts/sales-test.ts` | 売上の記録の検査（決済の流れの中で1件書くこと、Notion が落ちても販売は成功すること） |
| `scripts/selftest.ts` | Mint Check のチェック本体の検査（通信なし） |
| `scripts/log-test.ts` | 失敗ログに署名が出ないことの検査 |
| `scripts/new-product.ts` | 新しい商品のひな形 |
| `scripts/check.ts` | Mint Check を支払いなしで試す（`npm run check -- 0x...`） |

## 環境変数（Vercel）

| 名前 | 内容 |
|---|---|
| `PAY_TO` | 売上を受け取るアドレス（必須） |
| `X402_NETWORK` | `eip155:8453`（本番）か `eip155:84532`（練習用） |
| `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET` | Coinbase のファシリテーター。本番では必須。値はチャットや GitHub に載せない |
| `PRICE` | Mint Check の価格（未設定なら $0.02） |
| `NOTION_TOKEN` | 売上の記録用の Notion のキー。入れると決済ごとに「売上記録」へ1行書く。値はチャットや GitHub に載せない |
| `NOTION_SALES_DATA_SOURCE_ID` | 売上記録の data source ID（空なら既定値） |
| `OWNER_ADDRESS` | 運営者自身の購入アドレス（空なら既定値）。この購入は区分「運営者」になる |
| `BASE_RPC_URL` | 調査対象を読む RPC（空なら公開 RPC） |
| `BASE_SEPOLIA_RPC_URL` | x402 Seller Check が Base Sepolia の資産を読む RPC（空なら公開 RPC） |
| `SELLER_CHECK_PRICE` | x402 Seller Check の価格（未設定なら $0.01） |

## Mint Check の中身

Base の NFT コントラクトを、ミントや購入の前に調べます。`tokenId` は任意で、ERC-1155 の発行数を読むときに指定します。

### 返すもの

| 項目 | 内容 |
|---|---|
| basics | NFTの規格（ERC-721／1155）、名前、作成者 |
| code | ソースが公開・検証済みか、中身を差し替えられる作り（プロキシ）か |
| control | オーナーは誰か。単独の鍵／コントラクト／放棄済み。Safe（複数人管理）なら「何人中何人の承認が必要か」 |
| mint | 現在の発行数、上限（ERC-1155 は tokenId 指定時）、既知の型（SeaDrop・thirdweb）に一致するか |
| capabilities | 画像の差し替え、発行数や価格の変更、停止、引き出し、追加発行の関数があるか |
| flags | 上の結果から立った注意点 |
| notMeasured | 測れなかった項目とその理由 |
| capabilities.metadata（v0.9） | 画像（メタデータ）の置き場所（onchain_data／ipfs／arweave／web）と凍結済みか |
| control.royalty（v0.9） | ERC-2981 のロイヤルティ受取人（単独の鍵かコントラクトか）と率。`capabilities.canChangeRoyalty` で変更関数の有無 |
| control.roles（v0.9） | AccessControl の権限（DEFAULT_ADMIN／MINTER／METADATA／PAUSER）の持ち主。列挙できる場合のみ最大5人 |
| mint.insiderHoldings（v0.9） | オーナー・作成者が持っている枚数と、発行数に対する割合 |

「買うべき／避けるべき」は返しません。capabilities は**よくある関数名との一致による推定**です。独自の名前の関数は見つけられないので、`false` は「見つからなかった」という意味です。

## x402 Seller Check の中身

知らない x402 の店に払う前の点検です。`url`（https、ポート443）と任意の `method`（GET／POST）を受け取り、**支払いなしで1回だけ**呼んで 402 を解読します。署名も支払いもしません。

| 点検 | 内容 |
|---|---|
| answers_402 | 支払いなしで 402 を返すか（200・リダイレクト・404 などは失敗） |
| x402_version | v2（PAYMENT-REQUIRED ヘッダー）か v1（本文）か |
| resource_url | 宣言された URL が、呼んだ公開 https の URL と同じか |
| description | 説明文が CDP の上限 500 文字以内か（超えると支払いの検証で拒否される） |
| accepts[n] | 方式・ネットワーク・金額・資産・受取先・待ち時間。既知の USDC なら USD 換算 |
| accepts[n].eip712 | `extra.name/version` がトークンの EIP-712 名と一致するか（Base と Base Sepolia で実際に読む） |
| payToKind | 受取先が普通のアドレス／EIP-7702 委任／コントラクトか |
| bazaar | 検索に載るための入出力の情報があるか |

`result` は `payable`／`payable_with_warnings`／`has_problems`／`not_payable` のどれかです。店の誠実さや商品の価値は判定しません。払った後に何が届くかは測れないので `notMeasured` に書きます。

安全のため、内部・予約済みアドレスに解決するホスト、443以外のポート、http は呼びません。リダイレクトは追いません。待つのは8秒、読むのは64KBまでです。

## Tokenized Stock Check の中身

Base のトークン化米国株のアドレス（`address`）を受け取り、発行元の仕組みに合わせて読みます。この版は Coinbase（B20）と Dinari（dShares）に対応し、それ以外は `issuer: "unknown"` を返します。

| 発行元 | 読むもの |
|---|---|
| Coinbase（B20） | 停止中の機能（TRANSFER／MINT／BURN／SEIZE）、送金ポリシー（ブロックリストか許可リストか、管理者が単独の鍵か）、没収の設定、発行上限、配当の倍率、Chainlink の価格と更新からの経過時間 |
| Dinari | 停止中か、送金制限（ブラックリスト）、ビーコンによる一括差し替えと、その権限者が単独の鍵か、1トークンあたりの株数 |
| 共通 | いま米国市場（NY 月〜金 9:30〜16:00）が開いているか。祝日は見ない |

B20 の役割（発行・停止・没収の担当者）はチェーン上で列挙できないので `notMeasured` に書きます。Dinari にはオンチェーンの価格フィードがありません。

## 売上の記録

決済が成立するたびに、API自身が Notion の「売上記録」に1行書きます（日時・商品・購入者・区分・金額・取引）。Bazaar の統計の更新を待たずに売上を把握できます。

- 書き込みは客への返事のあとで行うので、販売の速さは変わりません。
- Notion に書けなかったときも販売は成功のままで、Vercel のログに `[sales-log]` として残ります。
- `NOTION_TOKEN` が空なら何もしません。

## 変更履歴

### v0.34.3（2027-01-01）本番での送金照合を修正

- 19号の既定値を店の接続先に戻し、Alchemyの範囲制限に対応。固定見本の再照合では使用した取得方法または安全なエラー分類だけを追加で表示します。

### v0.34.2（2027-01-01）Workersの互換設定に合わせて19号の通信を修正

- 19号のRPC呼び出しを `redirect: "manual"` に変更しました。リダイレクト先にデータを送らず、3xxをエラーとして扱います。既存商品や店全体の互換日は変更しません。

### v0.34.1（2027-01-01）19号の照合用RPCを分離

- 本番の実例照合が失敗したため、19号の接続先を店の共通設定から分離。失敗時は処理段階のみを追加で示し、接続URLや上流のエラー本文は返しません。料金・マニフェストは変更なし。

### v0.34.0（2026-12-31）Base USDC Reconcile を追加

- 取引番号がないときの送金候補照合、日英の無料デモ、固定JSONを追加。照合結果を端末内で再利用できるようにしました。
- 既存商品の説明・価格・マニフェストは維持し、19号のみ売上記録への照合条件の転記を無効にしました。

### v0.33.0（2026-12-31）Base Token Watch を追加

- 初回と条件に一致した再照会は 0.005 USDC。無料の日英デモと JSON 見本、見積もり前の入力確認、紹介元別の集計、模擬決済を含む試験を追加。

### v0.32.4（2026-12-27）5号の窓口が0時台も答えるようにする

- Japan Large Holding Watch（5号）は、日付が変わってから1時の更新まで、その日の書類一覧が EDINET にまだ無いという理由だけで、有料の照会をすべて断っていた（503、課金なし）。今日の一覧だけがまだ無いときは、昨日までの期間で答える（v0.32.3 の13号と同じ読み方）。
- 返事の `window` は実際に見た期間（昨日まで）になり、`coverage.note` に「今日の一覧がまだ無いので昨日まで」と英語で書く。無料の見本の7日分の件数も、この時間帯に空にならない。
- 途中の日の抜けと、最後にその日の一覧を読めてから6時間を超えたときは、これまでどおり断る（課金なし）。
- 13号のデータと、すべての商品の説明ファイル（OpenSea のハッシュの対象）は変わらない。

### v0.32.3（2026-12-26）13号のまとめが毎日0時の回で止まるのを直す

- 日付が変わった直後は、その日の書類一覧が EDINET にまだ無い（一覧の返事が 404）。13号のまとめは大量保有を「今日を含む30日」で読むので、全社で読めない扱いになり、元データが壊れたときの安全装置が0時の回を毎日止めていた。
- 今日の一覧だけがまだ無いときは、昨日までの30日で大量保有の区分を作る（返事の `window` も昨日まで）。1時の回から今日を含む30日に戻る。
- 本当の故障で止まる働きは残した: 今日より前の日が抜けている、または最後にその日の一覧を読めてから6時間を超えたら、これまでどおり書かずに止まる。
- 5号（Japan Large Holding Watch）の窓口の動きと、すべての商品の説明ファイル（OpenSea のハッシュの対象）は変わらない。

### v0.32.2（2026-12-25）米国基準の営業利益を本表の文章から読む（11号・13号・16号）

- 米国基準の会社は損益計算書が数値の項目でなく文章（`ConsolidatedStatementOfIncomeUSGAAPTextBlock`）でしか出ないため、営業利益が空だった。文章の「営業利益」の行から前期・当期の2つの金額を読む（単位は表の百万円・千円、金額が2つでなければ空、中間は読まない）。富士フイルム・小松・キヤノンに入る。営業利益の行がないオムロンなどは空のまま。
- 直し `operating-income-usgaap` で米国基準の有価証券報告書だけ1回読み直す。
- 三菱重工・川崎重工の「事業利益」は損益計算書で営業利益と呼んでいないので入れない（届出どおり）。
- 説明ファイル（OpenSea のハッシュの対象）は変わらない。

### v0.32.1（2026-12-25）US IPO Pipeline: 直接上場は priced にしない

- 直接上場は公募価格を決めないのに、最終の目論見書（424B4）が出ると段階が `priced`・公開価格が空欄になっていた。最後の段階を `effective`（届出の効力発生）にし、書類の出来事は `final_prospectus` と書く。`?stage=priced` には公開価格のある案件だけが入る。
- 説明ファイル（OpenSea のハッシュの対象）は変わらない。

### v0.32.0（2026-12-24）17号商品 US IPO Pipeline

- 新商品 `GET /api/us-ipo-pipeline`（$0.02）。米国の新規上場を、SEC EDGAR の届出（S-1・F-1）・値決め後の目論見書（424B4・424B1）・取り下げ（RW）から1件1行で返す。段階（`filed`・`price_range`・`effective`・`priced`・`withdrawn`）、仮条件とその改定、公開価格と仮条件の中の位置、株数・追加分・規模、市場・銘柄記号・売却制限・引受会社、全部の書類のリンク。`?stage=`・`?kind=`（`ipo`・`spac`・`direct_listing`・`unlisted`）・`?exchange=`・`?days=`・`?since=`（変わったものだけ、なければ 404 で課金なし）・`?symbol=`・`?cik=`・`?q=`。無料の見本は `/api/us-ipo-pipeline/sample`。
- S-1・F-1 は売出し・追加の公募・投資商品にも使われるので、届出の前から開示している会社と、表紙が新規公開でないものは外す。読めない項目・読み方が割れた項目は null。
- 理由: Bazaar の似た店は、書類の一覧だけか、段階と値決めが別々の窓口か、表紙の仮条件つきで $0.16。仮条件から値決め・取り下げまでを1回で返す店がない。
- データは GitHub Actions（`.github/workflows/us-ipo-data.yml`、毎時41分、店の毎時起動の一覧にも追加）が枝 `us-ipo-data` に置く。180日動きのないものは外す。8時間より古ければ 503（課金なし）。Secrets に `SEC_USER_AGENT`（SEC が求める名前と連絡先）が要る。テスト `scripts/us-ipo-test.ts`。

### v0.31.1（2026-12-24）営業利益を損益計算書で補う（11号・13号・16号）

- 日本基準の有価証券報告書・半期報告書の「主要な経営指標等の推移」には営業利益の欄がなく、16号の試し買いで営業利益が3,846社中50社にしか入っていないと分かった（日本基準 3,538社中10社、IFRS 302社中40社、米国基準 0社）。主要な経営指標に営業利益がない期は、同じ期・同じ基準（連結か単体、日本基準か IFRS）の損益計算書の営業利益（`jppfs_cor:OperatingIncome`・`jpigp_cor:OperatingProfitLossIFRS`）で補う。損益計算書は当期と前期（半期報告書は当中間と前中間）だけなので、補えるのはその2期。米国基準は損益計算書の要素がないので補わない。主要な経営指標にある値はそのまま。
- 読み直し: `scripts/fin-sync.ts` の直し `operating-income-statement` で、読めた書類をすべて読み直しに戻す（1回450通、新しい順、十数回で一巡）。読み直すまでの会社は前の値のまま。
- 同じ試し買いで指摘のあった半期の売上の伸び（6045 +919.4%、3923 +0.3%）は、決算の公表どおりだった（レントラックスは2026年2月に買った会社の売上が入った、ラクスは前年同期比+0.3%と公表）。直しはない。

### v0.31.0（2026-12-24）16号商品 Japan Stock Screener

- 新商品 `GET /api/japan-stock-screener`（$0.01）。日本の上場会社（約3,800社）を、有価証券報告書（EDINET）の最新の通期の数字で絞り込んで並べる。`?where=roe>=10,equityRatio>=40,dividendIncreaseYears>=2`（12個まで、`>=`・`<=`・`>`・`<`・`=`）で28項目（売上・営業利益・経常利益・純利益・純資産・総資産・自己資本比率・ROE・EPS・BPS・1株配当・配当性向・PER（期末、届出どおり）・営業CF・フリーCF・現金・従業員数・営業利益率・純利益率・売上/営業利益/純利益/配当の前期比・連続増配の年数（最大4）・売上の年平均成長率・期の数・半期の売上/純利益の前年同期比）と `periodEnd`（日付）。`?sector=`（東証33業種、日本語か英語の一部）、`?standard=`（JGAAP・IFRS・USGAAP・JMIS）、`?q=`（社名）、`?sort=`・`?order=`、`?limit=`（200まで）・`?offset=`。合う会社がなければ 404（課金なし）。無料の見本 `/api/japan-stock-screener/sample`。割安・割高は言わない。出典 EDINET（PDL1.0）。
- 前期比は同じ基準（連結か単体）・同じ会計基準で、期末の間が1年（350〜380日）のときだけ。1株配当は株式分割で調整しない。
- 理由: Bazaar で日本の店のうち客がいるのは会社の数字の店（他店のスナップショット30日5人、スクリーナー3人）。他店のスクリーナーは $0.02 で、配当・PER・成長率・連続増配では絞れない。
- データは GitHub Actions（`.github/workflows/screen-data.yml`、毎時13分、店の毎時起動の一覧にも追加）が11号の枝 `fin-data` を読み、枝 `screen-data` に `screen.json`（説明）・`screen.bin`（数字、Float64 の列）・`screen.tsv`（社名）を置く。大きな JSON にしないのは Workers の CPU 制限のため（1.1MB の JSON の読み込みが手元で7〜13ms）。業種は EDINET コード一覧の提出者業種。12時間より古ければ 503（課金なし）。テスト `scripts/screen-test.ts`。

### v0.30.1（2026-12-23）Japan Filing Feed: 個人の提出者

- 大量保有報告書などを個人が出したときは、提出者の名前と EDINET コードを残さず `"individual"` にする（12号・14号と同じ決まり、Tarou 決定）。個人かどうかは EDINET コードリストの提出者種別で見る。PARSER 2（次の回で31日分を読み直す）。元の書類の項目名は `parentDocId`。

### v0.30.0（2026-12-23）15号商品 Japan Filing Feed

- 新商品 `GET /api/japan-filing-feed`（$0.005）。EDINET に出た、日本の上場会社が提出した、または上場会社が対象の書類（有価証券報告書・半期報告書・臨時報告書・大量保有報告書・公開買付け・自己株券買付状況報告書・届出書など全種類）を新しい順に返す。英語の種類名・日本語の書類名・提出者・対象の会社・期間・訂正と取下げの印・EDINET のリンク。`?since=`（含む、ISO か日本時間）で前回より後だけ、何もなければ 404（課金なし）。`?type=`（カンマ区切り）、`?code=`（10社まで、31日）、`?q=`、`?days=`（全体は7日まで、既定は今日と昨日）、`?limit=`（500まで）。無料の見本 `/api/japan-filing-feed/sample`。投資信託の書類は外す。良い悪いは言わない。出典 EDINET（PDL1.0）。
- 理由: Bazaar で日本の店のうち客が最も多いのは有報だけの提出カレンダー（他店、30日で7人）。全種類を1つの流れで、見回りに使える形にした。
- データは GitHub Actions（`.github/workflows/filing-data.yml`、毎時29分、店の毎時起動の一覧にも追加）が EDINET API の書類一覧だけを読み、枝 `filing-data` に置く。6時間より古ければ 503（課金なし）。テスト `scripts/filing-test.ts`。

### v0.29.3（2026-12-23）半期報告書しかない会社の通期を直す

- Japan Company Financials（11号）と Japan Company Dossier（13号）: 有価証券報告書がまだ無く半期報告書だけの会社は、半期報告書に載っている前期の通期を入れている。これまでは一度入ると入れ替えなかったため、v0.29.1 の読み直しのあとも14社（ラクスル・住友理工・富士石油など）の通期が前の読み方のままだった。有報が無い会社は半期報告書を読むたびに通期を入れ替える。
- 全部は読み直さず、有報の無い会社の半期報告書（18通）だけを次の回で一度読み直す（`state.json` の `fixes` に印 `interim-only-annual`）。`PARSER` は 3 のまま。

### v0.29.2（2026-12-23）Japan Shareholder Map の返事を小さく

- heldBy（その会社を政策保有している会社）は計上額の大きい順に先頭30件だけ返し、全部の数は heldByCount に入れる。大手銀行は数百社に持たれていて、2社まとめた照会で返事が100KBを超え、試し買いに使った Base の財布が中身を受け取れなかった（支払いは成立）。照会した会社どうしの持ち合い（linksAmongRequested）は全部の heldBy から作る。

### v0.29.1（2026-12-22）11号・13号の財務の読み違いを直す

- Japan Company Financials（11号）と Japan Company Dossier（13号）の `financials`: 期ごとに連結か単体かを1つに決め、指標ごとに混ぜないようにした（連結の年に連結の値が無い指標は空。1株配当・配当性向・発行済株式数だけは提出会社の値）。IFRS などに移った会社は、その年の基準の要素だけを使い、年ごとに `standard`（Japan GAAP・IFRS・US GAAP・JMIS）を返す。
- IFRS の自己資本比率に「1株当たり親会社所有者帰属持分」が入っていた（EDINET の要素名 `EquityToAssetRatioIFRS…` は1株当たりの持分。比率は `RatioOfOwnersEquityToGrossAssetsIFRS…`）。比率は元の値が −1〜1 のものだけを使う。1株当たりの持分は bps に入れる。
- 会社独自の要素（`…KeyFinancialData`、トヨタの営業収益・ソニーの売上高及び金融ビジネス収入など）と、主要な経営指標の欄の従業員数（会社独自の `NumberOfEmployeesIFRS…`）も読む。前期比は同じ基準・同じ会計基準の2期のときだけ。
- 2026-12-22 に EDINET の原本（トヨタ・KDDI・丸紅・ソニー・CaSy・マテリアルグループ・ニシオ）と照らし合わせた。`PARSER` 3 で全部読み直す（1回450通、全社そろうまで十数時間。その間は読み直していない会社に前の値が残る）。

### v0.29.0（2026-12-22）14号商品 Japan Shareholder Map

- 新商品 `GET /api/japan-shareholder-map`（$0.01）。日本の上場会社の最新の有価証券報告書（EDINET）から、大株主の上位10名（個人は "individual"）と持株比率、所有者別状況（金融機関・証券会社・その他の法人・外国・個人・政府の単元数の割合）、自己株式、政策保有株式（特定投資株式・みなし保有株式の銘柄名・株数・貸借対照表計上額・前期の株数と増減・相手が当社株を持つか・保有目的の頭）、持株会社なら投資株式が最も大きい子会社の分。さらに銘柄名を上場会社の名前と突き合わせ、その会社を政策保有している上場会社（heldBy）を返す。`?code=7203,8306` で1回に最大10社（照会した会社どうしの持ち合いは linksAmongRequested）。`?q=` は社名→コード。無料の見本 `/api/japan-shareholder-map/sample`。良い悪いは言わない。出典 EDINET（PDL1.0）。
- 1回に複数社を受けるのは、12/19 の初の外部客が Base Token Check を約4秒で5銘柄まとめて照会した動きから。
- データは GitHub Actions（`.github/workflows/holder-data.yml`、1時間ごと、店の毎時起動の一覧にも追加）が EDINET API で作り、枝 `holder-data` に置く。初回は約400日分の一覧を読み、1回1500通ずつ新しい順に読む（全社そろうまで3〜4回）。そろうまでは見つからない会社は 404（課金なし）、heldBy も読めた会社の分だけ。12時間より古ければ 503（課金なし）。テスト `scripts/holder-test.ts`（見本 `scripts/fixtures/holder/`）。

### v0.28.0（2026-12-22）13号商品 Japan Company Dossier

- 新商品 `GET /api/japan-company-dossier`（$0.03）。日本の上場会社1社について、店の日本の商品7つの中身を1回で返す: 主要な経営指標（最大5期分と直近の半期、11号）、大量保有報告書（直近30日、5号）、自社株買いの決議と進み具合（9号）、公開買付け（8号）、増資・新株予約権・自己株式の処分と希薄化率（直近180日、12号）、臨時報告書（直近31日、10号）、新規上場の届出（7号）。該当のない区分は null、読めなかった区分は `unavailable` に理由。`?code=`（証券コードか EDINET コード）、`?q=`（社名→コードの一覧）。無料の見本 `/api/japan-company-dossier/sample`。良い悪いは言わない。出典 EDINET（PDL1.0）。
- データは GitHub Actions（`.github/workflows/dossier-data.yml`、1時間ごと、店の毎時起動の一覧にも追加、EDINET の鍵は不要）が各商品のデータ用の枝を読み、各商品の本体をそのまま会社ごとに呼んでまとめ、枝 `dossier-data` に `index.json` と `c/<EDINETコード>.json` を置く。元データが半分以上の会社で読めない区分があれば書かずに止まる。12時間より古ければ 503（課金なし）。テスト `scripts/dossier-test.ts`（4社分の見本 `scripts/fixtures/dossier/`）。

### v0.27.0（2026-12-21）12号商品 Japan Equity Offering Watch

- 新商品 `GET /api/japan-equity-offering-watch`（$0.01）。日本の上場会社の有価証券届出書と訂正届出書（EDINET）から、新株の発行・自己株式の処分・新株予約権（第三者割当・一般募集・無償割当）の方法、株数、新株予約権が全部行使されたときの株数（潜在株式）、1株の払込金額、払込総額・諸費用・差引手取、現物出資か、割当予定先（個人は "individual"）、手取金の使途（原文の頭）、届出書に書かれた希薄化率、大規模な第三者割当か。訂正は元の届出書にまとめる。既定は直近30日、`?code=`・`?q=`（社名）・`?method=`・`?minDilution=`（％以上）・`?compensation=exclude`（株式報酬を外す）・`?days=`（最大180）。無料の見本 `/api/japan-equity-offering-watch/sample`。良い悪いは言わない。出典 EDINET（PDL1.0）。
- データは GitHub Actions（`.github/workflows/offer-data.yml`、1時間ごと、店の毎時起動の一覧にも追加）が EDINET API で作り、枝 `offer-data` の `offers.json` に置く（直近180日）。新規公開（7号）・組織再編成・少額募集・社債だけの届出書は対象外。12時間より古ければ 503（課金なし）。テスト `scripts/offer-test.ts`（実物の書類の見本 `scripts/fixtures/offer/`）。

### v0.26.0（2026-12-20）11号商品 Japan Company Financials

- 新商品 `GET /api/japan-company-financials`（$0.01）。日本の上場会社の有価証券報告書と半期報告書（EDINET）の「主要な経営指標等の推移」から、最大5期分の売上（売上収益・営業収益）、営業利益、経常利益、税引前利益（IFRS・米国基準）、純利益（親会社株主に帰属）、包括利益、純資産、総資産、自己資本比率、ROE、EPS、BPS、1株配当、配当性向、PER（期末）、営業・投資・財務キャッシュフロー、現金、従業員数と、直近の半期と前年同期。連結があれば連結、なければ単体。`?code=`（証券コードか EDINET コード）、`?q=`（社名→コードの一覧）。無料の見本 `/api/japan-company-financials/sample`。割安・割高は言わない。出典 EDINET（PDL1.0）。
- データは GitHub Actions（`.github/workflows/fin-data.yml`、1時間ごと、店の毎時起動の一覧にも追加）が EDINET API で作り、枝 `fin-data` に置く。初回は約400日分の一覧を読み、書類は1回450通ずつ新しい順に読むので、全社（約4,000社）がそろうまで十数時間かかる。そろうまでは見つからない会社は 404（課金なし）。12時間より古ければ 503（課金なし）。テスト `scripts/fin-test.ts`（実物の書類の見本 `scripts/fixtures/fin/`）。

### v0.25.1（2026-12-18、未公開）店に来たが払わなかった回数を数える（CMD-36）

- 有料窓口が 402 を返すたび、または支払いの見出し付きで呼ばれるたびに、日付（日本時間）・商品・経路（`mcp` / `direct`）ごとに数を足す。数えるのは「402（除外前）」「402（名前のあるクローラー・監視と既知の巡回を除く）」「支払いの見出し付き（除外前・除外後）」「品物を渡せた回数」。払ったウォレットの数は売上記録（Notion）の購入者から数える。相手のアドレス・IP・User-Agent は保存しない（`lib/shop/visit-stats.ts`）。
- 置き場所は SQLite の Durable Object `VisitStatsDO`（`worker/visit-stats-do.ts`、バインディング `VISIT_STATS`、Workers の無料プランで使える）。公開のときに `wrangler.toml` の migrations で自動で作られる。書き込みは返事のあと（waitUntil）で、失敗しても客への返事には影響しない。Workers 版だけで、旧 Vercel 版は数えない。
- 運営者用の読み取り窓口 `GET /api/ops/visit-stats?days=7`（最大62日）。数だけで相手の識別情報は含まないので鍵なしで公開（2026-12-20 Tarou 決定、日曜の成績表の定期タスクが読めるように）。記録のない日も 0 で並べる。
- 価格・402 の説明文・マニフェスト・受取先は変えていない。テスト `scripts/visit-stats-test.ts`（偽のファシリテーターで本物の料金所から 402 を出し、数が1増えることを確かめる）。

### 9号の直し（2026-12-19、版は据え置き）

- Japan Share Buyback Watch: 決議の日が「2026年8月4日および2026年11月5日」のように2つ以上並ぶとき、後の日を決議日として返していた（見本278通中8通）。最初の日を `resolvedOn`、後の日を `amendedOn`（並ぶときだけ付く）に分けた。`scripts/buyback-sync.ts` の `PARSER` を3に上げ、全部読み直す（新しい書類から読むので最新の月は次の回で戻る）。

### v0.25.0（2026-12-16、未公開）10号商品 Japan Corporate Event Watch

- 新商品 `GET /api/japan-corporate-event-watch`（$0.01）。日本の会社の臨時報告書（EDINET）から、重要な出来事を種類ごとに返す。減損・特別損益など著しい影響を与える事象（損益への影響の段落つき）、代表取締役の異動、主要株主・親会社・特定子会社の異動、子会社取得、事業譲渡、監査人の異動、特別支配株主の株式売渡請求、株式併合の総会、財務制限条項、株主総会の決議（議案ごとの可決・否決と賛成割合、株主提案）。既定は直近3日、`?code=`・`?q=`（社名）・`?type=`・`?days=`（31日まで）。無料の見本 `/api/japan-corporate-event-watch/sample`。事実と原文の要約だけで、良い悪いは言わない。出典 EDINET（PDL1.0）。
- データは GitHub Actions（`.github/workflows/event-data.yml`、1時間ごと）が EDINET API で作り、枝 `event-data` に置く。12時間より古ければ 503（課金なし）。テスト `scripts/event-test.ts`（実物の臨時報告書の見本 `scripts/fixtures/esr/`）。
### v0.24.0（2026-12-15、未公開）9号商品 Japan Share Buyback Watch

- 新商品 `GET /api/japan-share-buyback-watch`（$0.01）。日本の自社株買いの進み具合を、金融庁 EDINET の自己株券買付状況報告書（毎月、訂正も）から読み、事実だけを返す。決議ごとに決議日・取得期間と残り日数・上限（株数と金額）・累計の取得・進捗率・報告月の取得・平均の取得価格、会社ごとに発行済株式総数・自己株式数とその割合・処分した株数・月ごとの履歴。入力なしで期間中の決議を報告月の取得額の大きい順、`?code=`（証券コードか EDINET コード）で1社の詳しい記録、`?q=`（社名）、`?status=`（active / upcoming / completed / ended / all）、`?sort=`（last_month / size / ending_soon / progress）。投資法人の投資口も読む。無料の見本は `/api/japan-share-buyback-watch/sample`（件数と報告月の取得額の大きい3社）。「買うべきか」は言わない。出典 EDINET（PDL1.0）。
- データは GitHub Actions（`.github/workflows/buyback-data.yml`、1時間ごと）が EDINET API で作り、枝 `buyback-data` に置く。12時間より古ければ 503（課金なし）。読み取りは実物の報告書269通で確かめ、届出に書かれた進捗率と全部一致。テスト `scripts/buyback-test.ts`（実物の書類の見本 `scripts/fixtures/buyback/`）。`scripts/tob-sync.ts` の `codeList` を共用にした。

### v0.23.0（2026-12-15、未公開）8号商品 Japan Tender Offer Watch

- 新商品 `GET /api/japan-tender-offer-watch`（$0.02）。日本の公開買付け（TOB）を、金融庁 EDINET の公開買付届出書・訂正届出書・撤回届出書・公開買付報告書・意見表明報告書から読み、事実だけを返す。対象者と公開買付者、目的（完全子会社化・非公開化・MBO など）、期間と延長、買付価格と引上げの有無、公表日の前営業日の終値に対するプレミアム（1・3・6か月平均も）、買付予定数の下限・上限、買付け後の所有割合、買付代金、対象者の取締役会の意見（賛同・応募推奨／株主の判断に委ねる／中立／反対／留保）、結果（成立・不成立、応募数）。入力なしで期間中と最近のもの、`?code=`（対象者の証券コードか EDINET コード）、`?q=`（社名）、`?status=`、`?kind=`（third-party / issuer）で絞る。自社株の公開買付け（自社株買い）も載せる（`kind: "issuer"`、決済すると `completed`。下限・プレミアム・意見はない）。投資法人の「1口につき」の価格も読む。無料の見本は `/api/japan-tender-offer-watch/sample`（受付中で期限の近い3件と状態ごとの件数）。「応募すべきか」は言わない。出典 EDINET（PDL1.0）。
- データは GitHub Actions（`.github/workflows/tob-data.yml`、1時間ごと）が EDINET API で作り、枝 `tob-data` に置く。対象者の証券コードは EDINET コード一覧で引く。12時間より古ければ 503（課金なし）。テスト `scripts/tob-test.ts`（実物の書類の見本 `scripts/fixtures/tob/`）。

### v0.22.0（2026-12-15、未公開）5号商品 Japan Large Holding Watch

- 新商品 `GET /api/japan-large-holding-watch`（$0.01）。日本の大量保有報告書・変更報告書（5%ルールの届出）を、金融庁 EDINET から読んで返す。発行者名と証券コード、提出者、報告書の種類、保有割合の今と直前と増減、提出者ごとの割合・保有目的・重要提案行為等、報告義務発生日、書類へのリンク。`code`・`filer`・`days`（1〜30）・`type`・`limit` で絞る。無料の見本は `/api/japan-large-holding-watch/sample`（直近3件）。出典 EDINET（PDL1.0）を結果に書く。
- データは GitHub Actions（`.github/workflows/stake-data.yml`、1時間ごと、Secrets の `EDINET_API_KEY`）が `scripts/stake-sync.ts` で作り、枝 `stake-data` に `meta.json` と日ごとの `days/YYYY-MM-DD.json` を置く。店は頼まれた期間の日のファイルだけ読む（Workers の CPU 10ms のため）。記録が6時間以上止まっている・まだ溜まっていない・読めないときは 503 で課金しない。

### v0.21.0（2026-12-14、未公開）7号商品 Japan IPO Facts

- 新商品 `GET /api/japan-ipo-facts`（$0.02）。日本の新規上場（東証・名証・福証・札証）を、金融庁 EDINET の有価証券届出書（新規公開時）と訂正届出書から読み、事実の数字だけを返す。上場日と市場、ブックビルディング期間、仮条件と公募価格（仮条件のどこで決まったか）、公募・売出・オーバーアロットメントの株数、吸収金額、売出のうちファンド・組合が売る株数（売出人の名前は返さない）、ロックアップの日数、手取金と使いみち、直近の売上と利益。入力なしで一覧、`?code=`（EDINET コードか証券コード）や `?q=`（社名）で1社。評価の印は付けない（投資助言にしないため、2026-12-14 Tarou と決定）。出典 EDINET（PDL1.0）を結果に書く。
- データは GitHub Actions（`.github/workflows/ipo-data.yml`、1時間ごと）が EDINET API で作り、枝 `ipo-data` に置く。店は読むだけ。6時間より古ければ 503（課金なし）。テスト `scripts/ipo-test.ts`（実物の届出書の見本 `scripts/fixtures/ipo/`）。

### v0.20.0（2026-12-14、未公開）6号商品 Base Token Check

- 新商品 `GET /api/base-token-check?address=0x…`（$0.01）。Base の ERC-20 を買う前に、誰が何を変えられるかの事実を返す: オーナーの種類（放棄・単独の鍵・Safe と承認人数）、プロキシと実装先、Sourcify のソース公開、オーナーと作成者の保有割合、バイトコードの関数名から見たミント・一時停止・ブラックリスト・売買税の変更・取引の切替・保有上限・手数料の除外。保有者全体、流動性・LP のロック、売れるかどうか（ハニーポットの試算）は測らず notMeasured に書く。Mint Check の部品（オーナー判定・Safe・プロキシ・Sourcify）を使い回した。テスト `scripts/token-check-test.ts`（15項目）。

### x402-precheck-mcp 0.1.2（2026-12-06）

- MCP の公式一覧（registry.modelcontextprotocol.io）に載せるため、mcpName を io.github.Komainu/x402-precheck-mcp に直した（一覧は GitHub の名前の大文字小文字を区別する）。一覧への登録は `.github/workflows/publish-mcp-registry.yml`（GitHub の OIDC、鍵なし）。`server.json` を追加。

### x402-precheck-mcp 0.1.1（2026-12-06）

- README に「財布なしで試す」を追加。初めての鍵なし公開（Trusted Publishing）で、npm の登録を有効にするための版。版番号を合わせた。0.1.0 は初回のため短期トークンで公開した（そのトークンと GitHub の NPM_TOKEN は削除済み）。

### x402-precheck-mcp 0.1.0（2026-12-06）

- npm での名前は @sankaku1128/x402-precheck-mcp（運営者の名前付き）。x402-check-mcp は既存の x402check-mcp と似すぎる、x402-precheck-mcp はスパム判定、として npm に断られたため。コマンド名は x402-precheck-mcp のまま。


- `packages/x402-precheck-mcp`: 店の商品を AI エージェントが道具として直接呼べる MCP サーバー。きっかけは CMD-12 の調査（自然な買い手がいる x402 の店は、MCP サーバー／スキルとして呼び出し口を配り、無料のお試しを付けている）。道具は4つ: `x402_quick_check`（無料。払う前に 402 を1回だけ読み、公式 USDC か・受取先・v2 の条件がヘッダーにあるか・金額・説明文の長さ・Bazaar 拡張を確かめる。支払いも署名もしない）、`x402_seller_check`（$0.01）、`mint_check`（$0.02）、`tokenized_stock_check`（$0.01）。有料の道具は `X402_PRIVATE_KEY` を入れたときだけ動き、1回の上限（既定 $0.05）と1回の起動あたりの合計の上限（既定 $1）を超える支払いはしない。支払いの直前に x402-precheck の無料点検（公式 USDC・ゼロアドレス）も通す。無料の点検で問題がなければ有料の詳しい点検へ、という流れ。テスト `packages/x402-precheck-mcp/test/mcp-test.ts`（16項目）。公開は `.github/workflows/publish-x402-precheck-mcp.yml`。

### x402-precheck 0.2.0（2026-11-30）

- 無料のローカル点検 `localDecision` を追加。通信なし・$0.01 なしで、すべての支払い（信頼済みの相手・点検サービス自身も含む）の前に走る。(1) 支払うトークンがそのネットワークの公式 USDC か（Base `0x8335…2913`、Base Sepolia、Ethereum、Arbitrum、OP、Polygon、Avalanche、Solana の表 `OFFICIAL_USDC`）。違えば止めて理由を返す。ほかのトークンを払うなら `allowedAssets`、見ないなら `assetPolicy: "any"`。(2) 受取先がゼロアドレスなら止める。止めたときは `onReport` に `blocked_locally` が届く。きっかけは 11/27 の Base の偽 USDC によるアドレス・ポイズニング（x402 Slack #show-and-tell の nev3r 氏の注意喚起、saos 氏の「署名前に asset が公式 USDC か確かめる」）。テスト 9 項目を追加（計 29 項目）。

### x402-precheck 0.1.0（2026-11-29 npm で公開）

- `packages/x402-precheck`: x402 の買い手向けの無料の部品。`client.onBeforePaymentCreation(x402Precheck({ paidFetch }))` で登録すると、知らない売り手に初めて払う前に x402 Seller Check（$0.01）を1回呼ぶ。止めるのは「払っても失敗する・お金を失う」ときだけ（受取先が不正・ゼロアドレス、EIP-712 の不一致、説明文が CDP の 500 文字超）。ほかは `onReport` に渡して支払いを続ける。同じ売り手は24時間に1回、点検サービスが答えなければ既定では払う、点検サービス自身への支払いは点検しない（無限ループ防止）、同時に払おうとしても点検は1回。テスト `packages/x402-precheck/test/precheck-test.ts`（20項目）。
- npm への公開は GitHub Actions（`.github/workflows/publish-x402-precheck.yml`）。main に部品の変更が入ると（または手動の Run workflow で）、その版がまだ npm に無いときだけテスト→ビルド→公開。初回の 0.1.0 だけは期限7日のトークン（GitHub の Secrets）で出し、npm の「Staged Packages」で運営者が承認して公開。以後は Trusted Publishing（鍵なし）に切り替え。npm に残る `0.0.0-stage` は承認待ちのあいだの仮の版。

### v0.18.3（2026-11-28）

- 不具合修正: Workers 版の x402 Seller Check が、どの窓口に対しても「届かない（502、課金なし）」になっていた。点検の送り方（`httpsProber`）が Node の https と DNS の差し込み（内部アドレス対策）を使っており、Workers では動かないため。Workers の上では標準の fetch で送る `makeFetchProber`（`probe-fetch.ts`）を使う。URL の検査（https・443・資格情報なし・内部アドレス不可）は共通。リダイレクトは追わない、本文は 64KB・8秒まで。`wrangler.toml` に `global_fetch_strictly_public` を足し、他の *.workers.dev の窓口にも公開ネット経由で届くようにした。11/28 の運営者の試し買い（相手は zakery585 の窓口）で見つかった。テスト `scripts/probe-fetch-test.ts`。Vercel 版は従来どおり。

### v0.18.1（2026-11-28）

- 店の本番を Cloudflare Workers（`https://mint-check.xakahiro.workers.dev`）に移した。11/28 の運営者の試し買いで、支払い・点検・売上記録・Builder Code の記録（取引データに `a=bc_uzixj39i`、`w=cdp_facil1`）を確認。Bazaar には新しい URL の Mint Check が載った。
- OpenSea（ERC-8257）の記録を新しい URL に更新（ツール933・945・946、tx 0x7a693805…1b2a）。新しいハッシュ: 933 `0x6a086f63…b50d`、945 `0x72a5e09e…4f8b`、946 `0x2c10f666…e97d`。
- 店の URL の既定値（`PUBLIC_ORIGIN` 未設定のとき）を Workers の URL に変更。Seller Check の Bazaar の入力例と、点検時に名乗る user-agent も新しい URL に。ゴールデンテストの基準（`scripts/fixtures/mint-check-v0.5.json`）の manifest とハッシュを、更新後の登録内容に差し替え。
- Vercel 版（mint-check.vercel.app）は掲載先の切り替えが終わるまで動かしたままにする。
- x402scan に新しい URL を登録（6件、2026-11-28）。そのとき勧められた2点を追加: `/favicon.ico`（Workers 版、64px の PNG）と、openapi.json の `info.contact`（持ち主の確認と連絡用）。

### v0.18（2026-11-26）

- Cloudflare Workers 版の入口を追加（`worker/index.ts`、`wrangler.toml`）。Vercel の Hobby プランは商用利用不可のため、無料の Workers へ移る準備。Hono と `@x402/hono` で、Vercel 版と同じ商品・料金所・売上記録・発見用ファイル（/SKILL.md、/llms.txt、/openapi.json、/.well-known/x402、/.well-known/ai-tool/<slug>.json）を出す。束の大きさは gzip で約448KB（無料プランの上限 3MB 以内）。
- 環境変数は Workers の vars（公開してよい値: X402_NETWORK・PAY_TO・BASE_BUILDER_CODE）と secrets（CDP_API_KEY_ID・CDP_API_KEY_SECRET・BASE_RPC_URL・NOTION_TOKEN）。PUBLIC_ORIGIN が未設定なら、最初のリクエストの URL を店の URL にする。
- 共通化: 店の URL は `publicOrigin()`（毎回読む）、入力の読み取りは `paid-route-core.ts`（Next に依存しない）、返事のあとの仕事は `background.ts`（Vercel は after、Workers は waitUntil）。料金所は `@x402/core/server` から作る。Vercel 版の動きは変わらない。
- SKILL.md の Seller Check の例は、この店自身の窓口の URL を毎回作る（置き場所が変わっても古い URL を指さない）。
- テスト `scripts/worker-test.ts` を追加（Workers 版の入口を外部に繋がずに確かめる）。

### v0.17（2026-11-25）

- x402 Seller Check が CDP の Bazaar（公開カタログ）を調べるようになった（`lib/products/x402-seller-check/catalog.ts`、結果の `bazaarListing`）。窓口が載っているか、掲載の価格・ネットワーク・payTo が実際の 402 と同じか、30日の呼び出し数と支払った人数。公開の検索 API（認証なし）を URL→ホスト名の順に引き、完全一致を探す。payTo での絞り込みは API 側で効かないため使わない。載っていなければ info（初回の決済前は載らないのが普通）、条件が古ければ warn、検索が答えなければ notMeasured。背景: x402 の売り手の困りごとの過半が「支払いは成功するのにカタログに出ない・消える・古い」（2026-11-25 の調査）。
- Bazaar の注意文で、足りないもの（入力例・入力の形・出力例）を名指しするようにした（以前は「入力の形か出力例」と曖昧だった）。
- 売上記録の区分に「巡回」を追加。2026-11-25 の調査で特定した巡回・検証用ウォレット17個からの支払いは、外部客ではなく「巡回」として書く（`isKnownCrawler`）。既存の2件（11/16 の外部客2人）も Notion 上で「巡回」に変更済み。
- SKILL.md に、Seller Check を「知らない売り手に払う前の事前確認」と「売り手が自分の掲載を確かめる」の両方に使える旨を追記。402 の説明文とマニフェストは変えていない（OpenSea の記録の更新は不要）。

### v0.16.1（2026-11-24）

- `/api/health` に `builderCode` を表示（設定値、形式違いなら `invalid`、未設定なら `unset`）。環境変数が本番に届いているかを外から確かめるため。

### v0.16（2026-11-24）

- Base Builder Code（ERC-8021）に対応（`lib/shop/builder-code.ts`）。環境変数 `BASE_BUILDER_CODE` に base.dev で取得した店のコードを入れると、402 の応答に `builder-code` 拡張が付き、CDP のファシリテーターが決済データに店のコード（`a`）を書き込む。Base の Builder Grant の申請条件で、App ランキングなどにも使われる。未設定・形式違い（小文字英数字と `_`、32文字まで）のときは何も付けず、これまで通り販売する。

### v0.15（2026-11-22）

- 結果の短時間の使い回し（`lib/shop/result-cache.ts`）。同じ商品・同じ入力の点検は 60 秒間、1回目の結果を返す（応答ヘッダー `x-cache: HIT`）。同時に来た同じ点検は1回で共有。エラーは使い回さない。料金は毎回いただき、結果の `checkedAt` は実際に点検した時刻のまま。x402 Seller Check は使い回さない（売り手の直し直後の確認を古い結果で混乱させないため）。エージェントのループで呼び出しが急増したときの RPC 消費と待ち時間を抑える準備。
- `/api/health` は RPC から最新ブロックを読めないとき 503 を返す（毎日の稼働確認が状態コードだけで異常に気づけるように）。
- 商品の出力・説明文・マニフェスト・402 応答は変更なし。

### v0.14（2026-11-22）

- 売上記録に「照会対象」（客が調べた NFT・トークンのアドレス、x402 の窓口 URL）を足す。品物を返すときに支払いの nonce と照会対象を覚え、決済後の売上記録で取り出す（`lib/shop/query-log.ts`）。URL は origin とパスだけを残す。Notion の売上記録に列「照会対象」を追加済み。リピート客が何を繰り返し調べているか、どの対象に照会が集まっているかを見るため。
- エージェント向けの案内 `/SKILL.md`（`/llms.txt` も同じ中身）を公開。支払いの方法、3商品の窓口・価格・入力、説明文に書けない補足（保有者の偏り、コーポレートアクションの停止）を載せる。PRODUCTS から作る。
- 商品の出力・説明文・マニフェスト・402 応答は変更なし。

### v0.13（2026-11-22）

- Mint Check: 保有者の偏りを点検。Alchemy の NFT API（getOwnersForContract）で保有者と枚数を取り、`mint.holderConcentration` に保有者数・上位1人と上位10人の割合・上位5人（オーナー／作成者なら印）を出す。上位1人が20%以上で `TOP_HOLDER_LARGE_SHARE`、11人以上いて上位10人が50%以上で `TOP10_HOLD_MAJORITY`。ERC-1155 は tokenId を指定するとその番号だけを数える。鍵は `BASE_RPC_URL` から作り、結果には出さない。Alchemy 以外の RPC、10万人を超える大きなコレクション、取得失敗のときは `notMeasured` に書いて点検は続ける。説明文・マニフェストは不変（OpenSea 933 のハッシュは変わらない）。テスト `scripts/holders-test.ts`。

### v0.12（2026-11-21）

- Tokenized Stock Check: 株式分割などのコーポレートアクションで Coinbase が立てる一時停止を点検。Coinbase のオラクル登録簿（`0x3f3E…5CaD`、Base 公式ドキュメントの "Onchain Registry"）から倍率と一時停止フラグを読み、`status.corporateActionPause` に出す。立っていれば `CORPORATE_ACTION_PAUSE`（価格は止まり、トークンの送金は止まらない）。このとき理由がわかるので `PRICE_FEED_STALE` は重ねない。登録簿にないトークンは `notMeasured` に書く。説明文・マニフェストは不変（OpenSea 946 のハッシュは変わらない）。
- 無料の確認窓口 `/api/health`（つながっている RPC の名前と最新ブロックだけを返し、鍵は返さない）。2026-11-21 から店専用の RPC（Alchemy）で読み取り。

### v0.11（2026-11-21）

- Tokenized Stock Check: 価格フィードの時間を修正。Chainlink の株価フィードは日曜20:00〜金曜20:00（NY）に時間外も含めて動くので、価格が止まるのは週末だけ。`market` に `feedWindowOpen` と `session`（regular／extended／weekend）を出し、`US_MARKET_CLOSED` を `PRICE_FEED_FROZEN_WEEKEND` に置き換え。送る側と受け取る側が同じポリシーのとき注意を1回にまとめた。説明文・マニフェストは不変。
- 商品一覧を x402 の検索サービス向けに公開: `/openapi.json`（各操作に `x-payment-info` と 402 応答）と `/.well-known/x402`。`PRODUCTS` から自動生成（`lib/shop/discovery.ts`、テスト `scripts/discovery-test.ts`）。

### v0.10（2026-11-20）

- 3号商品 Tokenized Stock Check を公開し、OpenSea にツール番号946で登録（ハッシュ 0x10f6f061…bc47）。試作（`lib/products/tokenized-stock-check/`、テスト `scripts/stock-check-test.ts`）。読み方は NVDAc と Dinari AAPL でチェーン上で確かめた。既存2商品の出力・マニフェストは変更なし。

### v0.9（2026-11-20）

- 本番の試し買い（Quacked Ops）で、公開RPCに読み取りを断られ保有枚数などが空になる問題を見つけて修正。コードにある関数だけ問い合わせ、大事な読み取りは1回やり直す。
- Mint Check に4つの点検を追加（`lib/products/mint-check/extras.ts`）。Surf の「2026年のBaseの手口」調査で、未対応だった項目を埋めた。新しい注意フラグ: `METADATA_ON_WEB_SERVER`・`ROYALTY_CHANGEABLE`・`ROLE_HELD_BY_SINGLE_KEY`・`ROLES_REMAIN_AFTER_RENOUNCE`・`INSIDERS_HOLD_LARGE_SHARE`。
- 返す中身に足しただけで、説明文・マニフェスト・Bazaar の例は変えていない。OpenSea のハッシュ（ツール番号933）はそのまま有効（ゴールデンテストで確認）。

### v0.8（2026-11-19）

- 2号商品 x402 Seller Check を追加し公開。OpenSea にツール番号945で登録（マニフェストのハッシュ 0xfa1935d1…11e5）（`lib/products/x402-seller-check/`）。Mint Check の説明・価格・マニフェストは変更なし（ゴールデンテストで確認）。
- テスト `scripts/seller-check-test.ts` を追加。Mint Check の本物の 402、実在の店から支払いなしで取得した条件、Mint Check 開発中に実際に起きた失敗（説明文 500 文字超、EIP-712 名の不一致）を再現して確かめる。

### v0.7（2026-11-18）

- 売上の記録を追加。決済が成立するたびに Notion の「売上記録」へ1行書く（`lib/shop/sales-log.ts`）。`NOTION_TOKEN` を入れると動き始める。
- 検査 `scripts/sales-test.ts` を追加し、`npm test` に含めた。Mint Check の出力（マニフェスト・402応答）は v0.5 から変わっていない。

### v0.6（2026-11-18）

- 店を「複数の商品を置ける店」に作り替えた。料金所・カタログ登録・マニフェストを共通部分（`lib/shop/`）にまとめ、商品は `lib/products/<slug>/` に置く形にした。
- Mint Check の出力（マニフェスト・Bazaar のルート設定・402 応答）が v0.5 と1文字も変わっていないことを検査で確認。マニフェストのハッシュは OpenSea 登録時の値（`0x16eb240c…`）のまま。
- 無料の商品一覧 `/api/products` を追加。マニフェストの場所を商品ごと（`/.well-known/ai-tool/<slug>.json`）にした。
- 新しい商品のひな形を作る `npm run new-product` と、全商品をまとめて検査する `npm test` を追加。

### v0.5（2026-11-16）

- OpenSea（ERC-8257）用のマニフェストを `/.well-known/ai-tool/mint-check.json` で公開するようにした。OpenSea 公式 SDK の検証に通ることを確認済み。
- POST（JSON 本文）でも呼べるようにした。支払いなしの POST にも402を返すことを確認済み。
- テスト用に `@opensea/tool-sdk` を開発用の依存に追加した（本番の動作には使わない）。

### v0.4（2026-11-16）

- カタログ用の表示名「Mint Check」と検索タグ5個（nft, pre-mint-check, contract-risk, base, rug-check）を追加した。
- ルートをパス付き（`/api/mint-check`）で登録するようにし、ログのワイルドカード警告をなくした。
- 402応答に表示名・タグが載ることを、代役のファシリテーターで確かめるテストを追加した（`scripts/route-test.ts`）。
- 2026-11-16 に Base 本番で初の決済（0.02 USDC、自分で購入）を確認。

### v0.3.2（2026-11-16）

- CDPに拒否された原因は、カタログ用の説明文が506文字で、CDPの上限（500文字）を超えていたこと。401文字に短縮した。
- 説明文が500文字を超えたら `scripts/config-test.ts` が失敗するようにした。

### v0.3.1（2026-11-16）

- ファシリテーターとのやり取りが失敗したとき、Vercel のログに `[facilitator-error]` として詳細を書き出すようにした。署名と認証ヘッダーは書き出さない。
- CDP経由の練習用購入は、支払いの形式が合わないという理由で拒否された（課金なし）。

### v0.3（2026-11-16）

- CDPのAPIキーを環境変数に入れると、Coinbaseのファシリテーターに自動で切り替わるようにした。
- 本番ネットワークで練習用ファシリテーターを指定した場合は、エラーにして課金しないようにした。
- 実機確認: Safeの内訳（4人中2人）が読めた。トークン番号1の発行数は、対象コントラクトに番号ごとの発行数を返す関数がなく読めなかった（`notMeasured` に記載される）。

### v0.2（2026-11-16）

- ERC-1155 の発行数を `tokenId` 指定で読めるようにした。
- 名前・シンボルが読めないとき、`notMeasured` に載せるようにした。
- オーナーが Safe のとき、承認に必要な人数と管理者の人数を返すようにした（`control.multisig`）。

### v0.1（2026-11-15）

- 最初の版。Base Sepolia で、支払いから結果の受け取りまで確認済み（2026-11-16）。

## この版の確認状況

- 型チェック、ビルド、全テストは通過済み。Mint Check のマニフェスト・402 は登録時と同じ（ゴールデンテスト）。
- x402 Seller Check の外への接続（実際の https 呼び出し）は、作業環境から外に出られないため本番で確認する。
- 公開後に、本番の 402 応答と OpenSea の検証表示が変わっていないことを確認する。

## 既知の制約

- そのチェーンでまだ使われていないスマートウォレット（Base Account など）からの支払いは、練習用ファシリテーターに拒否されます（`eip6492_factory_not_allowed`）。買い手側がそのチェーンで一度取引をすれば通ります。
