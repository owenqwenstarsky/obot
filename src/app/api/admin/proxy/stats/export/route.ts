import { requireAdmin } from "@/server/auth/session";
import { proxyUsageCsv } from "@/server/cliproxy/stats";
import { parseUsageQuery } from "@/server/usage-query";
import { handler } from "@/server/http";

export const GET = handler(async (req: Request) => {
  await requireAdmin(req);
  const q = parseUsageQuery(new URL(req.url));
  return new Response(await proxyUsageCsv({ from: q.from, to: q.to, timeZone: q.timeZone }), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="obot-proxy-usage-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
});
