/** Japan Equity Offering Watch の有料API（GET・POST）。中身は lib/products/japan-equity-offering-watch/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { japanEquityOfferingWatch } from "@/lib/products/japan-equity-offering-watch/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(japanEquityOfferingWatch);
