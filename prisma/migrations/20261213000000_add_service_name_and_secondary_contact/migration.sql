-- Add serviceName and secondaryContact columns to Service so SP edits and approvals persist
ALTER TABLE "Service"
  ADD COLUMN IF NOT EXISTS "serviceName" VARCHAR(50),
  ADD COLUMN IF NOT EXISTS "secondaryContact" TEXT;

-- Backfill from previously approved ServiceApprovalRequest payloads where Service columns are null
UPDATE "Service" AS s
SET
  "serviceName" = COALESCE(
    s."serviceName",
    NULLIF(LEFT(TRIM(BOTH FROM COALESCE(latest."payload"->>'serviceName', '')), 50), '')
  ),
  "secondaryContact" = COALESCE(
    s."secondaryContact",
    NULLIF(TRIM(BOTH FROM COALESCE(latest."payload"->>'secondaryContact', '')), '')
  )
FROM (
  SELECT DISTINCT ON ("serviceId") "serviceId", "payload"
  FROM "ServiceApprovalRequest"
  WHERE "status" = 'APPROVED' AND "serviceId" IS NOT NULL
  ORDER BY "serviceId", "reviewedAt" DESC NULLS LAST, "submittedAt" DESC
) AS latest
WHERE s."id" = latest."serviceId"
  AND (s."serviceName" IS NULL OR s."secondaryContact" IS NULL);
