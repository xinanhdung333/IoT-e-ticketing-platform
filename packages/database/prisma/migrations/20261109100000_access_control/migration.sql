-- Premium access control for API rental: zones, gates, presence (anti-passback / occupancy), events, policy.
ALTER TABLE "external_qr_codes" ADD COLUMN "zone_keys" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "external_qr_codes" ADD COLUMN "schedule" JSONB;

CREATE TABLE "access_zones" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "capacity" INTEGER,
    "occupancy" INTEGER NOT NULL DEFAULT 0,
    "near_full_percent" INTEGER NOT NULL DEFAULT 90,
    "anti_passback" BOOLEAN NOT NULL DEFAULT false,
    "schedule" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "access_zones_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "access_zones_tenant_id_is_test_key_key" ON "access_zones"("tenant_id", "is_test", "key");

CREATE TABLE "access_gates" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "gate_id" TEXT NOT NULL,
    "name" TEXT,
    "zone_id" TEXT,
    "direction" TEXT NOT NULL DEFAULT 'both',
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "access_gates_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "access_gates_tenant_id_is_test_gate_id_key" ON "access_gates"("tenant_id", "is_test", "gate_id");
ALTER TABLE "access_gates" ADD CONSTRAINT "access_gates_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "access_zones"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "access_presences" (
    "id" TEXT NOT NULL,
    "qr_id" TEXT NOT NULL,
    "zone_id" TEXT NOT NULL,
    "gate_id" TEXT NOT NULL,
    "entered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "access_presences_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "access_presences_qr_id_zone_id_key" ON "access_presences"("qr_id", "zone_id");
CREATE INDEX "access_presences_zone_id_idx" ON "access_presences"("zone_id");
ALTER TABLE "access_presences" ADD CONSTRAINT "access_presences_qr_id_fkey" FOREIGN KEY ("qr_id") REFERENCES "external_qr_codes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "access_presences" ADD CONSTRAINT "access_presences_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "access_zones"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "access_events" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "qr_id" TEXT,
    "zone_id" TEXT,
    "gate_id" TEXT NOT NULL,
    "direction" TEXT NOT NULL DEFAULT 'in',
    "decision" TEXT NOT NULL,
    "reason" TEXT,
    "risk_score" INTEGER NOT NULL DEFAULT 0,
    "risk_flags" JSONB NOT NULL DEFAULT '[]',
    "holder" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "access_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "access_events_tenant_id_is_test_created_at_idx" ON "access_events"("tenant_id", "is_test", "created_at");
CREATE INDEX "access_events_qr_id_created_at_idx" ON "access_events"("qr_id", "created_at");
CREATE INDEX "access_events_tenant_id_gate_id_created_at_idx" ON "access_events"("tenant_id", "gate_id", "created_at");

CREATE TABLE "access_policies" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "risk_block_at" INTEGER NOT NULL DEFAULT 80,
    "risk_warn_at" INTEGER NOT NULL DEFAULT 50,
    "normal_hours" JSONB,
    "max_travel_speed" DOUBLE PRECISION NOT NULL DEFAULT 15,
    "alerts" JSONB NOT NULL DEFAULT '{}',
    "widget_token" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "access_policies_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "access_policies_tenant_id_is_test_key" ON "access_policies"("tenant_id", "is_test");
CREATE UNIQUE INDEX "access_policies_widget_token_key" ON "access_policies"("widget_token");
