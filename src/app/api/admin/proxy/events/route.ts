import { requireAdmin } from "@/server/auth/session";
import { listProxyEvents } from "@/server/cliproxy";
import { handler, json } from "@/server/http";

export const GET = handler(async (req: Request) => {
  await requireAdmin(req);
  const limit = Number(new URL(req.url).searchParams.get("limit") ?? "50") || 50;
  return json({ events: await listProxyEvents(limit) });
});
