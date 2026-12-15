/** Japan IPO Facts の有料API（GET・POST）。中身は lib/products/japan-ipo-facts/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { japanIpoFacts } from "@/lib/products/japan-ipo-facts/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(japanIpoFacts);
