/** /SKILL.md と /llms.txt（next.config の rewrite でここに来る）。無料。 */
import { PRODUCTS } from "@/lib/products";
import { buildSkillMd } from "@/lib/shop/discovery";

export const dynamic = "force-dynamic";

export function GET(): Response {
  return new Response(buildSkillMd(PRODUCTS), {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=300",
    },
  });
}
