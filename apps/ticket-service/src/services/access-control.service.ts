import { Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "crypto";
import { inSchedule } from "./access-schedule";
import { PrismaService } from "./prisma.service";
import { generateSecret, sealSecret } from "./secret-box";

// Premium access control for API-rental codes: zones, time windows, anti-passback, capacity,
// the fraud shield (risk score) and webhook alerts. Called by TicketVerificationService.

export type Direction = "in" | "out";
export type AccessContext = { tenantId: string; rentalId: string | null; isTest: boolean; gateId: string; now: Date };
export type Zone = { id: string; key: string; name: string; capacity: number | null; occupancy: number; nearFullPercent: number; antiPassback: boolean; schedule: unknown };
export type Gate = { gateId: string; zoneId: string | null; direction: string; lat: number | null; lng: number | null; zone: Zone | null };
export type RiskFlag = { code: string; points: number; detail?: string };
export type Risk = { score: number; flags: RiskFlag[] };
export type Policy = { riskBlockAt: number; riskWarnAt: number; normalHours: unknown; maxTravelSpeed: number; alerts: Record<string, unknown> };
type QrLike = { id: string; holderName?: string | null; zoneKeys?: unknown; schedule?: unknown };

const DEFAULT_POLICY: Policy = { riskBlockAt: 80, riskWarnAt: 50, normalHours: null, maxTravelSpeed: 15, alerts: {} };
const DUPLICATE_REASONS = [/already inside/i, /already used/i, /already scanned/i];

export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

@Injectable()
export class AccessControlService {
  private readonly logger = new Logger(AccessControlService.name);
  constructor(private readonly prisma: PrismaService) {}

  async gate(ctx: AccessContext): Promise<Gate | null> {
    return this.prisma.accessGate.findUnique({
      where: { tenantId_isTest_gateId: { tenantId: ctx.tenantId, isTest: ctx.isTest, gateId: ctx.gateId } }, include: { zone: true }
    }) as Promise<Gate | null>;
  }

  /** A gate set to "in" or "out" decides; a "both" gate (or an unregistered one) follows the request, default in. */
  direction(gate: Gate | null, requested?: string): Direction {
    if (gate?.direction === "in" || gate?.direction === "out") return gate.direction;
    return requested === "out" ? "out" : "in";
  }

  /** Zone permission and time windows (zone and pass). Returns a deny reason or null. */
  rules(qr: QrLike, zone: Zone | null, now: Date): string | null {
    const keys = Array.isArray(qr.zoneKeys) ? (qr.zoneKeys as string[]) : [];
    if (keys.length && (!zone || !keys.includes(zone.key))) return zone ? `Not allowed in zone ${zone.name}` : "Pass is limited to specific zones";
    if (zone && !inSchedule(zone.schedule, now)) return `Zone ${zone.name} is closed at this time`;
    if (!inSchedule(qr.schedule, now)) return "Outside this pass's access hours";
    return null;
  }

  async policy(ctx: AccessContext): Promise<Policy> {
    const row = await this.prisma.accessPolicy.findUnique({ where: { tenantId_isTest: { tenantId: ctx.tenantId, isTest: ctx.isTest } } });
    if (!row) return DEFAULT_POLICY;
    const alerts = row.alerts && typeof row.alerts === "object" && !Array.isArray(row.alerts) ? row.alerts as Record<string, unknown> : {};
    return { riskBlockAt: row.riskBlockAt, riskWarnAt: row.riskWarnAt, normalHours: row.normalHours, maxTravelSpeed: row.maxTravelSpeed, alerts };
  }

  /** Fraud shield: scores this entry attempt from the code's and the gate's recent history. */
  async risk(qrId: string, ctx: AccessContext, gate: Gate | null, policy: Policy): Promise<Risk> {
    const flags: RiskFlag[] = [];
    const now = ctx.now.getTime();
    const recent = await this.prisma.accessEvent.findMany({
      // id breaks ties between scans recorded in the same millisecond (cuid ids grow over time).
      where: { qrId, createdAt: { gte: new Date(now - 10 * 60_000) } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 30
    });
    const lastIn = recent.find((e) => e.decision === "allow" && e.direction === "in");
    if (lastIn) {
      const seconds = Math.max(1, (now - lastIn.createdAt.getTime()) / 1000);
      if (lastIn.gateId !== ctx.gateId) {
        const prev = await this.prisma.accessGate.findUnique({ where: { tenantId_isTest_gateId: { tenantId: ctx.tenantId, isTest: ctx.isTest, gateId: lastIn.gateId } } });
        if (gate?.lat != null && gate.lng != null && prev?.lat != null && prev.lng != null) {
          const meters = distanceMeters({ lat: prev.lat, lng: prev.lng }, { lat: gate.lat, lng: gate.lng });
          if (meters / seconds > policy.maxTravelSpeed) flags.push({ code: "impossible_travel", points: 60, detail: `${Math.round(meters)} m from ${lastIn.gateId} in ${Math.round(seconds)} s` });
        } else if (seconds < 60 && (prev?.zoneId ?? null) === (gate?.zoneId ?? null)) {
          flags.push({ code: "rapid_multi_gate", points: 35, detail: `entered at ${lastIn.gateId} ${Math.round(seconds)} s ago` });
        }
      } else if (seconds < 15) {
        flags.push({ code: "rapid_rescan", points: 15, detail: `entered here ${Math.round(seconds)} s ago` });
      }
    }
    const denied = recent.filter((e) => e.decision === "deny" && now - e.createdAt.getTime() < 5 * 60_000).length;
    if (denied >= 3) flags.push({ code: "repeated_attempts", points: 25, detail: `${denied} rejected scans in 5 min` });
    const gateDenied = await this.prisma.accessEvent.count({
      where: { tenantId: ctx.tenantId, isTest: ctx.isTest, gateId: ctx.gateId, decision: "deny", createdAt: { gte: new Date(now - 2 * 60_000) } }
    });
    if (gateDenied >= 5) flags.push({ code: "gate_reject_burst", points: 15, detail: `${gateDenied} rejects at this gate in 2 min` });
    if (policy.normalHours && !inSchedule(policy.normalHours, ctx.now)) flags.push({ code: "off_hours", points: 20 });
    return { score: Math.min(100, flags.reduce((sum, f) => sum + f.points, 0)), flags };
  }

  /** Reserves the presence (anti-passback) and a capacity slot. */
  async enter(qrId: string, zone: Zone | null, gateId: string): Promise<{ ok: true; created: boolean } | { ok: false; reason: string }> {
    if (!zone) return { ok: true, created: false };
    try {
      await this.prisma.accessPresence.create({ data: { qrId, zoneId: zone.id, gateId } });
    } catch (error) {
      if ((error as { code?: string }).code !== "P2002") throw error;
      // Already inside: anti-passback zones refuse, others let them through without counting twice.
      return zone.antiPassback ? { ok: false, reason: "Already inside - scan out first (anti-passback)" } : { ok: true, created: false };
    }
    const slot = await this.prisma.accessZone.updateMany({
      where: zone.capacity == null ? { id: zone.id } : { id: zone.id, occupancy: { lt: zone.capacity } },
      data: { occupancy: { increment: 1 } }
    });
    if (!slot.count) {
      await this.prisma.accessPresence.deleteMany({ where: { qrId, zoneId: zone.id } });
      return { ok: false, reason: `Zone ${zone.name} is full` };
    }
    return { ok: true, created: true };
  }

  async undoEnter(qrId: string, zone: Zone | null) {
    if (!zone) return;
    const removed = await this.prisma.accessPresence.deleteMany({ where: { qrId, zoneId: zone.id } });
    if (removed.count) await this.prisma.accessZone.updateMany({ where: { id: zone.id, occupancy: { gt: 0 } }, data: { occupancy: { decrement: 1 } } });
  }

  /** Exits are never blocked by rules (people must be able to leave); they only update presence. */
  async exit(qrId: string, zone: Zone | null) {
    if (!zone) return false;
    const removed = await this.prisma.accessPresence.deleteMany({ where: { qrId, zoneId: zone.id } });
    if (removed.count) await this.prisma.accessZone.updateMany({ where: { id: zone.id, occupancy: { gt: 0 } }, data: { occupancy: { decrement: 1 } } });
    return removed.count > 0;
  }

  async occupancy(zone: Zone | null) {
    if (!zone) return null;
    const row = await this.prisma.accessZone.findUnique({ where: { id: zone.id }, select: { occupancy: true } });
    return row?.occupancy ?? zone.occupancy;
  }

  async record(ctx: AccessContext, qr: QrLike | null, zone: Zone | null, direction: Direction, decision: "allow" | "deny", reason: string | null, risk?: Risk) {
    await this.prisma.accessEvent.create({
      data: {
        tenantId: ctx.tenantId, isTest: ctx.isTest, qrId: qr?.id ?? null, zoneId: zone?.id ?? null, gateId: ctx.gateId,
        direction, decision, reason, riskScore: risk?.score ?? 0, riskFlags: (risk?.flags ?? []) as object[], holder: qr?.holderName ?? null, createdAt: ctx.now
      }
    }).catch((error) => this.logger.warn(`access event not recorded: ${String(error)}`));
  }

  /** Records a denial and raises the alerts it may trigger. */
  async denied(ctx: AccessContext, qr: QrLike, zone: Zone | null, direction: Direction, reason: string, risk?: Risk) {
    await this.record(ctx, qr, zone, direction, "deny", reason, risk);
    const policy = await this.policy(ctx).catch(() => DEFAULT_POLICY);
    if (DUPLICATE_REASONS.some((re) => re.test(reason))) {
      await this.alert(ctx, policy, "access.duplicate_scan", { qr_id: qr.id, holder: qr.holderName ?? null, gate_id: ctx.gateId, reason });
    }
    if (risk && risk.score >= policy.riskBlockAt) {
      await this.alert(ctx, policy, "access.risk_blocked", { qr_id: qr.id, holder: qr.holderName ?? null, gate_id: ctx.gateId, risk });
    }
    const burst = await this.prisma.accessEvent.count({
      where: { tenantId: ctx.tenantId, isTest: ctx.isTest, gateId: ctx.gateId, decision: "deny", createdAt: { gte: new Date(ctx.now.getTime() - 2 * 60_000) } }
    }).catch(() => 0);
    if (burst >= 5) {
      await this.alert(ctx, policy, "gate.repeated_rejects", { gate_id: ctx.gateId, rejects_last_2_min: burst }, `${ctx.gateId}:${Math.floor(ctx.now.getTime() / 120_000)}`);
    }
  }

  async allowed(ctx: AccessContext, qr: QrLike, zone: Zone | null, direction: Direction, risk: Risk, policy: Policy) {
    await this.record(ctx, qr, zone, direction, "allow", risk.score >= policy.riskWarnAt ? "risk_warning" : null, risk);
    if (risk.score >= policy.riskWarnAt) {
      await this.alert(ctx, policy, "access.risk_warning", { qr_id: qr.id, holder: qr.holderName ?? null, gate_id: ctx.gateId, risk });
    }
    if (zone?.capacity && direction === "in") {
      const occupancy = (await this.occupancy(zone)) ?? 0;
      const bucket = Math.floor(ctx.now.getTime() / 600_000);
      const data = { zone: zone.key, name: zone.name, occupancy, capacity: zone.capacity };
      if (occupancy >= zone.capacity) await this.alert(ctx, policy, "zone.full", data, `${zone.id}:${bucket}`);
      else if (occupancy >= Math.ceil((zone.capacity * zone.nearFullPercent) / 100)) await this.alert(ctx, policy, "zone.near_full", data, `${zone.id}:${bucket}`);
    }
  }

  /** Webhook alert through the rental's outbox (delivered by the QR service worker). Never breaks a scan. */
  private async alert(ctx: AccessContext, policy: Policy, event: string, data: Record<string, unknown>, dedupe?: string) {
    if (!ctx.rentalId || policy.alerts[event] === false) return;
    try {
      const rental = await this.prisma.apiRentalOrder.findUnique({ where: { id: ctx.rentalId } });
      if (!rental?.callbackUrl || rental.plan !== "business") return;
      let secret = rental.webhookSecret;
      if (!secret) {
        await this.prisma.apiRentalOrder.updateMany({ where: { id: ctx.rentalId, webhookSecret: null }, data: { webhookSecret: sealSecret(generateSecret("whsec_")) } });
        secret = (await this.prisma.apiRentalOrder.findUniqueOrThrow({ where: { id: ctx.rentalId } })).webhookSecret!;
      }
      const id = `evt_${randomUUID()}`;
      const timestamp = ctx.now.toISOString();
      const body = JSON.stringify({ id, event, data: { ...data, is_test: ctx.isTest, at: timestamp }, timestamp });
      const record = { id, rentalId: ctx.rentalId, event, body, targetUrl: rental.callbackUrl, secret, dedupeKey: dedupe ? `${ctx.rentalId}:${event}:${dedupe}` : undefined };
      if (record.dedupeKey) await this.prisma.webhookEvent.upsert({ where: { dedupeKey: record.dedupeKey }, update: {}, create: record });
      else await this.prisma.webhookEvent.create({ data: record });
    } catch (error) {
      this.logger.warn(`alert ${event} not queued: ${String(error)}`);
    }
  }
}
