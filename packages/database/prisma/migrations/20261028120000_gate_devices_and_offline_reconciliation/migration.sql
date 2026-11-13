CREATE TABLE "gate_devices" (
    "id" TEXT NOT NULL,
    "show_id" TEXT NOT NULL,
    "gate_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "max_offline_minutes" INTEGER NOT NULL DEFAULT 30,
    "last_sync_at" TIMESTAMP(3),
    "last_usage_sync_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "gate_devices_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "gate_scan_events" (
    "id" TEXT NOT NULL,
    "show_id" TEXT NOT NULL,
    "gate_id" TEXT NOT NULL,
    "tid" TEXT NOT NULL,
    "used_at" TIMESTAMP(3) NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "result" TEXT NOT NULL DEFAULT 'ACCEPTED',
    CONSTRAINT "gate_scan_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "gate_scan_audits" (
    "id" TEXT NOT NULL,
    "show_id" TEXT NOT NULL,
    "gate_id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "tid" TEXT,
    "scanned_at" TIMESTAMP(3) NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "result" TEXT NOT NULL,
    "reason" TEXT,
    CONSTRAINT "gate_scan_audits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "gate_devices_token_hash_key" ON "gate_devices"("token_hash");
CREATE UNIQUE INDEX "gate_devices_show_id_gate_id_key" ON "gate_devices"("show_id", "gate_id");
CREATE INDEX "gate_devices_show_id_status_idx" ON "gate_devices"("show_id", "status");
CREATE UNIQUE INDEX "gate_scan_events_show_id_gate_id_tid_key" ON "gate_scan_events"("show_id", "gate_id", "tid");
CREATE INDEX "gate_scan_events_show_id_tid_idx" ON "gate_scan_events"("show_id", "tid");
CREATE INDEX "gate_scan_events_gate_id_received_at_idx" ON "gate_scan_events"("gate_id", "received_at");
CREATE UNIQUE INDEX "gate_scan_audits_show_id_gate_id_event_id_key" ON "gate_scan_audits"("show_id", "gate_id", "event_id");
CREATE INDEX "gate_scan_audits_show_id_scanned_at_idx" ON "gate_scan_audits"("show_id", "scanned_at");
CREATE INDEX "gate_scan_audits_show_id_tid_idx" ON "gate_scan_audits"("show_id", "tid");
ALTER TABLE "gate_devices" ADD CONSTRAINT "gate_devices_show_id_fkey" FOREIGN KEY ("show_id") REFERENCES "shows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "gate_scan_events" ADD CONSTRAINT "gate_scan_events_show_id_fkey" FOREIGN KEY ("show_id") REFERENCES "shows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "gate_scan_events" ADD CONSTRAINT "gate_scan_events_show_id_gate_id_fkey" FOREIGN KEY ("show_id", "gate_id") REFERENCES "gate_devices"("show_id", "gate_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "gate_scan_audits" ADD CONSTRAINT "gate_scan_audits_show_id_fkey" FOREIGN KEY ("show_id") REFERENCES "shows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "gate_scan_audits" ADD CONSTRAINT "gate_scan_audits_show_id_gate_id_fkey" FOREIGN KEY ("show_id", "gate_id") REFERENCES "gate_devices"("show_id", "gate_id") ON DELETE CASCADE ON UPDATE CASCADE;
