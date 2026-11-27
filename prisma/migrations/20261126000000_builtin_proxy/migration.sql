-- CreateEnum
CREATE TYPE "ProxyAccountEventKind" AS ENUM ('CONNECTED', 'REMOVED', 'ENABLED', 'DISABLED', 'TOKEN_REFRESHED', 'COOLDOWN_CLEARED', 'RESET_CLAIMED');

-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN     "proxyRequestRetry" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN     "proxyRoutingStrategy" TEXT NOT NULL DEFAULT 'round-robin',
ADD COLUMN     "proxySessionAffinity" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "proxy_usage_record" (
    "id" TEXT NOT NULL,
    "recordHash" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "alias" TEXT,
    "endpoint" TEXT,
    "authIndex" TEXT,
    "account" TEXT,
    "requestId" TEXT,
    "stream" BOOLEAN NOT NULL DEFAULT false,
    "failed" BOOLEAN NOT NULL DEFAULT false,
    "statusCode" INTEGER,
    "latencyMs" INTEGER,
    "ttftMs" INTEGER,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "reasoningTokens" INTEGER NOT NULL DEFAULT 0,
    "cachedTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheCreationTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "reasoningEffort" TEXT,
    "serviceTier" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proxy_usage_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proxy_account_event" (
    "id" TEXT NOT NULL,
    "kind" "ProxyAccountEventKind" NOT NULL,
    "provider" TEXT,
    "authIndex" TEXT,
    "account" TEXT,
    "actorId" TEXT,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proxy_account_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "proxy_usage_record_recordHash_key" ON "proxy_usage_record"("recordHash");

-- CreateIndex
CREATE INDEX "proxy_usage_record_occurredAt_idx" ON "proxy_usage_record"("occurredAt");

-- CreateIndex
CREATE INDEX "proxy_usage_record_authIndex_occurredAt_idx" ON "proxy_usage_record"("authIndex", "occurredAt");

-- CreateIndex
CREATE INDEX "proxy_account_event_createdAt_idx" ON "proxy_account_event"("createdAt");

-- CreateIndex
CREATE INDEX "proxy_account_event_authIndex_createdAt_idx" ON "proxy_account_event"("authIndex", "createdAt");

-- AddForeignKey
ALTER TABLE "proxy_account_event" ADD CONSTRAINT "proxy_account_event_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Proxy usage and the proxy audit log are append-only, like usage_record.
CREATE OR REPLACE FUNCTION obot_proxy_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER proxy_usage_record_no_update
  BEFORE UPDATE ON "proxy_usage_record"
  FOR EACH ROW EXECUTE FUNCTION obot_proxy_append_only();

CREATE TRIGGER proxy_usage_record_no_delete
  BEFORE DELETE ON "proxy_usage_record"
  FOR EACH ROW EXECUTE FUNCTION obot_proxy_append_only();

CREATE TRIGGER proxy_usage_record_no_truncate
  BEFORE TRUNCATE ON "proxy_usage_record"
  FOR EACH STATEMENT EXECUTE FUNCTION obot_proxy_append_only();

CREATE TRIGGER proxy_account_event_no_update
  BEFORE UPDATE ON "proxy_account_event"
  FOR EACH ROW EXECUTE FUNCTION obot_proxy_append_only();

CREATE TRIGGER proxy_account_event_no_delete
  BEFORE DELETE ON "proxy_account_event"
  FOR EACH ROW EXECUTE FUNCTION obot_proxy_append_only();

CREATE TRIGGER proxy_account_event_no_truncate
  BEFORE TRUNCATE ON "proxy_account_event"
  FOR EACH STATEMENT EXECUTE FUNCTION obot_proxy_append_only();
