ALTER TABLE "ticket_scan_logs"
  ADD COLUMN "device_id" TEXT,
  ADD COLUMN "operator_id" TEXT,
  ADD COLUMN "channel" TEXT NOT NULL DEFAULT 'hardware',
  ADD COLUMN "lane" TEXT,
  ADD COLUMN "latency_ms" INTEGER;

CREATE TABLE "scan_assignments" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "show_id" TEXT NOT NULL,
  "owner_id" TEXT NOT NULL,
  "zone" TEXT,
  "token_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "revoked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "scan_assignments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "scan_assignments_token_hash_key" ON "scan_assignments"("token_hash");
CREATE INDEX "scan_assignments_user_id_show_id_expires_at_idx" ON "scan_assignments"("user_id", "show_id", "expires_at");
CREATE INDEX "scan_assignments_owner_id_show_id_created_at_idx" ON "scan_assignments"("owner_id", "show_id", "created_at");
ALTER TABLE "scan_assignments" ADD CONSTRAINT "scan_assignments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "scan_assignments" ADD CONSTRAINT "scan_assignments_show_id_fkey" FOREIGN KEY ("show_id") REFERENCES "shows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "scan_assignments" ADD CONSTRAINT "scan_assignments_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
