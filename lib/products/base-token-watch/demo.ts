/** 公開ブロックの記録を本体の判定で再生する。財布やRPCへ接続しない。 */
import { publicOrigin } from "../../shop/catalog";
import { compare, PRICE } from "./watch";
import { watchSample } from "./product";
import snapshots from "./sample.json";

export function demo(request: Request) {
  const url = new URL(request.url);
  const ja = url.searchParams.get("lang") === "ja";
  const t = (en: string, jp: string) => (ja ? jp : en);
  const origin = publicOrigin();
  if (!/^https?:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(origin))
    return new Response("Invalid public origin", { status: 500 });
  const sample = watchSample(origin, url.searchParams.get("ref"));
  const { address, ref } = sample.request;
  const [a, b] = snapshots;
  const options = [
    ["100", "1%"],
    ["10", "0.1%"],
    ["0", t("Any change", "増減すべて")],
    ["off", t("Ignore supply", "供給量を除く")],
  ];
  const rows = options.map(([supplyBps]) => {
    const { status, body } = compare({ address, ref, sinceBlock: a.block.number, supplyBps }, a, b);
    const first = compare({ address, ref, supplyBps }, a, b).body;
    const params = new URLSearchParams({ address, supplyBps, ref });
    return { status, body, first, curl: "curl -i '" + origin + "/api/base-token-watch?" + params + "'" };
  });
  const safe = (v: unknown) => JSON.stringify(v).replaceAll("<", "\\u003c");
  const delta = sample.historicalResponse.supplyDelta as { percentTruncated6: string; units: string };
  const move = Number(delta.units).toLocaleString("en-US", { maximumFractionDigits: 6 });
  const price = PRICE.slice(1) + " USDC";
  const html = `<!doctype html>
<html lang="${ja ? "ja" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Base Token Watch · ${t("Free replay", "無料デモ")}</title>
<meta name="description" content="${t("See when a Base token change triggers a charge. Replay real USDC data without a wallet.", "BaseのUSDCの実例で、どの変化が再照会の課金対象になるか無料で試せます。")}">
<style>
*{box-sizing:border-box}
body{margin:0;background:#f4f6fa;color:#132c45;font:16px/1.62 system-ui,"Yu Gothic",sans-serif;font-variant-numeric:tabular-nums}
main{margin:auto;max-width:970px;padding:24px 32px 46px}
header,.line,nav{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
header{padding-bottom:18px;border-bottom:1px solid #d5dfeb}
.logo{display:flex;align-items:center;gap:10px;font-size:18px;letter-spacing:-.4px}
a,summary{color:#164fcc;text-underline-offset:4px}
.lang{font-size:14px;text-decoration:none;background:white;border:1px solid #cfdaee;padding:4px 12px;border-radius:20px}
h1,h2,p{margin:0}
h1{font-size:clamp(25px,4vw,38px);line-height:1.35;letter-spacing:-.04em;margin:25px 0 8px;text-wrap:balance}
h2{font-size:19px;letter-spacing:-.02em}
small,.hint,footer{color:#52677b;font-size:14px}
.prices{padding-left:14px;border-left:3px solid #1449e2;margin-top:16px;display:flex;gap:24px;font-size:15px;flex-wrap:wrap}
section{border-radius:17px;background:white;border:1px solid #d5dfeb;overflow:hidden;margin:20px 0}
article{padding:22px 26px}
.hero{background:#092745;color:white}
.hero small,.hero a{color:#c4d9f1}
.hero .num{font-size:clamp(25px,5vw,46px);font-weight:650;letter-spacing:-.04em;line-height:1.3}
.hero span{font-size:16px;color:#c4d9f1}
.hero .diff{margin:12px 0 14px}
.hero .controls{border-top:1px solid #39556f;padding-top:12px}
.chip{background:#183e5f;color:#ddecff;padding:4px 12px;border-radius:8px}
button,summary{cursor:pointer}
.entry{margin-top:14px;display:flex;align-items:center;gap:9px}
input{box-sizing:border-box;min-width:0;flex:1;border:1px solid #b8cadd;border-radius:8px;font:15px ui-monospace,monospace;padding:11px 9px;color:#16375d}
input[aria-invalid=true]{border-color:#ac2727}
button:disabled{cursor:default;color:#758295;background:#e7ecf1}
#reset{font-size:14px;padding:7px 12px}
#warn{color:#a12624;margin-top:6px;font-size:14px}
#nextInfo{font-size:14px;margin-top:5px}
#curl:empty{display:none}
#curl{word-break:break-all}
#quoteHelp{margin-top:9px}
#quoteHelp,footer{overflow-wrap:anywhere}
#quote h2{font-size:18px}
#quote .line{gap:6px}
@media(max-width:480px){.entry{flex-wrap:wrap}input{flex-basis:100%;font-size:16px}#reset{padding:4px 10px}}
button{font:inherit;font-size:15px;color:#132c45;border:1px solid #bacbdb;background:white;padding:8px 16px;border-radius:9px}
button:hover{border-color:#1552da}
button[aria-pressed=true]{background:#154adc;color:white;border-color:#154adc}
nav{justify-content:flex-start;margin:12px 0 16px}
#result{background:#e4f6ef;color:#065445;border-radius:11px;padding:14px 18px;margin-bottom:10px}
#result[data-hit=yes]{background:#edf2ff;color:#133e99}
#cost{font-size:24px}
#why{margin-top:4px}
details{margin-top:12px}
summary{width:fit-content}
pre{white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto;max-height:365px;font:13px/1.6 ui-monospace,monospace;padding:14px;background:#eff3f8;border-radius:9px}
#copy{font-size:14px;padding:5px 12px}
@media(max-width:620px){
main{padding:15px 12px 32px}
article{padding:16px}
header{padding-bottom:12px}.logo{font-size:16px}
h1{margin-top:18px}h2{font-size:17px}
.prices{display:block;padding-left:10px;font-size:14px}
.hero span{font-size:13px}.hero .diff{gap:6px}.hero .num{font-size:clamp(22px,7.3vw,32px)}.chip{padding:1px 8px;font-size:14px}
.line{gap:6px}
nav{display:grid;grid-template-columns:1fr 1fr;gap:6px}
button{padding:8px 4px;font-size:14px}
#result{padding:11px 12px}#cost{font-size:20px}#code{font-size:14px}
}
</style></head>
<body><main>
<header><b class="logo"><svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#154adc"/><path d="M4 17h6l4-9 4 16 4-10 2 3h4" fill="none" stroke="white" stroke-width="2.4" stroke-linejoin="round"/></svg>Base Token Watch</b><a class="lang" href="?lang=${ja ? "en" : "ja"}&amp;ref=${ref}">${t("日本語", "English")}</a></header>
<h1>${t("Would this change trigger a charge?", "どんな変化で再照会の料金がかかる？")}</h1>
<p class="hint">${t("Track changes in Base ERC-20 controls and total supply. Free USDC replay, no wallet needed.", "Baseのトークンの管理権限や発行量を2時点で比べます。USDCの無料デモにウォレットは不要です。")}</p>
<div class="prices"><p><b>${t("Initial report", "初回レポート")}</b>　${price}</p><p><b>${t("Follow-up using next", "再照会（next 使用）")}</b>　${t(price + " per match, otherwise free", "条件一致で " + price + "、該当なしは無料")}</p></div>
<section>
<article class="hero">
<div class="line"><b>Base USDC · ${t("Net supply change", "総発行量の純増減")}</b><small>2026-12-29 → 12-30 · 14:46 UTC</small></div>
<div class="line diff"><div><strong class="num">${move}</strong> <span>USDC</span></div><b class="chip">${delta.percentTruncated6}%</b></div>
<div class="line controls"><small>${t("Owner, pause state, proxy slots and decimals unchanged", "所有者・停止状態・プロキシ・小数桁は変化なし")}</small><small><a href="${sample.evidence[0]}">#${a.block.number}</a> → <a href="${sample.evidence[1]}">#${b.block.number}</a></small></div>
</article>
<article>
<h2>${t("Choose a net supply threshold", "発行量の変化を拾う条件")}</h2>
<nav aria-label="${t("Supply threshold", "発行量の条件")}">${options.map(([, label], i) => '<button aria-pressed="' + (i === 0) + '">' + label + "</button>").join("")}</nav>
<div id="result" aria-live="polite"><div class="line"><strong id="cost">0 USDC</strong><b id="code">404 · NO_MATCH</b></div><p id="why"></p><p id="nextInfo"></p></div>
<p class="hint">${t("Control or decimal changes always qualify. On no match, keep the earlier baseline to accumulate smaller net changes.", "管理項目や小数桁の変更は常に対象です。該当なしの場合は基準を動かさず、次回も同じ時点からの純増減を比べます。")}</p>
<details><summary>${t("Inspect the replayed JSON", "再照会の回答を見る（JSON）")}</summary><pre id="json"></pre></details>
</article></section>
<section><article id="quote">
<div class="line"><h2>${t("Build a quote request", "見積もり用コマンドを作る")}</h2><button id="copy">${t("Copy curl", "コピー")}</button></div>
<div class="entry"><input id="address" spellcheck="false" autocomplete="off" aria-label="${t("Base token contract address", "Baseのトークンのコントラクトアドレス")}" value="${address}"><button id="reset">${t("Use USDC", "USDCに戻す")}</button></div>
<p class="hint" id="quoteHelp">${t("Paste your Base token contract address. This only changes the command on this device. The replay stays on USDC.", "Baseのトークンのコントラクトアドレスを入力できます。端末内でコマンドだけを変更します。デモのデータはUSDCのままです。")}</p>
<p id="warn" role="alert" hidden>${t("Enter a nonzero address with 0x and 40 hex digits.", "0xから始まる40桁の16進数を入力してください。ゼロアドレスは使えません。")}</p>
<pre id="curl"></pre>
<p class="hint">${t("Plain curl only requests a price (HTTP 402). An x402 client must authorize each call.", "通常のcurlは見積もり（HTTP 402）だけです。実際に照会するには、毎回x402対応クライアントで承認します。")}</p>
<p style="margin-top:12px">${t("An initial report compares the safe block with 432,000 blocks earlier and costs " + price + " even if unchanged. For follow-ups, POST the returned next object as the entire body. Omitting it restarts initial pricing.", "初回はBaseのsafeブロックと432,000ブロック前を比較し、変化がなくても " + price + " かかります。再照会では回答の next をそのままPOSTの本文にします。省略すると再び初回料金がかかります。")}</p>
<details><summary>${t("Inspect the USDC initial report", "USDCの初回回答を見る（JSON）")}</summary><pre id="first"></pre></details>
</article></section>
<footer>${t("On-demand comparisons only. Reversals between blocks, custom roles and changes inside a beacon may be missed. No safety verdict. Confirm settlement before retrying an uncertain payment.", "照会した2時点の比較です。途中で戻った変更、独自権限、ビーコンの内部変更は見逃す場合があります。安全性の判定はしません。決済結果が不明なときは再署名前に支払い状況を確認してください。")}</footer>
</main><script>
const rows=${safe(rows)},byId=id=>document.getElementById(id);
const options=[...document.querySelectorAll("nav button")];
const label=byId("copy").textContent;
const token=byId("address"),usdc="${address}";
let current=0;
function quote(){
 const v=token.value.trim();
 const valid=/^0x[0-9a-fA-F]{40}$/.test(v)&&!/^0x0{40}$/.test(v);
 token.setAttribute("aria-invalid",String(!valid));
 byId("warn").hidden=valid;
 byId("copy").disabled=!valid;
 byId("curl").textContent=valid?rows[current].curl.replace(usdc,v):"";
 byId("copy").textContent=label;
}
token.oninput=quote;
byId("reset").onclick=()=>{token.value=usdc;quote()};
function select(i){
 const r=rows[i],ok=r.status===200;
 options.forEach((b,k)=>b.setAttribute("aria-pressed",String(k===i)));
 byId("cost").textContent=ok?"${price}":"0 USDC";
 byId("code").textContent=ok?"200 · MATCH":"404 · NO_MATCH";
 byId("result").dataset.hit=ok?"yes":"no";
 byId("why").textContent=${safe(ja ? ["純減は1％未満です。再照会は無料です。", "純減が0.1％を超えたため、発行量の変化が課金対象です。", "増減があれば、変化の大きさにかかわらず対象です。", "管理項目と小数桁に変化はありません。"] : ["The decrease was under 1%. No settlement.", "The decrease exceeded 0.1%. Supply change qualifies.", "Any nonzero movement qualifies.", "No control or decimal changes."])}[i];
 byId("json").textContent=JSON.stringify(r.body,null,2);
 byId("first").textContent=JSON.stringify(r.first,null,2);
 byId("nextInfo").textContent=(ok?"${t("New baseline", "次回はここから比較")}":"${t("Keep baseline", "比較基準を維持")}")+"  #"+r.body.next.sinceBlock;
 current=i;
 quote();
}
options.forEach((b,i)=>b.onclick=()=>select(i));
select(0);
byId("copy").onclick=async()=>{
 try{await navigator.clipboard.writeText(byId("curl").textContent);byId("copy").textContent="${t("Copied", "コピーしました")}"}
 catch{const r=document.createRange();r.selectNodeContents(byId("curl"));const s=window.getSelection();s.removeAllRanges();s.addRange(r);byId("copy").textContent="${t("Select & copy", "選択してコピー")}"}
};
</script></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
      "content-security-policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
