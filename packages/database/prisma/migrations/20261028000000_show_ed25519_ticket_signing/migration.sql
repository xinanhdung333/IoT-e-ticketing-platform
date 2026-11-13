ALTER TABLE "shows" ADD COLUMN "approved_at" TIMESTAMP(3);

CREATE TABLE "show_signing_keys" (
    "id" TEXT NOT NULL,
    "show_id" TEXT NOT NULL,
    "kid" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "public_key" TEXT NOT NULL,
    "private_key_enc" TEXT NOT NULL,
    "nonce" VARCHAR(24) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retired_at" TIMESTAMP(3),
    CONSTRAINT "show_signing_keys_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ticket_scan_logs" (
    "id" TEXT NOT NULL,
    "tid" TEXT NOT NULL,
    "show_id" TEXT,
    "gate_id" TEXT NOT NULL,
    "scanned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "result" TEXT NOT NULL,
    "reason" TEXT,
    CONSTRAINT "ticket_scan_logs_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "tickets" ADD COLUMN "kid" TEXT;
ALTER TABLE "tickets" ADD COLUMN "tier" TEXT NOT NULL DEFAULT 'general';
ALTER TABLE "tickets" ADD COLUMN "nbf" TIMESTAMP(3);
ALTER TABLE "tickets" ADD COLUMN "expires_at" TIMESTAMP(3);

CREATE UNIQUE INDEX "show_signing_keys_kid_key" ON "show_signing_keys"("kid");
CREATE UNIQUE INDEX "show_signing_keys_show_id_version_key" ON "show_signing_keys"("show_id", "version");
CREATE INDEX "show_signing_keys_show_id_status_idx" ON "show_signing_keys"("show_id", "status");
CREATE INDEX "ticket_scan_logs_tid_scanned_at_idx" ON "ticket_scan_logs"("tid", "scanned_at");
CREATE INDEX "ticket_scan_logs_show_id_scanned_at_idx" ON "ticket_scan_logs"("show_id", "scanned_at");
ALTER TABLE "show_signing_keys" ADD CONSTRAINT "show_signing_keys_show_id_fkey" FOREIGN KEY ("show_id") REFERENCES "shows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ticket_scan_logs" ADD CONSTRAINT "ticket_scan_logs_show_id_fkey" FOREIGN KEY ("show_id") REFERENCES "shows"("id") ON DELETE SET NULL ON UPDATE CASCADE;
