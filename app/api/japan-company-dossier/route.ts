/** Japan Company Dossier の有料API（GET・POST）。中身は lib/products/japan-company-dossier/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { japanCompanyDossier } from "@/lib/products/japan-company-dossier/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(japanCompanyDossier);
