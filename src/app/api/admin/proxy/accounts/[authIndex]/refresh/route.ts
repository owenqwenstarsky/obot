import { requireAdmin } from "@/server/auth/session";
import { refreshAccountToken } from "@/server/cliproxy";
import { handler, json } from "@/server/http";

type Ctx = { params: Promise<{ authIndex: string }> };

export const POST = handler(async (req: Request, ctx: Ctx) => {
  const actor = await requireAdmin(req);
  const { authIndex } = await ctx.params;
  await refreshAccountToken(actor, decodeURIComponent(authIndex));
  return json({ ok: true });
});
