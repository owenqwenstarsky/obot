import { requireAdmin } from "@/server/auth/session";
import { getProxyStats } from "@/server/cliproxy/stats";
import { ingestProxyUsage } from "@/server/cliproxy/usage-ingest";
import { parseUsageQuery } from "@/server/usage-query";
import { handler, json } from "@/server/http";

export const GET = handler(async (req: Request) => {
  await requireAdmin(req);
  const q = parseUsageQuery(new URL(req.url));
  // Pull whatever the proxy has queued so the numbers are current.
  await ingestProxyUsage();
  return json(await getProxyStats({ from: q.from, to: q.to, timeZone: q.timeZone }));
});
