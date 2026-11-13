import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import crypto from "crypto";
import { ApiKeyScope } from "../security/api-key.decorator";
import { AuthService } from "../security/auth.service";
import { resolveTenantId } from "../security/tenant";
import { externalQrKid, getExternalQrSigningKey } from "../security/qr-signing";
import { inSchedule, parseSchedule } from "./access-schedule";
import { PrismaService } from "./prisma.service";

type Scope = { tenantId: string; isTest: boolean };
type Body = Record<string, unknown>;
const KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const GATE = /^[\x21-\x7E]{1,128}$/;
const ALERTS = ["access.duplicate_scan", "access.risk_warning", "access.risk_blocked", "gate.repeated_rejects", "zone.near_full", "zone.full"];
const WEB_ORIGIN = (process.env.WEB_ORIGIN ?? "http://localhost:3000").replace(/\/$/, "");

const bad = (message: string) => new BadRequestException({ error: "invalid_request", message });
function int(value: unknown, name: string, min: number, max: number, nullable = false): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null && nullable) return null;
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) throw bad(`${name} must be an integer ${min}-${max}${nullable ? " or null" : ""}`);
  return value as number;
}
function schedule(value: unknown, name: string) {
  if (value === undefined) return undefined;
  try { return parseSchedule(value) ?? Prisma.DbNull; } catch (error) { throw bad(`${name}: ${(error as Error).message}`); }
}

