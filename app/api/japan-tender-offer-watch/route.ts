/** Japan Tender Offer Watch の有料API（GET・POST）。中身は lib/products/japan-tender-offer-watch/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { japanTenderOfferWatch } from "@/lib/products/japan-tender-offer-watch/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(japanTenderOfferWatch);
