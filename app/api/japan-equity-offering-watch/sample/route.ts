/** Japan Equity Offering Watch の無料の見本（直近30日の件数と希薄化の大きい3件）。支払いは不要。記録は枝 offer-data の offers.json から読む。 */
import { NextResponse } from "next/server";
import { runOfferSample } from "@/lib/products/japan-equity-offering-watch/product";
import { publicOrigin } from "@/lib/shop/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export async function GET() {
  const r = await runOfferSample(`${publicOrigin()}/api/japan-equity-offering-watch`);
  return NextResponse.json(r.body, { status: r.status, headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } });
}
