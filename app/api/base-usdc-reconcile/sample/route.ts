import { reconcileSample } from "@/lib/products/base-usdc-reconcile/product";
export const dynamic = "force-dynamic";
export function GET() {
  return Response.json(reconcileSample(), {
    headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=300" },
  });
}
