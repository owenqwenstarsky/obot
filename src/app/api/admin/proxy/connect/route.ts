import { z } from "zod";
import { requireAdmin } from "@/server/auth/session";
import { cancelConnect, startConnect } from "@/server/cliproxy";
import { PROXY_PROVIDERS } from "@/lib/proxy-types";
import { badRequest } from "@/server/auth/errors";
import { handler, json, parseBody } from "@/server/http";

const schema = z.object({ provider: z.enum(PROXY_PROVIDERS) });

export const POST = handler(async (req: Request) => {
  const actor = await requireAdmin(req);
  const body = await parseBody(req, schema);
  return json(await startConnect(actor, body.provider));
});

export const DELETE = handler(async (req: Request) => {
  await requireAdmin(req);
  const state = new URL(req.url).searchParams.get("state");
  if (!state) throw badRequest("Missing state.");
  await cancelConnect(state);
  return json({ ok: true });
});
