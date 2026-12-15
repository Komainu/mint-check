/** Japan Corporate Event Watch の無料の見本（直近3日の種類ごとの件数と新しい3件）。支払いは不要。記録は枝 event-data の events.json から読む。 */
import { NextResponse } from "next/server";
import { runEventSample } from "@/lib/products/japan-corporate-event-watch/product";
import { publicOrigin } from "@/lib/shop/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export async function GET() {
  const r = await runEventSample(`${publicOrigin()}/api/japan-corporate-event-watch`);
  return NextResponse.json(r.body, { status: r.status, headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } });
}
