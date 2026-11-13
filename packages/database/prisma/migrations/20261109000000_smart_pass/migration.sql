-- Smart Pass: holder identity, hosted pass page and rotating (dynamic) codes for API-rental QR codes.
ALTER TABLE "external_qr_codes" ADD COLUMN "holder_name" TEXT;
ALTER TABLE "external_qr_codes" ADD COLUMN "holder_photo_url" TEXT;
ALTER TABLE "external_qr_codes" ADD COLUMN "pass_token" TEXT;
ALTER TABLE "external_qr_codes" ADD COLUMN "is_dynamic" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "external_qr_codes" ADD COLUMN "dynamic_last_step" INTEGER;
CREATE UNIQUE INDEX "external_qr_codes_pass_token_key" ON "external_qr_codes"("pass_token");
