ALTER TABLE "gate_devices"
  ADD COLUMN "public_key" TEXT,
  ADD COLUMN "paired_at" TIMESTAMP(3),
  ADD COLUMN "pairing_expires_at" TIMESTAMP(3),
  ADD COLUMN "last_heartbeat_at" TIMESTAMP(3),
  ADD COLUMN "device_time" TIMESTAMP(3),
  ADD COLUMN "firmware_version" TEXT,
  ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'online',
  ADD COLUMN "last_counter" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "challenge_nonce" TEXT,
  ADD COLUMN "challenge_expires_at" TIMESTAMP(3);

CREATE TABLE "gate_pairing_codes" (
  "id" TEXT NOT NULL,
  "show_id" TEXT NOT NULL,
  "gate_id" TEXT NOT NULL,
  "code_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "consumed_at" TIMESTAMP(3),
  CONSTRAINT "gate_pairing_codes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "gate_pairing_codes_show_id_fkey" FOREIGN KEY ("show_id") REFERENCES "shows"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "gate_pairing_codes_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "gate_pairing_codes_code_hash_key" ON "gate_pairing_codes"("code_hash");
CREATE INDEX "gate_pairing_codes_show_id_gate_id_expires_at_idx" ON "gate_pairing_codes"("show_id", "gate_id", "expires_at");
