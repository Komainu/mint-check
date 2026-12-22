/** Japan Shareholder Map の無料の見本（何社分あるかと1社の上位3株主）。支払いは不要。記録は枝 holder-data から読む。 */
import { NextResponse } from "next/server";
import { runShareholderMapSample } from "@/lib/products/japan-shareholder-map/product";
import { publicOrigin } from "@/lib/shop/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export async function GET() {
  const r = await runShareholderMapSample(`${publicOrigin()}/api/japan-shareholder-map`);
  return NextResponse.json(r.body, { status: r.status, headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } });
}
