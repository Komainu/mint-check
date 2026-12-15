/** Base Token Check の有料API（GET・POST）。中身は lib/products/base-token-check/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { baseTokenCheck } from "@/lib/products/base-token-check/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(baseTokenCheck);
