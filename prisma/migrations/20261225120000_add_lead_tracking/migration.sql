CREATE TYPE "LeadStatus" AS ENUM ('NEW', 'CONTACTED', 'QUALIFIED', 'CONVERTED', 'LOST');

CREATE TABLE "Lead" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "email" TEXT,
  "preferredSchedule" TEXT,
  "courseId" TEXT,
  "source" TEXT NOT NULL DEFAULT 'website',
  "medium" TEXT,
  "campaign" TEXT,
  "referrer" TEXT,
  "landingPath" TEXT,
  "capturePoint" TEXT,
  "consentedAt" TIMESTAMP(3) NOT NULL,
  "status" "LeadStatus" NOT NULL DEFAULT 'NEW',
  "notes" TEXT,
  "followUpAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Lead_status_createdAt_idx" ON "Lead"("status", "createdAt");
CREATE INDEX "Lead_courseId_idx" ON "Lead"("courseId");

ALTER TABLE "Lead"
ADD CONSTRAINT "Lead_courseId_fkey"
FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE SET NULL ON UPDATE CASCADE;
