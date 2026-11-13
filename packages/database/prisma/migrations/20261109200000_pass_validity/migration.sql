-- Validity counted from the first accepted scan (hourly tickets) for API-rental QR codes.
ALTER TABLE "external_qr_codes" ADD COLUMN "valid_for_seconds" INTEGER;
ALTER TABLE "external_qr_codes" ADD COLUMN "first_used_at" TIMESTAMP(3);
