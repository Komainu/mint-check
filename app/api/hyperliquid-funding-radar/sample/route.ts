/** Hyperliquid Funding Radar の無料の見本（上位3件）。支払いは不要。 */
import { NextResponse } from "next/server";
import { runRadarSample } from "@/lib/products/hyperliquid-funding-radar/product";
import { publicOrigin } from "@/lib/shop/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export async function GET() {
  const r = await runRadarSample(`${publicOrigin()}/api/hyperliquid-funding-radar`);
  return NextResponse.json(r.body, { status: r.status, headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } });
}
