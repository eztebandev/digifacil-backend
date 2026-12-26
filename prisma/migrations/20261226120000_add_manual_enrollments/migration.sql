CREATE TYPE "EnrollmentOrderStatus" AS ENUM ('PENDING_PAYMENT', 'PAYMENT_REPORTED', 'CONFIRMED', 'REJECTED', 'CANCELLED');
CREATE TYPE "PaymentMethod" AS ENUM ('YAPE', 'BANK_TRANSFER');

CREATE TABLE "EnrollmentOrder" (
  "id" TEXT NOT NULL,
  "leadId" TEXT,
  "studentId" TEXT,
  "groupId" TEXT NOT NULL,
  "customerFirstName" TEXT NOT NULL,
  "customerLastName" TEXT NOT NULL,
  "customerEmail" TEXT NOT NULL,
  "customerPhone" TEXT,
  "customerCountryCode" TEXT,
  "customerNormalizedPhone" TEXT,
  "amount" DECIMAL(10,2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'PEN',
  "paymentMethod" "PaymentMethod" NOT NULL,
  "paymentReference" TEXT,
  "paidAt" TIMESTAMP(3),
  "status" "EnrollmentOrderStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
  "notes" TEXT,
  "paymentProofPath" TEXT,
  "paymentProofFileName" TEXT,
  "paymentProofMimeType" TEXT,
  "paymentProofUploadedAt" TIMESTAMP(3),
  "confirmedAt" TIMESTAMP(3),
  "accessEmailStatus" TEXT,
  "accessEmailError" TEXT,
  "accessEmailSentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EnrollmentOrder_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AccountActivation" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AccountActivation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AccountActivation_tokenHash_key" ON "AccountActivation"("tokenHash");
CREATE INDEX "AccountActivation_userId_expiresAt_idx" ON "AccountActivation"("userId", "expiresAt");
CREATE INDEX "EnrollmentOrder_status_createdAt_idx" ON "EnrollmentOrder"("status", "createdAt");
CREATE INDEX "EnrollmentOrder_studentId_idx" ON "EnrollmentOrder"("studentId");
CREATE INDEX "EnrollmentOrder_groupId_idx" ON "EnrollmentOrder"("groupId");
CREATE INDEX "EnrollmentOrder_leadId_idx" ON "EnrollmentOrder"("leadId");

ALTER TABLE "EnrollmentOrder"
ADD CONSTRAINT "EnrollmentOrder_leadId_fkey"
FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EnrollmentOrder"
ADD CONSTRAINT "EnrollmentOrder_studentId_fkey"
FOREIGN KEY ("studentId") REFERENCES "StudentProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EnrollmentOrder"
ADD CONSTRAINT "EnrollmentOrder_groupId_fkey"
FOREIGN KEY ("groupId") REFERENCES "CourseGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AccountActivation"
ADD CONSTRAINT "AccountActivation_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
