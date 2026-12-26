CREATE TYPE "GroupWaitlistStatus" AS ENUM ('WAITING', 'OFFERED', 'ENROLLED', 'REMOVED');

ALTER TABLE "CourseGroup"
ADD COLUMN "capacity" INTEGER NOT NULL DEFAULT 15;

UPDATE "CourseGroup" AS group_row
SET "capacity" = GREATEST(
  15,
  (SELECT COUNT(*)::INTEGER FROM "GroupEnrollment" AS enrollment
   WHERE enrollment."groupId" = group_row."id" AND enrollment."status" = 'ACTIVE')
);

CREATE TABLE "GroupWaitlistEntry" (
  "id" TEXT NOT NULL,
  "groupId" TEXT NOT NULL,
  "leadId" TEXT,
  "studentId" TEXT,
  "name" TEXT NOT NULL,
  "email" TEXT,
  "normalizedEmail" TEXT,
  "phone" TEXT,
  "countryCode" TEXT,
  "normalizedPhone" TEXT,
  "status" "GroupWaitlistStatus" NOT NULL DEFAULT 'WAITING',
  "notes" TEXT,
  "offeredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GroupWaitlistEntry_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "EnrollmentOrder"
ADD COLUMN "waitlistEntryId" TEXT;

CREATE INDEX "GroupWaitlistEntry_groupId_status_createdAt_idx"
ON "GroupWaitlistEntry"("groupId", "status", "createdAt");
CREATE INDEX "GroupWaitlistEntry_studentId_idx" ON "GroupWaitlistEntry"("studentId");
CREATE INDEX "GroupWaitlistEntry_normalizedEmail_idx" ON "GroupWaitlistEntry"("normalizedEmail");
CREATE INDEX "GroupWaitlistEntry_normalizedPhone_idx" ON "GroupWaitlistEntry"("normalizedPhone");
CREATE INDEX "EnrollmentOrder_waitlistEntryId_idx" ON "EnrollmentOrder"("waitlistEntryId");

ALTER TABLE "GroupWaitlistEntry"
ADD CONSTRAINT "GroupWaitlistEntry_groupId_fkey"
FOREIGN KEY ("groupId") REFERENCES "CourseGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GroupWaitlistEntry"
ADD CONSTRAINT "GroupWaitlistEntry_leadId_fkey"
FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "GroupWaitlistEntry"
ADD CONSTRAINT "GroupWaitlistEntry_studentId_fkey"
FOREIGN KEY ("studentId") REFERENCES "StudentProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "EnrollmentOrder"
ADD CONSTRAINT "EnrollmentOrder_waitlistEntryId_fkey"
FOREIGN KEY ("waitlistEntryId") REFERENCES "GroupWaitlistEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
