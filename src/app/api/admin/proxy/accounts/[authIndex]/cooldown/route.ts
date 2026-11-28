import { requireAdmin } from "@/server/auth/session";
import { clearAccountCooldown } from "@/server/cliproxy";
import { handler, json } from "@/server/http";

type Ctx = { params: Promise<{ authIndex: string }> };

/** Clears obot's local cooldown for the account. Doesn't touch the provider's limits. */
export const POST = handler(async (req: Request, ctx: Ctx) => {
  const actor = await requireAdmin(req);
  const { authIndex } = await ctx.params;
  await clearAccountCooldown(actor, decodeURIComponent(authIndex));
  return json({ ok: true });
});
