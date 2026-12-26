ALTER TABLE "Lead"
ADD COLUMN "countryCode" TEXT;

UPDATE "Lead"
SET "normalizedPhone" = CASE
      WHEN BTRIM("phone") LIKE '+%' THEN '+' || REGEXP_REPLACE("phone", '[^0-9]', '', 'g')
      WHEN BTRIM("phone") LIKE '00%' THEN '+' || SUBSTRING(REGEXP_REPLACE("phone", '[^0-9]', '', 'g') FROM 3)
      WHEN LENGTH(REGEXP_REPLACE("phone", '[^0-9]', '', 'g')) = 9
        THEN '+51' || REGEXP_REPLACE("phone", '[^0-9]', '', 'g')
      WHEN LENGTH(REGEXP_REPLACE("phone", '[^0-9]', '', 'g')) = 11
        AND LEFT(REGEXP_REPLACE("phone", '[^0-9]', '', 'g'), 2) = '51'
        THEN '+' || REGEXP_REPLACE("phone", '[^0-9]', '', 'g')
      ELSE "normalizedPhone"
    END,
    "countryCode" = CASE
      WHEN LENGTH(REGEXP_REPLACE("phone", '[^0-9]', '', 'g')) = 9 THEN 'PE'
      WHEN LENGTH(REGEXP_REPLACE("phone", '[^0-9]', '', 'g')) = 11
        AND LEFT(REGEXP_REPLACE("phone", '[^0-9]', '', 'g'), 2) = '51' THEN 'PE'
      ELSE NULL
    END;
