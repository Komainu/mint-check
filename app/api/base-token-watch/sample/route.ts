import { watchSample } from "@/lib/products/base-token-watch/product";
import { publicOrigin } from "@/lib/shop/catalog";
export const dynamic = "force-dynamic";
export function GET(request: Request) {
  return Response.json(watchSample(publicOrigin(), new URL(request.url).searchParams.get("ref")), {
    headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=300" },
  });
}
