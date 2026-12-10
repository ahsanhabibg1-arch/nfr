-- CreateEnum
CREATE TYPE "SeoMonitorStatus" AS ENUM ('SCHEDULED', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED', 'SKIPPED', 'CANCELLED', 'INTERRUPTED');

-- CreateTable
CREATE TABLE "SeoMonitorOccurrence" (
    "id" TEXT NOT NULL,
    "jobKey" TEXT NOT NULL,
    "occurrenceKey" TEXT NOT NULL,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "trigger" TEXT NOT NULL DEFAULT 'schedule',
    "status" "SeoMonitorStatus" NOT NULL DEFAULT 'SCHEDULED',
    "requestedById" TEXT,
    "claimedBy" TEXT,
    "claimedAt" TIMESTAMP(3),
    "leaseExpiresAt" TIMESTAMP(3),
    "heartbeatAt" TIMESTAMP(3),
    "fenceToken" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "maxAttempts" INTEGER NOT NULL DEFAULT 1,
    "nextRetryAt" TIMESTAMP(3),
    "retryAfter" TIMESTAMP(3),
    "skipReason" TEXT,
    "errorCategory" TEXT,
    "errorMessage" TEXT,
    "partial" BOOLEAN NOT NULL DEFAULT false,
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "summary" JSONB,
    "linkedAuditRunId" TEXT,
    "linkedSyncRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeoMonitorOccurrence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeoMonitorSnapshot" (
    "id" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "day" DATE NOT NULL,
    "source" TEXT NOT NULL,
    "providerKey" TEXT NOT NULL DEFAULT '',
    "propertyKey" TEXT NOT NULL DEFAULT '',
    "complete" BOOLEAN NOT NULL DEFAULT true,
    "coverage" INTEGER NOT NULL DEFAULT 0,
    "metrics" JSONB NOT NULL,
    "occurrenceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeoMonitorSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeoMonitorAlert" (
    "id" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "cycle" INTEGER NOT NULL DEFAULT 1,
    "kind" TEXT NOT NULL,
    "severity" "SeoSeverity" NOT NULL,
    "title" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "detail" JSONB,
    "resourceType" TEXT,
    "resourceId" TEXT,
    "affectedUrl" TEXT,
    "providerKey" TEXT NOT NULL DEFAULT '',
    "propertyKey" TEXT NOT NULL DEFAULT '',
    "jobKey" TEXT,
    "occurrenceId" TEXT,
    "contextHref" TEXT,
    "detectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeoMonitorAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SeoMonitorOccurrence_occurrenceKey_key" ON "SeoMonitorOccurrence"("occurrenceKey");

-- CreateIndex
CREATE INDEX "SeoMonitorOccurrence_jobKey_scheduledFor_idx" ON "SeoMonitorOccurrence"("jobKey", "scheduledFor");

-- CreateIndex
CREATE INDEX "SeoMonitorOccurrence_status_leaseExpiresAt_idx" ON "SeoMonitorOccurrence"("status", "leaseExpiresAt");

-- CreateIndex
CREATE INDEX "SeoMonitorOccurrence_jobKey_status_completedAt_idx" ON "SeoMonitorOccurrence"("jobKey", "status", "completedAt");

-- CreateIndex
CREATE INDEX "SeoMonitorOccurrence_scheduledFor_idx" ON "SeoMonitorOccurrence"("scheduledFor");

-- CreateIndex
CREATE INDEX "SeoMonitorSnapshot_source_observedAt_idx" ON "SeoMonitorSnapshot"("source", "observedAt");

-- CreateIndex
CREATE INDEX "SeoMonitorSnapshot_providerKey_propertyKey_observedAt_idx" ON "SeoMonitorSnapshot"("providerKey", "propertyKey", "observedAt");

-- CreateIndex
CREATE INDEX "SeoMonitorSnapshot_observedAt_idx" ON "SeoMonitorSnapshot"("observedAt");

-- CreateIndex
CREATE UNIQUE INDEX "SeoMonitorSnapshot_day_source_providerKey_propertyKey_key" ON "SeoMonitorSnapshot"("day", "source", "providerKey", "propertyKey");

-- CreateIndex
CREATE INDEX "SeoMonitorAlert_resolvedAt_acknowledgedAt_detectedAt_idx" ON "SeoMonitorAlert"("resolvedAt", "acknowledgedAt", "detectedAt");

-- CreateIndex
CREATE INDEX "SeoMonitorAlert_severity_detectedAt_idx" ON "SeoMonitorAlert"("severity", "detectedAt");

-- CreateIndex
CREATE INDEX "SeoMonitorAlert_kind_detectedAt_idx" ON "SeoMonitorAlert"("kind", "detectedAt");

-- CreateIndex
CREATE INDEX "SeoMonitorAlert_dedupeKey_resolvedAt_idx" ON "SeoMonitorAlert"("dedupeKey", "resolvedAt");

-- CreateIndex
CREATE UNIQUE INDEX "SeoMonitorAlert_dedupeKey_cycle_key" ON "SeoMonitorAlert"("dedupeKey", "cycle");

-- AddForeignKey
ALTER TABLE "SeoMonitorOccurrence" ADD CONSTRAINT "SeoMonitorOccurrence_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeoMonitorOccurrence" ADD CONSTRAINT "SeoMonitorOccurrence_linkedAuditRunId_fkey" FOREIGN KEY ("linkedAuditRunId") REFERENCES "SeoAuditRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeoMonitorSnapshot" ADD CONSTRAINT "SeoMonitorSnapshot_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "SeoMonitorOccurrence"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeoMonitorAlert" ADD CONSTRAINT "SeoMonitorAlert_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeoMonitorAlert" ADD CONSTRAINT "SeoMonitorAlert_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "SeoMonitorOccurrence"("id") ON DELETE SET NULL ON UPDATE CASCADE;

