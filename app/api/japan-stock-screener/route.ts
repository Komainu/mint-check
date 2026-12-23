/** Japan Stock Screener の有料API（GET・POST）。中身は lib/products/japan-stock-screener/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { japanStockScreener } from "@/lib/products/japan-stock-screener/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(japanStockScreener);
