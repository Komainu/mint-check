/** Japan Shareholder Map の有料API（GET・POST）。中身は lib/products/japan-shareholder-map/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { japanShareholderMap } from "@/lib/products/japan-shareholder-map/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(japanShareholderMap);
