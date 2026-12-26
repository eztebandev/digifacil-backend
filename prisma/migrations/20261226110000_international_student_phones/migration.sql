ALTER TABLE "StudentProfile"
ADD COLUMN "countryCode" TEXT,
ADD COLUMN "normalizedPhone" TEXT;

UPDATE "StudentProfile"
SET "normalizedPhone" = CASE
      WHEN "phone" IS NULL OR BTRIM("phone") = '' THEN NULL
      WHEN BTRIM("phone") LIKE '+%' THEN '+' || REGEXP_REPLACE("phone", '[^0-9]', '', 'g')
      WHEN BTRIM("phone") LIKE '00%' THEN '+' || SUBSTRING(REGEXP_REPLACE("phone", '[^0-9]', '', 'g') FROM 3)
      WHEN LENGTH(REGEXP_REPLACE("phone", '[^0-9]', '', 'g')) = 9
        THEN '+51' || REGEXP_REPLACE("phone", '[^0-9]', '', 'g')
      WHEN LENGTH(REGEXP_REPLACE("phone", '[^0-9]', '', 'g')) = 11
        AND LEFT(REGEXP_REPLACE("phone", '[^0-9]', '', 'g'), 2) = '51'
        THEN '+' || REGEXP_REPLACE("phone", '[^0-9]', '', 'g')
      ELSE NULL
    END,
    "countryCode" = CASE
      WHEN LENGTH(REGEXP_REPLACE(COALESCE("phone", ''), '[^0-9]', '', 'g')) = 9 THEN 'PE'
      WHEN LENGTH(REGEXP_REPLACE(COALESCE("phone", ''), '[^0-9]', '', 'g')) = 11
        AND LEFT(REGEXP_REPLACE(COALESCE("phone", ''), '[^0-9]', '', 'g'), 2) = '51' THEN 'PE'
      ELSE NULL
    END;

CREATE INDEX "StudentProfile_normalizedPhone_idx" ON "StudentProfile"("normalizedPhone");
