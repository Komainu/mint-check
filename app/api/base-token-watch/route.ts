/** Base Token Watch の有料API（GET・POST）。中身は lib/products/base-token-watch/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { baseTokenWatch } from "@/lib/products/base-token-watch/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(baseTokenWatch);
