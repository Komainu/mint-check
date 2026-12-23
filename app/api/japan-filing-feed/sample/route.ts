/** Japan Filing Feed の無料の見本（日ごとの件数と新しい5件の題名）。支払いは不要。記録は枝 filing-data から読む。 */
import { NextResponse } from "next/server";
import { runFilingSample } from "@/lib/products/japan-filing-feed/product";
import { publicOrigin } from "@/lib/shop/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export async function GET() {
  const r = await runFilingSample(`${publicOrigin()}/api/japan-filing-feed`);
  return NextResponse.json(r.body, { status: r.status, headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } });
}
