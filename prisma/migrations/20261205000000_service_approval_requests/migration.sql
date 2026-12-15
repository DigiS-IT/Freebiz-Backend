CREATE TYPE "ServiceApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

CREATE TABLE "ServiceApprovalRequest" (
    "id" TEXT NOT NULL,
    "serviceId" TEXT,
    "serviceProviderId" TEXT NOT NULL,
    "submittedById" TEXT NOT NULL,
    "reviewedById" TEXT,
    "status" "ServiceApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "requestType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "reviewComment" TEXT,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ServiceApprovalRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ServiceApprovalRequest_status_submittedAt_idx" ON "ServiceApprovalRequest"("status", "submittedAt");
CREATE INDEX "ServiceApprovalRequest_serviceProviderId_status_idx" ON "ServiceApprovalRequest"("serviceProviderId", "status");
CREATE INDEX "ServiceApprovalRequest_serviceId_submittedAt_idx" ON "ServiceApprovalRequest"("serviceId", "submittedAt");
