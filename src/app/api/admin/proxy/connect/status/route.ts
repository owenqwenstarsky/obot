import { requireAdmin } from "@/server/auth/session";
import { getConnectStatus } from "@/server/cliproxy";
import { badRequest } from "@/server/auth/errors";
import { handler, json } from "@/server/http";

export const GET = handler(async (req: Request) => {
  const actor = await requireAdmin(req);
  const state = new URL(req.url).searchParams.get("state");
  if (!state) throw badRequest("Missing state.");
  return json(await getConnectStatus(actor, state));
});
