CREATE TABLE "voucher_campaigns" (
  "id" TEXT NOT NULL,
  "owner_id" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "image_url" TEXT,
  "theme_color" TEXT NOT NULL DEFAULT '#18181b',
  "discount_type" TEXT NOT NULL,
  "discount_value" INTEGER,
  "max_discount" INTEGER,
  "minimum_order" INTEGER,
  "gift_description" TEXT,
  "included_categories" JSONB,
  "excluded_categories" JSONB,
  "allow_combine" BOOLEAN NOT NULL DEFAULT false,
  "starts_at" TIMESTAMP(3) NOT NULL,
  "ends_at" TIMESTAMP(3) NOT NULL,
  "expiry_mode" TEXT NOT NULL,
  "valid_until" TIMESTAMP(3),
  "valid_days" INTEGER,
  "daily_start_minute" INTEGER,
  "daily_end_minute" INTEGER,
  "total_codes" INTEGER NOT NULL,
  "max_per_person" INTEGER NOT NULL DEFAULT 1,
  "uses_per_code" INTEGER NOT NULL DEFAULT 1,
  "issue_mode" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "issued_count" INTEGER NOT NULL DEFAULT 0,
  "used_count" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "voucher_campaigns_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "voucher_campaigns_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "voucher_campaigns_window_check" CHECK ("ends_at" > "starts_at"),
  CONSTRAINT "voucher_campaigns_quota_check" CHECK ("total_codes" > 0 AND "issued_count" >= 0 AND "issued_count" <= "total_codes" AND "used_count" >= 0),
  CONSTRAINT "voucher_campaigns_limits_check" CHECK ("max_per_person" > 0 AND "uses_per_code" > 0),
  CONSTRAINT "voucher_campaigns_type_check" CHECK ("discount_type" IN ('PERCENT','AMOUNT','GIFT','FIXED_PRICE')),
  CONSTRAINT "voucher_campaigns_expiry_check" CHECK (("expiry_mode" = 'FIXED_DATE' AND "valid_until" IS NOT NULL) OR ("expiry_mode" = 'DAYS_AFTER_CLAIM' AND "valid_days" > 0)),
  CONSTRAINT "voucher_campaigns_time_check" CHECK (("daily_start_minute" IS NULL AND "daily_end_minute" IS NULL) OR ("daily_start_minute" BETWEEN 0 AND 1439 AND "daily_end_minute" BETWEEN 1 AND 1440 AND "daily_end_minute" > "daily_start_minute")),
  CONSTRAINT "voucher_campaigns_percent_check" CHECK ("discount_type" <> 'PERCENT' OR ("discount_value" BETWEEN 1 AND 100 AND ("max_discount" > 0 OR "minimum_order" > 0))),
  CONSTRAINT "voucher_campaigns_amount_check" CHECK ("discount_type" NOT IN ('AMOUNT','FIXED_PRICE') OR "discount_value" >= 0),
  CONSTRAINT "voucher_campaigns_gift_check" CHECK ("discount_type" <> 'GIFT' OR ("gift_description" IS NOT NULL AND length(trim("gift_description")) > 0))
);
CREATE UNIQUE INDEX "voucher_campaigns_slug_key" ON "voucher_campaigns"("slug");
CREATE INDEX "voucher_campaigns_owner_id_created_at_idx" ON "voucher_campaigns"("owner_id", "created_at");
CREATE INDEX "voucher_campaigns_status_starts_at_ends_at_idx" ON "voucher_campaigns"("status", "starts_at", "ends_at");

