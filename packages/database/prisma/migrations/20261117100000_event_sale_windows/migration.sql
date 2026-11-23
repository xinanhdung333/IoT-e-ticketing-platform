ALTER TABLE "shows"
  ADD COLUMN "sale_start_at" TIMESTAMP(3),
  ADD COLUMN "sale_end_at" TIMESTAMP(3),
  ADD COLUMN "promo_start_at" TIMESTAMP(3),
  ADD COLUMN "promo_end_at" TIMESTAMP(3);

UPDATE "shows"
SET "end_at" = CASE
  WHEN "status" = 'ACTIVE' AND "start_at" <= CURRENT_TIMESTAMP
    THEN GREATEST("start_at" + INTERVAL '3 hours', CURRENT_TIMESTAMP + INTERVAL '3 hours')
  ELSE "start_at" + INTERVAL '3 hours'
END
WHERE "end_at" IS NULL;

ALTER TABLE "shows" ALTER COLUMN "end_at" SET NOT NULL;
