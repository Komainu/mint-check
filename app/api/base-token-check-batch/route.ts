/** Base Token Check Batch の有料API（GET・POST）。中身は lib/products/base-token-check-batch/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { baseTokenCheckBatch } from "@/lib/products/base-token-check-batch/product";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const { GET, POST } = createPaidRoute(baseTokenCheckBatch);