CREATE TABLE "voucher_stores" (
  "id" TEXT NOT NULL,
  "campaign_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "voucher_stores_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "voucher_stores_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "voucher_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "voucher_stores_campaign_id_idx" ON "voucher_stores"("campaign_id");

CREATE TABLE "voucher_store_staff" (
  "id" TEXT NOT NULL,
  "store_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "voucher_store_staff_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "voucher_store_staff_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "voucher_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "voucher_store_staff_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "voucher_store_staff_store_id_user_id_key" ON "voucher_store_staff"("store_id", "user_id");
CREATE INDEX "voucher_store_staff_user_id_idx" ON "voucher_store_staff"("user_id");

CREATE TABLE "voucher_signing_keys" (
  "id" TEXT NOT NULL,
  "campaign_id" TEXT NOT NULL,
  "kid" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key_enc" TEXT NOT NULL,
  "nonce" VARCHAR(24) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "voucher_signing_keys_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "voucher_signing_keys_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "voucher_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "voucher_signing_keys_kid_key" ON "voucher_signing_keys"("kid");
CREATE UNIQUE INDEX "voucher_signing_keys_campaign_id_version_key" ON "voucher_signing_keys"("campaign_id", "version");
CREATE INDEX "voucher_signing_keys_campaign_id_status_idx" ON "voucher_signing_keys"("campaign_id", "status");

CREATE TABLE "voucher_codes" (
  "id" TEXT NOT NULL,
  "campaign_id" TEXT NOT NULL,
  "jti" TEXT NOT NULL,
  "kid" TEXT NOT NULL,
  "qr_token" TEXT NOT NULL,
  "recipient_email" TEXT,
  "recipient_phone" TEXT,
  "status" TEXT NOT NULL DEFAULT 'ISSUED',
  "expires_at" TIMESTAMP(3) NOT NULL,
  "use_count" INTEGER NOT NULL DEFAULT 0,
  "max_uses" INTEGER NOT NULL DEFAULT 1,
  "hold_expires_at" TIMESTAMP(3),
  "held_by_user_id" TEXT,
  "held_store_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "voucher_codes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "voucher_codes_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "voucher_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "voucher_codes_held_by_user_id_fkey" FOREIGN KEY ("held_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "voucher_codes_held_store_id_fkey" FOREIGN KEY ("held_store_id") REFERENCES "voucher_stores"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "voucher_codes_use_check" CHECK ("use_count" >= 0 AND "max_uses" > 0)
);
CREATE UNIQUE INDEX "voucher_codes_jti_key" ON "voucher_codes"("jti");
CREATE UNIQUE INDEX "voucher_codes_qr_token_key" ON "voucher_codes"("qr_token");
CREATE INDEX "voucher_codes_campaign_id_status_expires_at_idx" ON "voucher_codes"("campaign_id", "status", "expires_at");
CREATE INDEX "voucher_codes_campaign_id_recipient_email_idx" ON "voucher_codes"("campaign_id", "recipient_email");
CREATE INDEX "voucher_codes_campaign_id_recipient_phone_idx" ON "voucher_codes"("campaign_id", "recipient_phone");
CREATE INDEX "voucher_codes_status_hold_expires_at_idx" ON "voucher_codes"("status", "hold_expires_at");

CREATE TABLE "voucher_redemptions" (
  "id" TEXT NOT NULL,
  "campaign_id" TEXT NOT NULL,
  "code_id" TEXT NOT NULL,
  "store_id" TEXT NOT NULL,
  "staff_id" TEXT,
  "order_total" INTEGER NOT NULL,
  "discount" INTEGER NOT NULL DEFAULT 0,
  "result" TEXT NOT NULL,
  "reason" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "voucher_redemptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "voucher_redemptions_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "voucher_campaigns"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "voucher_redemptions_code_id_fkey" FOREIGN KEY ("code_id") REFERENCES "voucher_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "voucher_redemptions_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "voucher_stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "voucher_redemptions_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "voucher_redemptions_amount_check" CHECK ("order_total" >= 0 AND "discount" >= 0 AND "discount" <= "order_total")
);
CREATE INDEX "voucher_redemptions_campaign_id_created_at_idx" ON "voucher_redemptions"("campaign_id", "created_at");
CREATE INDEX "voucher_redemptions_store_id_created_at_idx" ON "voucher_redemptions"("store_id", "created_at");
