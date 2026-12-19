/** Japan Company Financials の有料API（GET・POST）。中身は lib/products/japan-company-financials/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { japanCompanyFinancials } from "@/lib/products/japan-company-financials/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(japanCompanyFinancials);
