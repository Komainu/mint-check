/** Hyperliquid Funding Radar の有料API（GET・POST）。中身は lib/products/hyperliquid-funding-radar/product.ts。
 * 旧 Vercel 版には新規上場の記録の置き場所がないため、ここでは 503（課金なし）を返す。本番は Cloudflare Workers 版。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { hyperliquidFundingRadar } from "@/lib/products/hyperliquid-funding-radar/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(hyperliquidFundingRadar);
