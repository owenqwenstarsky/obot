import { z } from "zod";
import { db } from "@/server/db";
import { requireAdmin } from "@/server/auth/session";
import { getSettings } from "@/server/settings";
import { pushProxySettings } from "@/server/cliproxy/config-sync";
import { managementConfigured } from "@/server/cliproxy/management";
import { proxySettingsFrom } from "@/server/cliproxy/settings-core";
import { HttpError } from "@/server/auth/errors";
import { handler, json, parseBody } from "@/server/http";

export const GET = handler(async (req: Request) => {
  await requireAdmin(req);
  return json({ settings: proxySettingsFrom(await getSettings()) });
});

const schema = z.object({
  routingStrategy: z.enum(["round-robin", "fill-first"]).optional(),
  sessionAffinity: z.boolean().optional(),
  requestRetry: z.number().int().min(0).max(10).optional(),
});

export const PATCH = handler(async (req: Request) => {
  await requireAdmin(req);
  const body = await parseBody(req, schema);
  await getSettings();
  const updated = await db.appSettings.update({
    where: { id: "global" },
    data: {
      ...(body.routingStrategy !== undefined ? { proxyRoutingStrategy: body.routingStrategy } : {}),
      ...(body.sessionAffinity !== undefined ? { proxySessionAffinity: body.sessionAffinity } : {}),
      ...(body.requestRetry !== undefined ? { proxyRequestRetry: body.requestRetry } : {}),
    },
  });
  const settings = proxySettingsFrom(updated);
  if (managementConfigured()) {
    try {
      await pushProxySettings(settings);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpError(502, `Saved, but the proxy didn't accept the change yet: ${message} It will be applied on the next restart.`, "PROXY_SYNC_FAILED");
    }
  }
  return json({ settings });
});
