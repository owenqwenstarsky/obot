import { z } from "zod";
import { requireAdmin } from "@/server/auth/session";
import { removeAccount, setAccountDisabled } from "@/server/cliproxy";
import { handler, json, parseBody } from "@/server/http";

type Ctx = { params: Promise<{ authIndex: string }> };

const schema = z.object({ disabled: z.boolean() });

export const PATCH = handler(async (req: Request, ctx: Ctx) => {
  const actor = await requireAdmin(req);
  const { authIndex } = await ctx.params;
  const body = await parseBody(req, schema);
  await setAccountDisabled(actor, decodeURIComponent(authIndex), body.disabled);
  return json({ ok: true });
});

export const DELETE = handler(async (req: Request, ctx: Ctx) => {
  const actor = await requireAdmin(req);
  const { authIndex } = await ctx.params;
  await removeAccount(actor, decodeURIComponent(authIndex));
  return json({ ok: true });
});
