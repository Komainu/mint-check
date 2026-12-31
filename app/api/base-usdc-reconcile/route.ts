/** Base USDC Reconcile の有料API（GET・POST）。中身は lib/products/base-usdc-reconcile/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { baseUsdcReconcile } from "@/lib/products/base-usdc-reconcile/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(baseUsdcReconcile);
