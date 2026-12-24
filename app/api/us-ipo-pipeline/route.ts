/** US IPO Pipeline の有料API（GET・POST）。中身は lib/products/us-ipo-pipeline/product.ts。 */
import { createPaidRoute } from "@/lib/shop/paid-route";
import { usIpoPipeline } from "@/lib/products/us-ipo-pipeline/product";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const { GET, POST } = createPaidRoute(usIpoPipeline);
