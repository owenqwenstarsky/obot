import { requireAdmin } from "@/server/auth/session";
import { getAccountQuota } from "@/server/cliproxy";
import { handler, json } from "@/server/http";

type Ctx = { params: Promise<{ authIndex: string }> };

export const GET = handler(async (req: Request, ctx: Ctx) => {
  await requireAdmin(req);
  const { authIndex } = await ctx.params;
  return json({ quota: await getAccountQuota(decodeURIComponent(authIndex)) });
});
