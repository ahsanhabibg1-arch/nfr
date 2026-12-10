-- CreateEnum
CREATE TYPE "SeoLinkPlacement" AS ENUM ('EDITORIAL', 'NAVIGATION', 'BREADCRUMB', 'RELATED', 'LISTING', 'GLOBAL_BLOCK');

-- CreateEnum
CREATE TYPE "SeoLinkHealth" AS ENUM ('OK', 'BROKEN', 'REDIRECTED', 'UNPUBLISHED', 'PROTECTED', 'CANONICAL_CONFLICT', 'UNRESOLVED');

-- CreateEnum
CREATE TYPE "SeoLinkRecommendationStatus" AS ENUM ('PROPOSED', 'ACCEPTED', 'REJECTED', 'INSERTED', 'STALE');

-- CreateTable
CREATE TABLE "SeoInternalLink" (
    "id" TEXT NOT NULL,
    "edgeFingerprint" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourcePath" TEXT NOT NULL,
    "declaredHref" TEXT NOT NULL,
    "targetPath" TEXT NOT NULL,
    "resolvedPath" TEXT,
    "targetType" TEXT,
    "targetId" TEXT,
    "placement" "SeoLinkPlacement" NOT NULL,
    "anchorText" TEXT NOT NULL,
    "contextExcerpt" TEXT,
    "blockIndex" INTEGER,
    "itemIndex" INTEGER,
    "occurrenceIndex" INTEGER NOT NULL DEFAULT 0,
    "health" "SeoLinkHealth" NOT NULL DEFAULT 'OK',
    "redirectTo" TEXT,
    "targetPublication" TEXT,
    "targetIndexing" TEXT,
    "analysisRunId" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeoInternalLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeoLinkRecommendation" (
    "id" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourcePath" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "targetPath" TEXT NOT NULL,
    "suggestedAnchor" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "signals" JSONB NOT NULL,
    "score" INTEGER NOT NULL,
    "blockIndex" INTEGER,
    "status" "SeoLinkRecommendationStatus" NOT NULL DEFAULT 'PROPOSED',
    "sourceContentHash" TEXT NOT NULL,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "insertedLinkId" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "analysisRunId" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeoLinkRecommendation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SeoInternalLink_edgeFingerprint_key" ON "SeoInternalLink"("edgeFingerprint");

-- CreateIndex
CREATE INDEX "SeoInternalLink_targetPath_idx" ON "SeoInternalLink"("targetPath");

-- CreateIndex
CREATE INDEX "SeoInternalLink_resolvedPath_idx" ON "SeoInternalLink"("resolvedPath");

-- CreateIndex
CREATE INDEX "SeoInternalLink_sourceType_sourceId_idx" ON "SeoInternalLink"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "SeoInternalLink_health_idx" ON "SeoInternalLink"("health");

-- CreateIndex
CREATE INDEX "SeoInternalLink_lastSeenAt_idx" ON "SeoInternalLink"("lastSeenAt");

-- CreateIndex
CREATE INDEX "SeoInternalLink_analysisRunId_idx" ON "SeoInternalLink"("analysisRunId");

-- CreateIndex
CREATE INDEX "SeoInternalLink_placement_idx" ON "SeoInternalLink"("placement");

-- CreateIndex
CREATE INDEX "SeoLinkRecommendation_status_idx" ON "SeoLinkRecommendation"("status");

-- CreateIndex
CREATE INDEX "SeoLinkRecommendation_score_idx" ON "SeoLinkRecommendation"("score");

-- CreateIndex
CREATE INDEX "SeoLinkRecommendation_sourcePath_idx" ON "SeoLinkRecommendation"("sourcePath");

-- CreateIndex
CREATE INDEX "SeoLinkRecommendation_lastSeenAt_idx" ON "SeoLinkRecommendation"("lastSeenAt");

-- CreateIndex
CREATE UNIQUE INDEX "SeoLinkRecommendation_sourceType_sourceId_targetType_target_key" ON "SeoLinkRecommendation"("sourceType", "sourceId", "targetType", "targetId");

-- AddForeignKey
ALTER TABLE "SeoInternalLink" ADD CONSTRAINT "SeoInternalLink_analysisRunId_fkey" FOREIGN KEY ("analysisRunId") REFERENCES "SeoAuditRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeoLinkRecommendation" ADD CONSTRAINT "SeoLinkRecommendation_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeoLinkRecommendation" ADD CONSTRAINT "SeoLinkRecommendation_analysisRunId_fkey" FOREIGN KEY ("analysisRunId") REFERENCES "SeoAuditRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

