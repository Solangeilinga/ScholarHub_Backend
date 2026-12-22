CREATE TABLE "automation_runs" (
  "id" TEXT NOT NULL,
  "type" TEXT NOT NULL DEFAULT 'SCRAPER',
  "status" TEXT NOT NULL DEFAULT 'RUNNING',
  "lockKey" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  "durationMs" INTEGER,
  "result" JSONB,
  "error" TEXT,
  CONSTRAINT "automation_runs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "automation_runs_lockKey_key" ON "automation_runs"("lockKey");
CREATE INDEX "automation_runs_type_startedAt_idx" ON "automation_runs"("type", "startedAt");
CREATE INDEX "automation_runs_status_startedAt_idx" ON "automation_runs"("status", "startedAt");

CREATE TABLE "scraper_candidates" (
  "id" TEXT NOT NULL,
  "normalizedUrl" TEXT NOT NULL,
  "discoveredUrl" TEXT NOT NULL,
  "officialUrl" TEXT,
  "officialNormalizedUrl" TEXT,
  "source" TEXT NOT NULL,
  "title" TEXT,
  "status" TEXT NOT NULL DEFAULT 'DISCOVERED',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastAttemptAt" TIMESTAMP(3),
  "nextRetryAt" TIMESTAMP(3),
  "lastSeenRunId" TEXT,
  "lastError" TEXT,
  CONSTRAINT "scraper_candidates_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "scraper_candidates_normalizedUrl_key" ON "scraper_candidates"("normalizedUrl");
CREATE INDEX "scraper_candidates_status_nextRetryAt_idx" ON "scraper_candidates"("status", "nextRetryAt");
CREATE INDEX "scraper_candidates_source_lastSeenAt_idx" ON "scraper_candidates"("source", "lastSeenAt");
CREATE INDEX "scraper_candidates_officialNormalizedUrl_status_idx" ON "scraper_candidates"("officialNormalizedUrl", "status");
CREATE INDEX "scraper_candidates_lastSeenRunId_idx" ON "scraper_candidates"("lastSeenRunId");

CREATE TABLE "notification_deliveries" (
  "id" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sentAt" TIMESTAMP(3),
  "lastError" TEXT,
  CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "notification_deliveries_idempotencyKey_key" ON "notification_deliveries"("idempotencyKey");
CREATE INDEX "notification_deliveries_userId_createdAt_idx" ON "notification_deliveries"("userId", "createdAt");
CREATE INDEX "notification_deliveries_status_createdAt_idx" ON "notification_deliveries"("status", "createdAt");

ALTER TABLE "notifications" ADD COLUMN "idempotencyKey" TEXT;
CREATE UNIQUE INDEX "notifications_idempotencyKey_key" ON "notifications"("idempotencyKey");

ALTER TABLE "scholarships" ADD COLUMN "extractionEvidence" JSONB;
