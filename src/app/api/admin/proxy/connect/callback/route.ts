import { z } from "zod";
import { requireAdmin } from "@/server/auth/session";
import { submitConnectCallback } from "@/server/cliproxy";
import { handler, json, parseBody } from "@/server/http";

const schema = z.object({ state: z.string().min(1).max(200), redirectUrl: z.string().min(1).max(8192) });

export const POST = handler(async (req: Request) => {
  await requireAdmin(req);
  const body = await parseBody(req, schema);
  await submitConnectCallback(body.state, body.redirectUrl);
  return json({ ok: true });
});
