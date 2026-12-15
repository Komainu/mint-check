/** Japan Share Buyback Watch の有料API（GET・POST）。中身は lib/products/japan-share-buyback-watch/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { japanShareBuybackWatch } from "@/lib/products/japan-share-buyback-watch/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(japanShareBuybackWatch);
