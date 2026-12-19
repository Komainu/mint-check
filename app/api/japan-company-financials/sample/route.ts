/** Japan Company Financials の無料の見本（何社分あるかと1社の直近期）。支払いは不要。記録は枝 fin-data の index.json から読む。 */
import { NextResponse } from "next/server";
import { runFinancialsSample } from "@/lib/products/japan-company-financials/product";
import { publicOrigin } from "@/lib/shop/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export async function GET() {
  const r = await runFinancialsSample(`${publicOrigin()}/api/japan-company-financials`);
  return NextResponse.json(r.body, { status: r.status, headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } });
}
