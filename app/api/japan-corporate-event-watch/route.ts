/** Japan Corporate Event Watch の有料API（GET・POST）。中身は lib/products/japan-corporate-event-watch/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { japanCorporateEventWatch } from "@/lib/products/japan-corporate-event-watch/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(japanCorporateEventWatch);
