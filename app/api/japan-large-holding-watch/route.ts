/** Japan Large Holding Watch の有料API（GET・POST）。中身は lib/products/japan-large-holding-watch/product.ts。
 * 旧 Vercel 版には記録の置き場所がないため、ここでは 503（課金なし）を返す。本番は Cloudflare Workers 版。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { japanLargeHoldingWatch } from "@/lib/products/japan-large-holding-watch/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(japanLargeHoldingWatch);
