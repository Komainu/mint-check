import { historical } from "./product";
import { USDC, PRICE } from "./input";

// すべて端末内で処理する。外部リンクは検査済みの取引番号と固定の送信先で作る。
export function demo(req: Request) {
  const ja = new URL(req.url).searchParams.get("lang") === "ja";
  const t = (j: string, e: string) => (ja ? j : e);
  const cost = PRICE.slice(1);
  const html = String.raw`<!doctype html>
<html lang="${t("ja", "en")}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Base USDC Reconcile · ${t("送金候補を探す", "Transfer lookup")}</title>
<style>
*{box-sizing:border-box}body{--ink:#112f37;--quiet:#50676d;--line:#d8e2df;--leaf:#006751;margin:0;color:var(--ink);background:#f4f6f2;font:15px/1.65 system-ui,"Noto Sans CJK JP",sans-serif}
main,header{width:min(100% - 44px,930px);margin:auto}header,.row,.tabs,.tools,.title,.item,.stats,.legend{display:flex;align-items:center;gap:12px;flex-wrap:wrap}header{justify-content:space-between;padding:24px 0 20px;border-bottom:1px solid var(--line);font-size:14px;font-weight:720}
.brand{display:flex;align-items:center;gap:10px}.mark{width:30px;height:30px;background:#12383e;border-radius:9px;padding:6px;display:flex;align-items:center;justify-content:space-evenly}.mark i{height:10px;width:3px;background:#92ffd2;border-radius:3px}.mark i:nth-child(2){height:18px}
main{padding:34px 0 55px}h1,h2,p{margin:0}h1{font-size:clamp(28px,4.35vw,43px);line-height:1.3;letter-spacing:-.045em}h2{font-size:19px;letter-spacing:-.02em}
a{color:var(--leaf);text-underline-offset:4px}a:hover{text-decoration-thickness:2px}
.lead{margin:10px 0 24px;font-size:16px;color:var(--quiet)}.label{display:inline-block;font-size:12px;letter-spacing:.1em;text-transform:uppercase;font-weight:750;color:var(--leaf);margin-bottom:10px}
.panel{padding:26px 30px;background:#102f38;color:#f5fffb;border-radius:20px;box-shadow:0 10px 24px -16px #03242d70}
.row,.title,.legend{justify-content:space-between}.tag{font-size:13px;letter-spacing:.04em;padding:4px 11px;border-radius:6px;color:#99f4ce;background:#1d4d4d;font-weight:650}
code,pre,.mono,.legend,.stats strong,.num{font-family:ui-monospace,"SFMono-Regular",Consolas,monospace;font-variant-numeric:tabular-nums}
.mono{font-size:14px;color:#d3edeb}.stats{gap:8px;align-items:baseline;margin:14px 0 9px}.stats strong{font-size:52px;line-height:1;color:#9dfbd3;letter-spacing:-.04em}.stats b{font-size:20px}.stats span{margin-left:auto;font-size:14px;color:#dbf4ef}
button,.file,input{font:inherit;border:1px solid #c1d5cf;background:white;color:var(--leaf);font-weight:650;border-radius:9px;padding:8px 14px;cursor:pointer;min-height:42px;font-size:14px}
button:hover,.file:hover{background:#e5f4ef}button:disabled{opacity:.55;cursor:default}button:focus-visible,a:focus-visible,summary:focus-visible,input:focus-visible,.file:focus-within{outline:3px solid #e7a243;outline-offset:3px}
.tabs{gap:7px;flex-wrap:nowrap}.tabs button{background:#21434b;color:white;border:1px solid #49656b;flex:1;white-space:nowrap;padding:9px}.tabs button[aria-pressed=true]{background:#a5f7d4;color:#0f383d;border-color:transparent}.tabs button:hover{border-color:#afffd9}
#chart{display:block;width:100%;height:66px;margin-top:10px}.legend{color:#c9dfdf;font-size:12px;margin:3px 0 15px}
.panel details{font-size:13px;color:#daedee;margin-top:15px}.panel summary{cursor:pointer}code,pre,.break{overflow-wrap:anywhere;white-space:pre-wrap}
.note{border-left:3px solid #d89b36;padding:2px 0 2px 14px;margin:22px 0 28px;color:#61441e;font-size:14px}.note strong{display:block;color:#493319;font-size:15px}
.card{background:white;border:1px solid var(--line);border-radius:16px;padding:22px 26px;margin:16px 0}.item{border-top:1px solid #e2eae7;padding:13px 0;gap:14px}.item:last-child{padding-bottom:0}.item a{white-space:nowrap;margin-left:auto;font-size:14px;font-weight:650}.title{padding-bottom:15px}.num{font-weight:600;font-size:15px;font-variant-numeric:tabular-nums}.diff{color:var(--leaf);font-size:13px;background:#dfF5eb;border-radius:5px;min-width:60px;text-align:center;padding:3px 6px}.hash{flex:1;font-size:13px}.small,small{color:var(--quiet);font-size:13px}.tools{gap:8px}.tools button,.file{font-size:13px}.file{position:relative;overflow:hidden;display:inline-block}.file input{position:absolute;inset:0;opacity:0;max-width:100%;width:100%}
summary{font-weight:650;cursor:pointer}details p{margin-top:10px}pre{background:#eef5f1;border-radius:9px;padding:14px;font-size:13px;line-height:1.5}#err{color:#912a00;font-weight:650}.card .row{margin-top:8px}.card p{margin:7px 0}.more{width:100%;margin-top:15px}.bottom{margin-top:19px}.bottom .tools{margin:10px 0}.form{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:14px}.form label{font-size:13px;font-weight:600;min-width:0}.form input{width:100%;display:block;color:var(--ink);cursor:text;font-size:14px;font-weight:400;min-width:0}.form input:invalid{border-color:#b44416}
@media(max-width:675px){main,header{width:calc(100% - 32px)}header{font-size:12px;padding:15px 0;gap:5px}main{padding:23px 0}.panel,.card{padding:17px}.lead{font-size:14px;margin:8px 0 18px}.tag{font-size:12px}.mono{font-size:12px}.stats strong{font-size:42px}.stats b{font-size:16px}.stats span{font-size:13px}.tabs button{font-size:13px;padding:8px 3px}.item{display:grid;grid-template-columns:auto auto 1fr;gap:7px 10px}.hash{grid-row:2;grid-column:1/-1}.item a{grid-column:3;grid-row:1}.title{gap:8px}.form{grid-template-columns:1fr}.card .tools{width:100%}.tools button,.file{padding:8px 11px}.legend{font-size:11px}.note{margin:18px 0}.brand{gap:6px}.mark{width:24px;height:24px;padding:4px}h2{font-size:17px}.label{font-size:11px}}

h1{text-wrap:balance}.lead{margin-bottom:10px}.price{display:flex;align-items:center;gap:6px 14px;flex-wrap:wrap;font-size:14px;margin:0 0 20px}.price a,.price b,.card p b{white-space:nowrap}.price a{font-weight:650}
.item button{min-height:36px;padding:6px 10px;font-size:13px}.draft{flex-basis:100%;font-size:13px;grid-column:1/-1;min-width:0}.draft textarea{padding:12px;width:100%;resize:vertical;font:13px/1.6 system-ui;color:#12383e;background:#f4f7f6;border:1px solid var(--line);border-radius:9px;overflow-wrap:anywhere}.draft span{margin-left:10px;font-size:12px}.panel .scope{margin-top:12px;font-size:13px;color:#cef4e6}#filter{display:block;width:100%;margin-top:7px;cursor:text}#filter:invalid{border:2px solid #f59d63}.card .title .tools{width:auto}.bottom{scroll-margin:20px}#buy{scroll-margin:18px}.label{text-wrap:balance}.hint{margin:6px 0;font-size:13px;color:var(--quiet)}.item .hash{overflow-wrap:anywhere}
@media(max-width:675px){html[lang=ja] h1{font-size:clamp(21px,7.4vw,33px)}.item{grid-template-columns:75px 63px minmax(0,1fr)}.item button{grid-column:3;grid-row:2;justify-self:end}.item .hash{grid-column:1/3;font-size:12px}.item a{font-size:13px}.draft button{grid-column:auto;grid-row:auto}.price{font-size:13px;gap:4px 12px;margin-bottom:15px}.tools button{min-height:36px;padding:6px 10px}.title{padding-bottom:10px}#chart{height:66px}.num{font-size:14px}}
@media(max-width:360px){.panel .row{gap:6px}.mono{font-size:11px}.tag{padding:3px 6px;font-size:11px}.panel,.card{padding:14px}.stats span{font-size:12px}.item{gap:6px}.item a{font-size:12px}.diff{min-width:48px}.item .hash{font-size:11px}.item button{font-size:12px;padding:5px 6px}}
</style></head><body>
<header><div class="brand"><span class="mark" aria-hidden="true"><i></i><i></i><i></i></span>Base USDC Reconcile</div><a id="lang" href="?lang=${t("en", "ja")}">${t("English", "日本語")}</a></header>
<main>
<span class="label">${t("無料デモ　/　ウォレット接続不要", "Free demo · No wallet needed")}</span>
<h1>${t("取引番号なしで送金を探す", "Lost the transaction hash?")}</h1>
<p class="lead">${t("受取先・金額・時刻から、BaseのUSDC送金を照合。時間幅を変えて候補を絞れます。", "Find Base USDC transfers by recipient, amount and time. Narrow the interval to filter the list.")}</p>
<div class="price"><b>${t("照合1回", "Per report")} ${cost} USDC</b><span>${t("候補0件なら無料", "No match, no charge")}</span><a href="#buy">${t("APIの使い方", "Use the API")} ↓</a></div>
<noscript>${t("デモの操作にはJavaScriptを有効にしてください。", "Enable JavaScript to use the interactive demo.")}</noscript>
<section class="panel">
<div class="row"><span class="tag" id="badge"></span><span class="mono" id="when"></span></div>
<div class="stats" aria-live="polite"><strong id="count"></strong><b id="unit"></b><span id="total"></span></div>
<svg id="chart" aria-hidden="true"></svg>
<div class="legend"><span id="left"></span><span id="center"></span><span id="right"></span></div>
<div id="tabs" class="tabs" role="group" aria-label="${t("時間幅", "Time window")}"></div>
<p class="scope" id="guide"></p><details><summary id="scope"></summary><p id="who" class="break"></p>
<label class="scope">${t("送金元でさらに絞る（端末内・任意）", "Filter by sender locally (optional)")}<input id="filter" pattern="0x[0-9a-fA-F]{40}" placeholder="0x…" maxlength="42" autocomplete="off"></label>
</details>
</section>
<div class="note" role="status"><strong id="advice"></strong>${t("送金記録だけでは注文の決済や納品は確認できません。再送金する前に、元の注文と販売者の記録を照合してください。", "Transfer logs cannot confirm an order or delivery. Check your original order with the seller before paying again.")}</div>
<section class="card">
<div class="title"><h2>${t("指定時刻に近い順", "Closest in time")}</h2><div class="tools"><button id="csv">${t("CSVを保存", "Save CSV")}</button></div></div>
<div id="rows"></div><button class="more" id="more">${t("続きを表示", "Show more")}</button>
</section>
<section class="card bottom">
<h2>${t("取得済みの結果を無料で絞り込む", "Filter a saved report for free")}</h2>
<p class="small">${t("このAPIの結果JSONだけを選択してください。ファイルはこの端末内で処理します。署名や秘密鍵は不要です。", "Open only the JSON report from this API. It stays on this device. Do not provide signatures or keys.")}</p>
<div class="tools"><label class="file">${t("結果JSONを開く", "Open report JSON")}<input id="file" type="file" accept=".json,application/json"></label><button id="reset">${t("実例に戻す", "Restore demo")}</button></div>
<p role="alert" id="err"></p>
</section>
<section class="card" id="buy">
<h2>${t("自分の送金を照合する", "Search your own transfers")}</h2>
<p>${t("候補1〜100件をまとめて", "Per successful report with 1–100 candidates")} <b>${cost} USDC</b> · x402</p>
<p class="small">${t("検索には事前承認が必要です。候補なし、件数超過、データ待ち、取得エラーでは決済しません。署名後に通信が途切れたら、再承認の前に決済状況を確認してください。", "Authorize the lookup first. No settlement for no matches, too many results, a pending interval or a data error. If a signed request is interrupted, check settlement separately.")}</p>
<details><summary>${t("無料見積もり用のコマンドを作る", "Build a free quote command")}</summary>
<p class="small">${t("入力はこの端末内で処理します。コマンドを実行すると、条件が店に送られ、HTTP 402 で料金が返ります。購入は別途承認が必要です。", "Build locally. Running the command sends the fields to the shop for an unsigned HTTP 402 quote. Purchase requires separate authorization.")}</p>
<div class="form">
<label>${t("受取先", "Recipient")} · payTo<input id="recipient" placeholder="0x…" autocomplete="off" maxlength="42" required></label>
<label>${t("金額", "Amount")} · USDC<input id="amount" inputmode="decimal" required placeholder="0.002"></label>
<label>${t("おおよその送金時刻（日本時間）", "Approximate time (UTC)")}<input id="at" type="datetime-local" step="1" required></label>
<label>${t("前後の秒数（1〜300）", "Seconds each side (1–300)")}<input id="radius" type="number" min="1" max="300" value="30" required></label>
<label>${t("送金元（任意）", "USDC sender (optional)")}<input id="sender" placeholder="0x…" maxlength="42" autocomplete="off"></label>
</div><pre id="cmd"></pre>
</details>
</section>
<p class="small">Base · USDC · ${t("検索開始は2026年11月6日 UTC 以降。終了時刻は含みません。発行・自己送金は対象外です。", "Windows start on or after Nov 6, 2026 UTC. End time exclusive. Mints and self-transfers excluded.")}</p>
</main>
<script>
"use strict";
const $=id=>document.getElementById(id),ja=${ja},t=(a,b)=>ja?a:b;
const example=${JSON.stringify(historical())};
let report=example,radius=30,limit=5,shown=[],sampleMode=true;
const addr=s=>typeof s==="string"&&/^0x[0-9a-fA-F]{40}$/.test(s)&&!/^0x0{40}$/.test(s);
const amount=s=>typeof s==="string"&&/^(0|[1-9][0-9]{0,11})([.][0-9]{1,6})?$/.test(s)&&Number(s)>0;
const fmt=(s)=>new Date(Date.parse(s)+(ja?32400000:0)).toISOString().slice(0,19).replace("T"," ");
const zone=ja?" JST":" UTC";
const short=s=>s.slice(0,9)+"…"+s.slice(-7);
const diff=n=>(n>0?"+":"")+n+t(" 秒","s");
function show(){
 const demo=report===example,max=report.radiusSec;
 const sender=$("filter").value.toLowerCase();
 const matches=x=>x.offsetSec>=-radius&&x.offsetSec<radius&&(!sender||sender===x.sender.toLowerCase());
 shown=report.candidates.filter(matches);
 $("unit").textContent=t("件の候補",shown.length===1?"candidate":"candidates");
 $("count").textContent=shown.length;
 $("total").textContent=t("1件 ","Each ")+report.amountUsdc+" USDC";
 $("badge").textContent=demo?t("公開記録の実例","Historical data"):t("読込結果・未検証","Imported · unverified");
 $("when").textContent=fmt(report.at)+zone;
 $("center").textContent=fmt(report.at).slice(11)+zone;
 $("left").textContent=diff(-max);$("right").textContent=diff(max);
 $("scope").textContent=t("受取先 ","To ")+short(report.recipient)+" · "+t("全","")+report.count+t("件"," total");
 $("guide").textContent=demo?(radius===5?t("時間幅を広げると、同じ2者間の同額送金がほかにも見つかります。","Widen the window to see other identical transfers."):t("「±5秒」を選ぶと1件に絞れます。黄色の印は同じ秒の複数送金です。","Choose ±5 sec to see one candidate. Gold marks multiple transfers in the same second.")):t("絞り込みは無料です。元の照合範囲を超えて検索するには再照会が必要です。","Filter for free within the original report. A wider search requires a new lookup.");
 if(sender)$("guide").textContent=t("送金元の絞り込みを適用中","Filtering by sender");
 $("who").textContent=t("受取先 ","To ")+report.recipient+" / "+t("送金元 ","From ")+(report.sender||t("指定なし","any"))+" / "+t("基準 ","Center ")+report.at;
 $("advice").textContent=shown.length>1?t("複数の候補があります。時刻と送金元を確認してください。","Multiple candidates. Compare times and senders."):shown.length?t("候補は1件です。注文との一致は未確認です。","One candidate. Order match unconfirmed."):t("この時間幅では0件です。未払いとは判断できません。","No candidates in view. Nonpayment is unproven.");
 $("tabs").replaceChildren();
 const options=[...new Set([max,...[300,30,5].filter(n=>n<max)])];
 if(options.length<3&&max!==300)options.push(...[Math.floor(max/2),1].filter(n=>n>0&&!options.includes(n)));
 for(const n of [...new Set(options)].sort((a,b)=>b-a)){
 const btn=document.createElement("button");btn.setAttribute("aria-pressed",String(radius===n));btn.textContent="±"+(n===300?t("5分","5 min"):n+t("秒"," sec"));
 btn.onclick=()=>{radius=n;limit=5;show();$("tabs").querySelector('[aria-pressed=true]').focus({preventScroll:true})};
 $("tabs").append(btn);
 }
 const chart=$("chart");chart.replaceChildren();
 function rect(x,y,w,h,c){
 const elem=document.createElementNS("http://www.w3.org/2000/svg","rect");
 for(const [key,val] of Object.entries({x:x+"%",y,width:w+"%",height:h,fill:c,rx:1}))elem.setAttribute(key,val);
 chart.appendChild(elem);
 }
 rect(50-50*radius/max,0,100*radius/max,65,"#20544f");
 rect(0,32,100,1,"#497079");
 const stack=new Map();
 for(const event of report.candidates){
 const n=event.offsetSec,active=matches(event);
 const x=Math.max(.3,Math.min(99.7,50+50*n/max));
 const layer=stack.get(n)||0;if(active)stack.set(n,layer+1);
 if(layer===0||active)rect(x-.18,active?10:21,.36,active?45:23,active?"#91fbd0":"#63828a");
 if(layer>0&&active)rect(x-.55,3,.9,5,"#f8ce7d");
 }
 rect(49.93,0,.14,66,"#f7fffb");
 if(sender&&!addr(sender))$("advice").textContent=t("送金元は0xから始まる42文字で入力してください。","Enter a full sender address beginning with 0x.");
 $("csv").disabled=!shown.length;
 $("rows").replaceChildren();
 for(const r of shown.slice(0,limit)){
 const item=document.createElement("div");item.className="item";
 function add(tag,cls,text){const el=document.createElement(tag);el.textContent=text;el.className=cls;item.appendChild(el);return el;}
 add("span","num",fmt(r.time).slice(11));add("span","diff",diff(r.offsetSec));
 const h=add("code","hash",short(r.txHash)+"  ·  log "+r.logIndex+(report.sender?"":"  ·  "+short(r.sender)));h.title=r.txHash+" / "+r.sender;
 const link=add("a","","BaseScan ↗");link.target="_blank";link.rel="noopener noreferrer";link.href="https://basescan.org/tx/"+r.txHash+"#eventlog";
 const btn=add("button","",t("確認文","Draft"));btn.setAttribute("aria-expanded","false");
 btn.setAttribute("aria-label",t("確認文を作る ","Prepare a message for ")+short(r.txHash)+" log "+r.logIndex);
 btn.onclick=()=>{
 const old=item.querySelector(".draft");if(old){old.remove();btn.setAttribute("aria-expanded","false");return;}
 btn.setAttribute("aria-expanded","true");
 const wrap=add("div","draft",""), msg=document.createElement("textarea");
 msg.rows=10;msg.readOnly=true;msg.setAttribute("aria-label",t("販売者への確認文","Draft for the seller"));
 msg.value=[...(sampleMode?[t("【実例・送信しないでください】","SAMPLE ONLY — DO NOT SEND")]:[]),
 t("注文番号［記入］について、次の送金候補が注文と一致するか、決済状況と納品状況をご確認いただけますか。","Could you check whether this transfer matches order [insert ID], and confirm settlement and delivery?"),
 "Base / "+report.amountUsdc+" USDC",r.time,"From "+r.sender,"To "+report.recipient,"Tx "+r.txHash,"Log "+r.logIndex+" / Block "+r.block].join("\n");
 const copy=document.createElement("button"),status=document.createElement("span");
 copy.textContent=t("文面をコピー","Copy draft");status.setAttribute("role","status");
 status.textContent=t("送信はしません","Nothing sent");
 copy.onclick=async()=>{try{await navigator.clipboard.writeText(msg.value);status.textContent=t("コピーしました","Copied");}
 catch{msg.select();status.textContent=t("選択した文面をコピーしてください","Copy the selected text");}};
 wrap.append(msg,copy,status);msg.style.height=(msg.scrollHeight+4)+"px";
 };
 $("rows").append(item);
 }
 $("more").hidden=shown.length<=limit;
}
$("more").onclick=()=>{limit+=10;show()};
$("filter").oninput=()=>{limit=5;show()};
$("reset").onclick=()=>{$("filter").value="";report=example;sampleMode=true;radius=30;limit=5;$("err").textContent="";show()};
$("csv").onclick=()=>{
 const lines=["utc,offset_sec,usdc,sender,recipient,block,tx_hash,log_index,order_settlement,delivery",...shown.map(r=>[r.time,r.offsetSec,report.amountUsdc,r.sender,report.recipient,r.block,r.txHash,r.logIndex,"unknown","unknown"].join(","))];
 const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([lines.join("\r\n")],{type:"text/csv;charset=utf-8"}));a.download="base-usdc-"+(sampleMode?"sample-":"")+radius+"s.csv";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500);
};
const validTime=s=>typeof s==="string"&&/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s)&&new Date(s).toISOString()===s.replace("Z",".000Z");
function validate(d){
 const nat=n=>Number.isSafeInteger(n)&&n>=0;
 if(d.chainId!==8453||d.asset!=="${USDC}"||!addr(d.recipient)||!(d.sender===null||addr(d.sender))||!amount(d.amountUsdc)||!validTime(d.at)||!nat(d.radiusSec)||d.radiusSec<1||d.radiusSec>300||!Array.isArray(d.candidates)||d.count!==d.candidates.length||!d.count||d.count>100)throw Error();
 for(const r of d.candidates){
 if(!addr(r.sender)||(d.sender&&r.sender!==d.sender)||!nat(r.block)||!nat(r.logIndex)||typeof r.txHash!=="string"||!/^0x[0-9a-fA-F]{64}$/.test(r.txHash)||!validTime(r.time)||!Number.isInteger(r.offsetSec)||Date.parse(r.time)-Date.parse(d.at)!==1000*r.offsetSec||r.offsetSec< -d.radiusSec||r.offsetSec>=d.radiusSec) throw Error();
 }
 d.candidates.sort((a,b)=>Math.abs(a.offsetSec)-Math.abs(b.offsetSec));return d;
}
$("file").onchange=async()=>{
 const f=$("file").files[0];if(!f)return;
 try{
 if(f.size>256000)throw Error();const data=JSON.parse(await f.text());
 report=data.sample===true?validate(data.response):validate(data);sampleMode=data.sample===true;radius=report.radiusSec;limit=5;$("filter").value="";show();$("err").textContent="";$("badge").scrollIntoView({block:"center"});
 }catch{$("err").textContent=t("読み込めません。元の表示を維持しています。結果JSON（256 KB以下）をご確認ください。","Invalid report. Previous view retained. Use a report JSON up to 256 KB.");}
 $("file").value="";
};
function quote(){
 const recipient=$("recipient").value,sender=$("sender").value,amountUsdc=$("amount").value,radiusSec=$("radius").value;
 const time=Date.parse($("at").value+(ja?"+09:00":"Z"));
 if(!addr(recipient)||(sender&&(!addr(sender)||sender.toLowerCase()===recipient.toLowerCase()))||!amount(amountUsdc)||!Number.isFinite(time)||time>=Date.parse("2100-01-01T00:00:00Z")||time%1000||time-1000*Number(radiusSec)<Date.parse("2026-11-06T00:00:00Z")||!/^[1-9]\d{0,2}$/.test(radiusSec)||Number(radiusSec)>300){
 $("cmd").textContent=t("受取先、金額、時刻と時間幅を確認してください。自己送金は対象外です。","Enter a valid recipient, amount, time and radius.");return;
 }
 const at=new Date(time).toISOString().replace(".000Z","Z");
 $("cmd").textContent="curl -i -H 'Content-Type: application/json' -d '"+JSON.stringify({recipient,amountUsdc,at,radiusSec,...(sender?{sender}:{})})+"' https://mint-check.xakahiro.workers.dev/api/base-usdc-reconcile";
}
for(const el of document.querySelectorAll(".form input"))el.addEventListener("input",quote);
quote();show();
</script></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html;charset=utf-8",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "cache-control": "public, max-age=300",
    },
  });
}
