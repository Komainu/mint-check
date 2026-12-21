/** Japan Company Dossier の無料の見本（何社分あるかと、出来事の多い3社の件数）。支払いは不要。記録は枝 dossier-data から読む。 */
import { NextResponse } from "next/server";
import { runDossierSample } from "@/lib/products/japan-company-dossier/product";
import { publicOrigin } from "@/lib/shop/catalog";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export async function GET() {
  const r = await runDossierSample(`${publicOrigin()}/api/japan-company-dossier`);
  return NextResponse.json(r.body, { status: r.status, headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } });
}