/** Premium access control administration: zones, gates, fraud policy, live operations and the public widget. */
@Injectable()
export class AccessAdminService {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService) {}

  async scope(raw: string | undefined, scope: ApiKeyScope): Promise<Scope> {
    if (!raw) throw new UnauthorizedException({ error: "missing_api_key", message: "Missing API key" });
    const key = await this.auth.getApiKey(raw);
    if (!key) throw new UnauthorizedException({ error: "invalid_api_key", message: "Invalid or expired API key" });
    if (!this.auth.apiKeyHasScope(key.scopes, scope)) throw new ForbiddenException({ error: "forbidden_scope", message: `API key does not have '${scope}' permission` });
    return { tenantId: resolveTenantId(key), isTest: key.isTest };
  }

  // ---------- Laptop Gateway (LAN, offline) ----------
  /** Gateway sync uses a ticket:verify key; the owner fields mirror QrPlatformService.owns(). */
  async gatewayScope(raw: string | undefined) {
    if (!raw) throw new UnauthorizedException({ error: "missing_api_key", message: "Missing API key" });
    const key = await this.auth.getApiKey(raw);
    if (!key) throw new UnauthorizedException({ error: "invalid_api_key", message: "Invalid or expired API key" });
    if (!this.auth.apiKeyHasScope(key.scopes, "ticket:verify")) throw new ForbiddenException({ error: "forbidden_scope", message: "API key does not have 'ticket:verify' permission" });
    return { tenantId: resolveTenantId(key), isTest: key.isTest, userId: key.userId, rentalId: key.rentalId };
  }

  private ownedCodes(g: { userId: string; isTest: boolean; rentalId: string | null }): Prisma.ExternalQrCodeWhereInput {
    return { userId: g.userId, isTest: g.isTest, apiKey: { rentalId: g.rentalId } };
  }

  /**
   * Everything a LAN gateway needs to verify this tenant's codes offline: the Ed25519 public key
   * (never the private key) and the codes, delta-synced by updated_at.
   */
  async gatewayBootstrap(raw: string | undefined, since?: string) {
    const g = await this.gatewayScope(raw);
    const key = await getExternalQrSigningKey(this.prisma, g.tenantId);
    const now = new Date();
    const sinceDate = since && Number.isFinite(Date.parse(since)) ? new Date(since) : null;
    const rows = await this.prisma.externalQrCode.findMany({
      where: { ...this.ownedCodes(g), ...(sinceDate ? { updatedAt: { gt: sinceDate } } : { revokedAt: null, expiresAt: { gt: now } }) },
      orderBy: { updatedAt: "asc" }, take: 2000
    });
    const last = rows[rows.length - 1];
    const rental = g.rentalId ? await this.prisma.apiRentalOrder.findUnique({ where: { id: g.rentalId }, select: { activeUntil: true } }) : null;
    return {
      tenant_id: g.tenantId, kid: externalQrKid(g.tenantId), public_key: key.publicKey, is_test: g.isTest,
      // Offline the gateway stops admitting this tenant's codes after the paid period (until it pulls a renewal).
      rental_active_until: rental?.activeUntil?.toISOString() ?? null,
      server_time: now.toISOString(),
      codes: rows.map((qr) => ({
        tid: qr.jti, qr_id: qr.id, max_uses: qr.maxUses, use_count: qr.useCount,
        expires_at: qr.expiresAt.toISOString(), not_before: qr.notBefore?.toISOString() ?? null,
        allowed_gate_ids: Array.isArray(qr.allowedGateIds) ? qr.allowedGateIds : [], revoked: Boolean(qr.revokedAt),
        holder_name: qr.holderName, dynamic: qr.isDynamic, last_step: qr.dynamicLastStep,
        valid_for_seconds: qr.validForSeconds, first_used_at: qr.firstUsedAt?.toISOString() ?? null,
        updated_at: qr.updatedAt.toISOString()
      })),
      next_since: last ? last.updatedAt.toISOString() : sinceDate?.toISOString() ?? now.toISOString(),
      has_more: rows.length === 2000
    };
  }

  /**
   * Uses recorded offline by the gateway. Each event applies at most once (event_id), and a use is only
   * claimed if the code still has one left online; otherwise it is reported as a conflict.
   */
  async gatewayEvents(raw: string | undefined, body: { events?: Array<{ event_id?: string; tid?: string; gate_id?: string; used_at?: string; step?: number | null; holder?: string | null }> }) {
    const g = await this.gatewayScope(raw);
    const events = Array.isArray(body?.events) ? body.events.slice(0, 500) : [];
    const processed: string[] = [];
    const accepted: string[] = [];
    const conflicts: Array<{ tid: string; reason: string }> = [];
    const rejected: Array<{ tid: string | null; reason: string }> = [];
    for (const event of events) {
      const eventId = String(event.event_id ?? "");
      if (!/^[A-Za-z0-9-]{8,80}$/.test(eventId)) continue;
      const tid = String(event.tid ?? "");
      const usedAt = event.used_at && Number.isFinite(Date.parse(event.used_at)) ? new Date(event.used_at) : new Date();
      const gateId = String(event.gate_id ?? "lan").slice(0, 128);
      const qr = tid ? await this.prisma.externalQrCode.findFirst({ where: { jti: tid, ...this.ownedCodes(g) } }) : null;
      // The event row doubles as the idempotency marker: a re-sent event hits the primary key and is skipped.
      try {
        await this.prisma.accessEvent.create({ data: { id: `gw_${eventId}`, tenantId: g.tenantId, isTest: g.isTest, qrId: qr?.id ?? null, gateId, direction: "in", decision: "allow", reason: "lan_gateway", holder: qr?.holderName ?? null, createdAt: usedAt } });
      } catch (error) {
        if ((error as { code?: string }).code === "P2002") { processed.push(eventId); continue; }
        throw error;
      }
      processed.push(eventId);
      if (!qr) {
        rejected.push({ tid: tid || null, reason: "not_found" });
        await this.prisma.accessEvent.update({ where: { id: `gw_${eventId}` }, data: { decision: "deny", reason: "lan_unknown_code" } });
        continue;
      }
      const step = Number.isInteger(event.step) ? Number(event.step) : null;
      const claimed = await this.prisma.$executeRaw`
        UPDATE external_qr_codes SET
          use_count = use_count + 1, is_used = (use_count + 1 >= max_uses), used_at = ${usedAt}, updated_at = NOW(),
          dynamic_last_step = CASE WHEN ${step}::int IS NULL THEN dynamic_last_step ELSE GREATEST(COALESCE(dynamic_last_step, -1), ${step}::int) END,
          expires_at = CASE WHEN valid_for_seconds IS NOT NULL AND first_used_at IS NULL THEN LEAST(expires_at, ${usedAt}::timestamp + valid_for_seconds * INTERVAL '1 second') ELSE expires_at END,
          first_used_at = COALESCE(first_used_at, ${usedAt})
        WHERE id = ${qr.id} AND use_count < max_uses AND revoked_at IS NULL`;
      if (claimed) accepted.push(tid);
      else {
        conflicts.push({ tid, reason: qr.revokedAt ? "revoked_online" : "no_uses_left_online" });
        await this.prisma.accessEvent.update({ where: { id: `gw_${eventId}` }, data: { decision: "deny", reason: "lan_conflict" } });
      }
    }
    return { processed_event_ids: processed, accepted, conflicts, rejected };
  }

  // ---------- zones ----------
  async listZones(s: Scope) {
    const zones = await this.prisma.accessZone.findMany({ where: s, orderBy: { key: "asc" }, include: { gates: true } });
    return { zones: zones.map((z) => this.zoneView(z)) };
  }

  async putZone(s: Scope, key: string, body: Body) {
    if (!KEY.test(key)) throw bad("zone key must be lowercase letters, digits, - or _ (max 64)");
    const name = body.name === undefined ? undefined : String(body.name).trim().slice(0, 120);
    if (name !== undefined && !name) throw bad("name must not be empty");
    const data = {
      ...(name !== undefined ? { name } : {}),
      ...(body.capacity !== undefined ? { capacity: int(body.capacity, "capacity", 1, 1_000_000, true) } : {}),
      ...(body.near_full_percent !== undefined ? { nearFullPercent: int(body.near_full_percent, "near_full_percent", 1, 100) as number } : {}),
      ...(body.anti_passback !== undefined ? { antiPassback: Boolean(body.anti_passback) } : {}),
      ...(body.schedule !== undefined ? { schedule: schedule(body.schedule, "schedule") } : {})
    };
    const zone = await this.prisma.accessZone.upsert({
      where: { tenantId_isTest_key: { ...s, key } },
      update: data,
      create: { ...s, key, name: name ?? key, ...data },
      include: { gates: true }
    });
    return this.zoneView(zone);
  }

  async deleteZone(s: Scope, key: string) {
    const removed = await this.prisma.accessZone.deleteMany({ where: { ...s, key } });
    if (!removed.count) throw new NotFoundException({ error: "zone_not_found", message: "Zone not found" });
    return { deleted: true, key };
  }

  /** End of day / after an evacuation: everyone is considered outside. */
  async resetZone(s: Scope, key: string) {
    const zone = await this.prisma.accessZone.findUnique({ where: { tenantId_isTest_key: { ...s, key } } });
    if (!zone) throw new NotFoundException({ error: "zone_not_found", message: "Zone not found" });
    const [removed] = await this.prisma.$transaction([
      this.prisma.accessPresence.deleteMany({ where: { zoneId: zone.id } }),
      this.prisma.accessZone.update({ where: { id: zone.id }, data: { occupancy: 0 } })
    ]);
    return { key, cleared: removed.count, occupancy: 0 };
  }

  // ---------- gates ----------
  async listGates(s: Scope) {
    const gates = await this.prisma.accessGate.findMany({ where: s, orderBy: { gateId: "asc" }, include: { zone: true } });
    return { gates: gates.map((g) => this.gateView(g)) };
  }

  async putGate(s: Scope, gateId: string, body: Body) {
    if (!GATE.test(gateId)) throw bad("gate_id must be 1-128 printable characters");
    let zoneId: string | null | undefined;
    if (body.zone !== undefined) {
      if (body.zone === null) zoneId = null;
      else {
        const zone = await this.prisma.accessZone.findUnique({ where: { tenantId_isTest_key: { ...s, key: String(body.zone) } } });
        if (!zone) throw bad(`zone '${String(body.zone)}' does not exist; create it with PUT /api/v1/access/zones/{key}`);
        zoneId = zone.id;
      }
    }
    if (body.direction !== undefined && !["in", "out", "both"].includes(String(body.direction))) throw bad("direction must be in, out or both");
    for (const [name, min, max] of [["lat", -90, 90], ["lng", -180, 180]] as const) {
      const v = body[name];
      if (v !== undefined && v !== null && (typeof v !== "number" || v < min || v > max)) throw bad(`${name} must be a number ${min}..${max} or null`);
    }
    const data = {
      ...(body.name !== undefined ? { name: body.name === null ? null : String(body.name).slice(0, 120) } : {}),
      ...(zoneId !== undefined ? { zoneId } : {}),
      ...(body.direction !== undefined ? { direction: String(body.direction) } : {}),
      ...(body.lat !== undefined ? { lat: body.lat as number | null } : {}),
      ...(body.lng !== undefined ? { lng: body.lng as number | null } : {})
    };
    const gate = await this.prisma.accessGate.upsert({
      where: { tenantId_isTest_gateId: { ...s, gateId } }, update: data, create: { ...s, gateId, ...data }, include: { zone: true }
    });
    return this.gateView(gate);
  }

  async deleteGate(s: Scope, gateId: string) {
    const removed = await this.prisma.accessGate.deleteMany({ where: { ...s, gateId } });
    if (!removed.count) throw new NotFoundException({ error: "gate_not_found", message: "Gate not found" });
    return { deleted: true, gate_id: gateId };
  }

  // ---------- fraud shield & alerts policy ----------
  async getPolicy(s: Scope) {
    const row = await this.prisma.accessPolicy.findUnique({ where: { tenantId_isTest: s } });
    return this.policyView(row);
  }

  async putPolicy(s: Scope, body: Body) {
    const block = int(body.risk_block_at, "risk_block_at", 1, 101);
    const warn = int(body.risk_warn_at, "risk_warn_at", 1, 101);
    const current = await this.prisma.accessPolicy.findUnique({ where: { tenantId_isTest: s } });
    if ((warn ?? current?.riskWarnAt ?? 50) > (block ?? current?.riskBlockAt ?? 80)) throw bad("risk_warn_at must not exceed risk_block_at (101 disables blocking)");
    let alerts: Record<string, boolean> | undefined;
    if (body.alerts !== undefined) {
      if (!body.alerts || typeof body.alerts !== "object" || Array.isArray(body.alerts)) throw bad(`alerts must be an object like {"zone.near_full": false}`);
      alerts = {};
      for (const [name, on] of Object.entries(body.alerts as Body)) {
        if (!ALERTS.includes(name)) throw bad(`unknown alert '${name}'; known: ${ALERTS.join(", ")}`);
        alerts[name] = Boolean(on);
      }
    }
    if (body.max_travel_speed !== undefined && (typeof body.max_travel_speed !== "number" || body.max_travel_speed <= 0 || body.max_travel_speed > 1000)) throw bad("max_travel_speed must be metres per second (0-1000]");
    const data = {
      ...(block !== undefined ? { riskBlockAt: block as number } : {}),
      ...(warn !== undefined ? { riskWarnAt: warn as number } : {}),
      ...(body.normal_hours !== undefined ? { normalHours: schedule(body.normal_hours, "normal_hours") } : {}),
      ...(body.max_travel_speed !== undefined ? { maxTravelSpeed: body.max_travel_speed as number } : {}),
      ...(alerts ? { alerts: { ...((current?.alerts as Body) ?? {}), ...alerts } as Prisma.InputJsonValue } : {})
    };
    const row = await this.prisma.accessPolicy.upsert({ where: { tenantId_isTest: s }, update: data, create: { ...s, ...data } });
    return this.policyView(row);
  }

  /** Creates (or replaces) the public read-only widget link. */
  async rotateWidget(s: Scope) {
    const widgetToken = crypto.randomBytes(18).toString("base64url");
    const row = await this.prisma.accessPolicy.upsert({ where: { tenantId_isTest: s }, update: { widgetToken }, create: { ...s, widgetToken } });
    return this.policyView(row);
  }

  // ---------- live operations ----------
  async live(s: Scope, minutes = 60) {
    const window = Math.min(Math.max(Math.floor(minutes) || 60, 5), 180);
    const now = Date.now();
    const since = new Date(now - window * 60_000);
    const [zones, events, gates] = await Promise.all([
      this.prisma.accessZone.findMany({ where: s, orderBy: { key: "asc" }, include: { gates: true } }),
      this.prisma.accessEvent.findMany({ where: { ...s, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 20000 }),
      this.prisma.accessGate.findMany({ where: s, select: { gateId: true, name: true } })
    ]);
    const gateNames = new Map(gates.map((g) => [g.gateId, g.name]));
    const zoneKeys = new Map(zones.map((z) => [z.id, z.key]));
    const startMinute = Math.floor(since.getTime() / 60_000) + 1;
    const perMinute = Array.from({ length: window }, (_, i) => ({ t: new Date((startMinute + i) * 60_000).toISOString(), in: 0, out: 0, denied: 0 }));
    const busy = new Map<string, { gate_id: string; name: string | null; allowed: number; denied: number }>();
    let warnings = 0;
    for (const e of events) {
      const slot = perMinute[Math.floor(e.createdAt.getTime() / 60_000) - startMinute];
      if (slot) { if (e.decision === "deny") slot.denied++; else if (e.direction === "out") slot.out++; else slot.in++; }
      if (now - e.createdAt.getTime() <= 15 * 60_000) {
        const g = busy.get(e.gateId) ?? { gate_id: e.gateId, name: gateNames.get(e.gateId) ?? null, allowed: 0, denied: 0 };
        if (e.decision === "deny") g.denied++; else g.allowed++;
        busy.set(e.gateId, g);
      }
      if (e.reason === "risk_warning" || e.riskScore > 0 && e.decision === "deny" && /fraud shield/.test(e.reason ?? "")) warnings++;
    }
    const sum = (k: "in" | "out" | "denied") => perMinute.reduce((t, m) => t + m[k], 0);
    const lastMinutes = perMinute.slice(-5);
    return {
      window_minutes: window, generated_at: new Date(now).toISOString(),
      totals: {
        inside: zones.reduce((t, z) => t + z.occupancy, 0), entries: sum("in"), exits: sum("out"), denied: sum("denied"), risk_alerts: warnings,
        entries_per_minute_5m: Math.round((lastMinutes.reduce((t, m) => t + m.in, 0) / lastMinutes.length) * 10) / 10
      },
      zones: zones.map((z) => this.zoneView(z)),
      per_minute: perMinute,
      busiest_gates: [...busy.values()].sort((a, b) => b.allowed + b.denied - (a.allowed + a.denied)).slice(0, 8),
      recent: events.slice(0, 25).map((e) => ({
        at: e.createdAt.toISOString(), gate_id: e.gateId, zone: e.zoneId ? zoneKeys.get(e.zoneId) ?? null : null, direction: e.direction,
        decision: e.decision, reason: e.reason, holder: e.holder, risk_score: e.riskScore, risk_flags: e.riskFlags
      }))
    };
  }

  async events(s: Scope, query: { limit?: string; decision?: string; gate_id?: string; before?: string }) {
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 500);
    const where: Prisma.AccessEventWhereInput = { ...s };
    if (query.decision === "allow" || query.decision === "deny") where.decision = query.decision;
    if (query.gate_id) where.gateId = query.gate_id;
    if (query.before && Number.isFinite(Date.parse(query.before))) where.createdAt = { lt: new Date(query.before) };
    const rows = await this.prisma.accessEvent.findMany({ where, orderBy: { createdAt: "desc" }, take: limit });
    return { events: rows.map((e) => ({ id: e.id, at: e.createdAt.toISOString(), qr_id: e.qrId, gate_id: e.gateId, direction: e.direction, decision: e.decision, reason: e.reason, holder: e.holder, risk_score: e.riskScore, risk_flags: e.riskFlags })) };
  }

  /** Public widget data: occupancy and flow only, never names. */
  async widget(token: string) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw new NotFoundException({ error: "widget_not_found", message: "Widget not found" });
    const policy = await this.prisma.accessPolicy.findUnique({ where: { widgetToken: token } });
    if (!policy) throw new NotFoundException({ error: "widget_not_found", message: "Widget not found" });
    const live = await this.live({ tenantId: policy.tenantId, isTest: policy.isTest }, 30);
    return {
      generated_at: live.generated_at, is_test: policy.isTest, inside: live.totals.inside, entries_per_minute_5m: live.totals.entries_per_minute_5m,
      zones: live.zones.map((z) => ({ key: z.key, name: z.name, occupancy: z.occupancy, capacity: z.capacity, percent: z.percent, status: z.status, open: z.open })),
      per_minute: live.per_minute.map((m) => ({ t: m.t, in: m.in, out: m.out }))
    };
  }

  private zoneView(z: { key: string; name: string; capacity: number | null; occupancy: number; nearFullPercent: number; antiPassback: boolean; schedule: unknown; gates?: { gateId: string; direction: string }[]; updatedAt: Date }) {
    const percent = z.capacity ? Math.round((z.occupancy / z.capacity) * 100) : null;
    return {
      key: z.key, name: z.name, occupancy: z.occupancy, capacity: z.capacity, percent, near_full_percent: z.nearFullPercent,
      status: !z.capacity ? "ok" : z.occupancy >= z.capacity ? "full" : (percent ?? 0) >= z.nearFullPercent ? "near_full" : "ok",
      open: inSchedule(z.schedule), anti_passback: z.antiPassback, schedule: z.schedule ?? null,
      gates: (z.gates ?? []).map((g) => ({ gate_id: g.gateId, direction: g.direction })), updated_at: z.updatedAt.toISOString()
    };
  }

  private gateView(g: { gateId: string; name: string | null; direction: string; lat: number | null; lng: number | null; zone: { key: string } | null }) {
    return { gate_id: g.gateId, name: g.name, zone: g.zone?.key ?? null, direction: g.direction, lat: g.lat, lng: g.lng };
  }

  private policyView(row: { riskBlockAt: number; riskWarnAt: number; normalHours: unknown; maxTravelSpeed: number; alerts: unknown; widgetToken: string | null } | null) {
    const alerts = (row?.alerts && typeof row.alerts === "object" ? row.alerts : {}) as Body;
    return {
      risk_block_at: row?.riskBlockAt ?? 80, risk_warn_at: row?.riskWarnAt ?? 50, normal_hours: row?.normalHours ?? null,
      max_travel_speed: row?.maxTravelSpeed ?? 15,
      alerts: Object.fromEntries(ALERTS.map((name) => [name, alerts[name] !== false])),
      widget_url: row?.widgetToken ? `${WEB_ORIGIN}/widget/${row.widgetToken}` : null,
      widget_token: row?.widgetToken ?? null
    };
  }
}
