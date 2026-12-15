/** Japan Share Buyback Watch の無料の見本（件数と報告月の取得額の大きい3社）。支払いは不要。記録は枝 buyback-data の index.json から読む。 */
import { NextResponse } from "next/server";
import { runBuybackSample } from "@/lib/products/japan-share-buyback-watch/product";
import { publicOrigin } from "@/lib/shop/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export async function GET() {
  const r = await runBuybackSample(`${publicOrigin()}/api/japan-share-buyback-watch`);
  return NextResponse.json(r.body, { status: r.status, headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } });
}
