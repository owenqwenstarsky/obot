import { requireAdmin } from "@/server/auth/session";
import { getProxyStatus } from "@/server/cliproxy";
import { handler, json } from "@/server/http";

export const GET = handler(async (req: Request) => {
  await requireAdmin(req);
  return json({ status: await getProxyStatus() });
});
