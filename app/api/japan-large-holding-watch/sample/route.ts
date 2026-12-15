/** Japan Large Holding Watch の無料の見本（直近3件）。支払いは不要。記録は枝 stake-data の stake.json から読む。 */
import { NextResponse } from "next/server";
import { runStakeWatchSample } from "@/lib/products/japan-large-holding-watch/product";
import { publicOrigin } from "@/lib/shop/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export async function GET() {
  const r = await runStakeWatchSample(`${publicOrigin()}/api/japan-large-holding-watch`);
  return NextResponse.json(r.body, { status: r.status, headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } });
}
