/** Japan Filing Feed の有料API（GET・POST）。中身は lib/products/japan-filing-feed/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { japanFilingFeed } from "@/lib/products/japan-filing-feed/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(japanFilingFeed);
