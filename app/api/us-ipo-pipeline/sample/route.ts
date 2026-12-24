/** US IPO Pipeline の無料の見本（段階ごとの件数と、最近値決めした3社）。支払いは不要。記録は枝 us-ipo-data から読む。 */
import { NextResponse } from "next/server";
import { runUsIpoSample } from "@/lib/products/us-ipo-pipeline/product";
import { publicOrigin } from "@/lib/shop/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export async function GET() {
  const r = await runUsIpoSample(`${publicOrigin()}/api/us-ipo-pipeline`);
  return NextResponse.json(r.body, { status: r.status, headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } });
}
