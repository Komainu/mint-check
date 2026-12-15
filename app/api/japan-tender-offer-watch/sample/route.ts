/** Japan Tender Offer Watch の無料の見本（受付中で期限の近い3件と件数）。支払いは不要。記録は枝 tob-data の tob.json から読む。 */
import { NextResponse } from "next/server";
import { runTenderSample } from "@/lib/products/japan-tender-offer-watch/product";
import { publicOrigin } from "@/lib/shop/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export async function GET() {
  const r = await runTenderSample(`${publicOrigin()}/api/japan-tender-offer-watch`);
  return NextResponse.json(r.body, { status: r.status, headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } });
}
