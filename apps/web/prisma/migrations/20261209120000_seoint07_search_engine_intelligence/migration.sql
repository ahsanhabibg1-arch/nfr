-- SEO-INT-07: additive search-engine intelligence persistence.
-- Existing provider rows and analytics data are preserved; no drops or renames.

ALTER TYPE "AnalyticsProvider" ADD VALUE 'BING_WEBMASTER';
ALTER TYPE "AnalyticsProvider" ADD VALUE 'INDEXNOW';

ALTER TABLE "AnalyticsProviderConnection"
  ADD COLUMN "authErrorCode" TEXT,
  ADD COLUMN "authExpiresAt" TIMESTAMP(3),
  ADD COLUMN "lastHealthAt" TIMESTAMP(3),
  ADD COLUMN "lastSuccessAt" TIMESTAMP(3);

ALTER TABLE "AnalyticsSyncRun"
  ADD COLUMN "dedupeKey" TEXT,
  ADD COLUMN "partial" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "requestsMade" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "summary" JSONB,
  ADD COLUMN "syncKind" TEXT NOT NULL DEFAULT 'general';

CREATE TABLE "SearchProviderCredential" (
  "id" TEXT NOT NULL, "connectionId" TEXT NOT NULL,
  "accessCiphertext" BYTEA NOT NULL, "accessNonce" BYTEA NOT NULL, "accessTag" BYTEA NOT NULL,
  "refreshCiphertext" BYTEA, "refreshNonce" BYTEA, "refreshTag" BYTEA,
  "keyVersion" TEXT NOT NULL, "expiresAt" TIMESTAMP(3), "refreshVersion" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SearchProviderCredential_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SearchOAuthAttempt" (
  "id" TEXT NOT NULL, "provider" "AnalyticsProvider" NOT NULL, "stateHash" TEXT NOT NULL,
  "verifierCiphertext" BYTEA NOT NULL, "verifierNonce" BYTEA NOT NULL, "verifierTag" BYTEA NOT NULL,
  "keyVersion" TEXT NOT NULL, "redirectUriHash" TEXT NOT NULL, "createdById" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL, "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SearchOAuthAttempt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SearchUrlInspection" (
  "id" TEXT NOT NULL, "connectionId" TEXT NOT NULL, "provider" "AnalyticsProvider" NOT NULL,
  "propertyRef" TEXT NOT NULL, "inspectedUrl" TEXT NOT NULL, "verdict" TEXT NOT NULL,
  "coverageState" TEXT, "robotsState" TEXT, "indexingState" TEXT, "pageFetchState" TEXT,
  "lastCrawlAt" TIMESTAMP(3), "declaredCanonical" TEXT, "providerCanonical" TEXT,
  "sitemaps" JSONB, "referringUrls" JSONB, "rawFingerprint" TEXT NOT NULL,
  "inspectedAt" TIMESTAMP(3) NOT NULL, "source" TEXT NOT NULL DEFAULT 'api',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SearchUrlInspection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SearchPerformanceRow" (
  "id" TEXT NOT NULL, "connectionId" TEXT NOT NULL, "syncRunId" TEXT,
  "provider" "AnalyticsProvider" NOT NULL, "propertyRef" TEXT NOT NULL, "day" DATE NOT NULL,
  "grain" TEXT NOT NULL, "query" TEXT NOT NULL DEFAULT '', "page" TEXT NOT NULL DEFAULT '',
  "country" TEXT NOT NULL DEFAULT '', "device" TEXT NOT NULL DEFAULT '',
  "clicks" DOUBLE PRECISION NOT NULL DEFAULT 0, "impressions" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "ctr" DOUBLE PRECISION, "position" DOUBLE PRECISION,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SearchPerformanceRow_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SearchSitemapSnapshot" (
  "id" TEXT NOT NULL, "connectionId" TEXT NOT NULL, "provider" "AnalyticsProvider" NOT NULL,
  "propertyRef" TEXT NOT NULL, "sitemapUrl" TEXT NOT NULL, "status" TEXT,
  "lastSubmittedAt" TIMESTAMP(3), "lastProcessedAt" TIMESTAMP(3),
  "errors" INTEGER, "warnings" INTEGER, "discoveredUrls" INTEGER, "submittedUrls" INTEGER, "indexedUrls" INTEGER,
  "fingerprint" TEXT NOT NULL, "observedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SearchSitemapSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SearchReportImport" (
  "id" TEXT NOT NULL, "connectionId" TEXT NOT NULL, "provider" "AnalyticsProvider" NOT NULL,
  "propertyRef" TEXT NOT NULL, "reportType" TEXT NOT NULL, "reportDate" DATE NOT NULL,
  "originalName" TEXT NOT NULL, "fileHash" TEXT NOT NULL, "importedById" TEXT NOT NULL,
  "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "aggregate" JSONB,
  "rowCount" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "SearchReportImport_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SearchReportImportRow" (
  "id" TEXT NOT NULL, "importId" TEXT NOT NULL, "url" TEXT, "status" TEXT NOT NULL,
  "reason" TEXT, "count" INTEGER, "rowFingerprint" TEXT NOT NULL,
  CONSTRAINT "SearchReportImportRow_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SearchSubmissionAttempt" (
  "id" TEXT NOT NULL, "connectionId" TEXT, "provider" "AnalyticsProvider" NOT NULL,
  "propertyRef" TEXT, "method" TEXT NOT NULL, "urls" JSONB NOT NULL, "requestHash" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL, "status" TEXT NOT NULL, "responseCode" INTEGER,
  "responseDetail" TEXT, "confirmedById" TEXT NOT NULL,
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SearchSubmissionAttempt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SearchProviderQuotaState" (
  "id" TEXT NOT NULL, "connectionId" TEXT NOT NULL, "provider" "AnalyticsProvider" NOT NULL,
  "scope" TEXT NOT NULL, "used" INTEGER NOT NULL DEFAULT 0, "limit" INTEGER,
  "resetAt" TIMESTAMP(3), "retryAfter" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SearchProviderQuotaState_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SearchProviderCredential_connectionId_key" ON "SearchProviderCredential"("connectionId");
CREATE UNIQUE INDEX "SearchOAuthAttempt_stateHash_key" ON "SearchOAuthAttempt"("stateHash");
CREATE INDEX "SearchOAuthAttempt_provider_expiresAt_idx" ON "SearchOAuthAttempt"("provider", "expiresAt");
CREATE INDEX "SearchUrlInspection_provider_propertyRef_inspectedUrl_inspe_idx" ON "SearchUrlInspection"("provider", "propertyRef", "inspectedUrl", "inspectedAt");
CREATE INDEX "SearchUrlInspection_provider_propertyRef_verdict_idx" ON "SearchUrlInspection"("provider", "propertyRef", "verdict");
CREATE UNIQUE INDEX "SearchUrlInspection_provider_propertyRef_inspectedUrl_inspe_key" ON "SearchUrlInspection"("provider", "propertyRef", "inspectedUrl", "inspectedAt", "rawFingerprint");
CREATE INDEX "SearchPerformanceRow_provider_propertyRef_grain_day_idx" ON "SearchPerformanceRow"("provider", "propertyRef", "grain", "day");
CREATE INDEX "SearchPerformanceRow_syncRunId_idx" ON "SearchPerformanceRow"("syncRunId");
CREATE UNIQUE INDEX "SearchPerformanceRow_provider_propertyRef_day_grain_query_p_key" ON "SearchPerformanceRow"("provider", "propertyRef", "day", "grain", "query", "page", "country", "device");
CREATE INDEX "SearchSitemapSnapshot_provider_propertyRef_observedAt_idx" ON "SearchSitemapSnapshot"("provider", "propertyRef", "observedAt");
CREATE UNIQUE INDEX "SearchSitemapSnapshot_provider_propertyRef_sitemapUrl_finge_key" ON "SearchSitemapSnapshot"("provider", "propertyRef", "sitemapUrl", "fingerprint");
CREATE INDEX "SearchReportImport_provider_propertyRef_reportDate_idx" ON "SearchReportImport"("provider", "propertyRef", "reportDate");
CREATE UNIQUE INDEX "SearchReportImport_provider_propertyRef_reportType_fileHash_key" ON "SearchReportImport"("provider", "propertyRef", "reportType", "fileHash");
CREATE INDEX "SearchReportImportRow_url_idx" ON "SearchReportImportRow"("url");
CREATE UNIQUE INDEX "SearchReportImportRow_importId_rowFingerprint_key" ON "SearchReportImportRow"("importId", "rowFingerprint");
CREATE UNIQUE INDEX "SearchSubmissionAttempt_idempotencyKey_key" ON "SearchSubmissionAttempt"("idempotencyKey");
CREATE INDEX "SearchSubmissionAttempt_provider_submittedAt_idx" ON "SearchSubmissionAttempt"("provider", "submittedAt");
CREATE INDEX "SearchSubmissionAttempt_requestHash_idx" ON "SearchSubmissionAttempt"("requestHash");
CREATE INDEX "SearchProviderQuotaState_provider_resetAt_idx" ON "SearchProviderQuotaState"("provider", "resetAt");
CREATE UNIQUE INDEX "SearchProviderQuotaState_connectionId_scope_key" ON "SearchProviderQuotaState"("connectionId", "scope");
CREATE UNIQUE INDEX "AnalyticsSyncRun_dedupeKey_key" ON "AnalyticsSyncRun"("dedupeKey");

ALTER TABLE "SearchProviderCredential" ADD CONSTRAINT "SearchProviderCredential_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AnalyticsProviderConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SearchUrlInspection" ADD CONSTRAINT "SearchUrlInspection_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AnalyticsProviderConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SearchPerformanceRow" ADD CONSTRAINT "SearchPerformanceRow_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AnalyticsProviderConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SearchSitemapSnapshot" ADD CONSTRAINT "SearchSitemapSnapshot_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AnalyticsProviderConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SearchReportImport" ADD CONSTRAINT "SearchReportImport_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AnalyticsProviderConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SearchReportImportRow" ADD CONSTRAINT "SearchReportImportRow_importId_fkey" FOREIGN KEY ("importId") REFERENCES "SearchReportImport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SearchSubmissionAttempt" ADD CONSTRAINT "SearchSubmissionAttempt_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AnalyticsProviderConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SearchProviderQuotaState" ADD CONSTRAINT "SearchProviderQuotaState_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AnalyticsProviderConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
