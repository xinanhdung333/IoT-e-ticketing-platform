-- API rental subscription period + renewals, and the Gate Kit (hardware) add-on.
ALTER TABLE "api_rental_orders" ADD COLUMN "active_until" TIMESTAMP(3);
ALTER TABLE "api_rental_orders" ADD COLUMN "pending_renewal_months" INTEGER;
ALTER TABLE "api_rental_orders" ADD COLUMN "pending_renewal_amount" INTEGER;
ALTER TABLE "api_rental_orders" ADD COLUMN "hardware_gates" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "api_rental_orders" ADD COLUMN "hardware_unit_price" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "api_rental_orders" ADD COLUMN "shipping" JSONB;
-- Existing paid rentals: period counted from when they were last updated to ACTIVE (best available: updated_at).
UPDATE "api_rental_orders" SET "active_until" = "updated_at" + make_interval(months => "duration") WHERE "status" = 'ACTIVE' AND "active_until" IS NULL;
