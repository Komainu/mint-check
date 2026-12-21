/** 12号の見直し（一時、公開前に枝ごと消す）: 決まった届出書の CSV を落とす */
import { mkdirSync, writeFileSync } from "node:fs";
const API = "https://api.edinet-fsa.go.jp/api/v2";
const key = process.env.EDINET_API_KEY!;
const out = process.argv[2] || "probe";
// 12号の見本6通（そのまま残す）と、11号・13号の財務の見直し用（2026-12-22）: トヨタ有報・半期、KDDI・丸紅・ソニー（IFRS）、CaSy・マテリアルグループ・ニシオ（日本基準）
const IDS = ["S100ZGUE", "S100YO8H", "S100Z1JR", "S100YZUT", "S100ZLZJ", "S100ZITD", "S100Y8NY", "S100ZCG0", "S100YKG2", "S100YAY4", "S100YE2C", "S100XMVS", "S100ZJMQ", "S100ZOPE"];
async function main() {
  mkdirSync(`${out}/zip`, { recursive: true });
  for (const id of IDS) {
    const r = await fetch(`${API}/documents/${id}?type=5&Subscription-Key=${key}`);
    console.log(id, r.status, r.headers.get("content-type"));
    if (r.ok) writeFileSync(`${out}/zip/${id}.zip`, Buffer.from(await r.arrayBuffer()));
  }
}
main().catch(e => { console.error(e); process.exit(1); });
