/** 12号の下調べ（一時）: 直近60日の有価証券届出書・訂正・発行登録系の一覧と、届出書の CSV を少し落とす */
import { mkdirSync, writeFileSync } from "node:fs";
const API = "https://api.edinet-fsa.go.jp/api/v2";
const key = process.env.EDINET_API_KEY!;
const out = process.argv[2] || "probe";
mkdirSync(`${out}/zip`, { recursive: true });
async function main() {
const keep: any[] = [];
for (let i = 0; i < 60; i++) {
  const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
  const r = await fetch(`${API}/documents.json?date=${day}&type=2&Subscription-Key=${key}`);
  const j: any = await r.json();
  for (const d of j.results ?? []) if (["030", "040", "080", "090", "100", "110", "220"].includes(d.docTypeCode) || /第三者割当|新株予約権|募集/.test(d.docDescription ?? "")) keep.push({ docID: d.docID, day, docTypeCode: d.docTypeCode, formCode: d.formCode, ordinanceCode: d.ordinanceCode, edinetCode: d.edinetCode, secCode: d.secCode, filerName: d.filerName, docDescription: d.docDescription, parentDocID: d.parentDocID, csvFlag: d.csvFlag, withdrawalStatus: d.withdrawalStatus, submitDateTime: d.submitDateTime });
}
writeFileSync(`${out}/picks.json`, JSON.stringify(picks, null, 1));
  writeFileSync(`${out}/list.json`, JSON.stringify(keep, null, 1));
const picks = [
    ...keep.filter(d => d.docTypeCode === "030" && d.csvFlag === "1" && d.ordinanceCode === "010" && d.secCode && /参照方式|通常方式/.test(d.docDescription)).slice(0, 10),
    ...keep.filter(d => d.docTypeCode === "040" && d.csvFlag === "1" && d.ordinanceCode === "010" && d.secCode).slice(0, 8),
  ];
  writeFileSync(`${out}/picks.json`, JSON.stringify(picks, null, 1));
for (const d of picks) {
  const r = await fetch(`${API}/documents/${d.docID}?type=5&Subscription-Key=${key}`);
  if (r.ok) writeFileSync(`${out}/zip/${d.docID}.zip`, Buffer.from(await r.arrayBuffer()));
}
console.log(keep.length, picks.length);
}
main().catch(e => { console.error(e); process.exit(1); });
