ALTER TABLE "Lead"
ADD COLUMN "normalizedPhone" TEXT,
ADD COLUMN "normalizedEmail" TEXT;

UPDATE "Lead"
SET "normalizedEmail" = NULLIF(LOWER(BTRIM("email")), ''),
    "normalizedPhone" = NULLIF(REGEXP_REPLACE("phone", '[^0-9]', '', 'g'), '');

UPDATE "Lead"
SET "normalizedPhone" = SUBSTRING("normalizedPhone" FROM 3)
WHERE LENGTH("normalizedPhone") = 11
  AND LEFT("normalizedPhone", 2) = '51';

CREATE INDEX "Lead_normalizedPhone_idx" ON "Lead"("normalizedPhone");
CREATE INDEX "Lead_normalizedEmail_idx" ON "Lead"("normalizedEmail");
