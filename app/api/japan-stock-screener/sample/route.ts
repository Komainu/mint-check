/** Japan Stock Screener の無料の見本（何社分あるか・使える項目・業種ごとの社数・ROE 上位3社）。支払いは不要。記録は枝 screen-data から読む。 */
import { NextResponse } from "next/server";
import { runScreenerSample } from "@/lib/products/japan-stock-screener/product";
import { publicOrigin } from "@/lib/shop/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export async function GET() {
  const r = await runScreenerSample(`${publicOrigin()}/api/japan-stock-screener`);
  return NextResponse.json(r.body, { status: r.status, headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } });
}
