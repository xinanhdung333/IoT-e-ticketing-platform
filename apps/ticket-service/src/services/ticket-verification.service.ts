import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { ApiVerifyQrDto } from "../dto";
import { PrismaService } from "./prisma.service";
import { AccessContext, AccessControlService, Risk } from "./access-control.service";
import { currentPassStep, peekTokenType, verifyDynamicPassSignature, verifyExternalQrSignature } from "./external-qr-signature";

type ExternalRow = {
  id: string; userId: string; isTest: boolean; isDynamic?: boolean; holderName?: string | null; holderPhotoUrl?: string | null; zoneKeys?: unknown; schedule?: unknown;
  validForSeconds?: number | null; firstUsedAt?: Date | null;
  qrJwt: string; resourceType: string; resourceId: string; customerRef: string | null; payload: unknown;
  revokedAt: Date | null; expiresAt: Date; notBefore: Date | null; allowedGateIds: unknown; useCount: number; maxUses: number;
  apiKey: { rentalId: string | null };
};
type ApiKeyRecord = { rentalExpired?: boolean; id: string; userId: string; showId?: string | null; rentalId?: string | null; scopes: unknown; status?: string; isTest?: boolean };

@Injectable()
export class TicketVerificationService {
  private readonly access: AccessControlService;
  constructor(private readonly prisma: PrismaService, access?: AccessControlService) {
    this.access = access ?? new AccessControlService(prisma);
  }

  async verify(dto: ApiVerifyQrDto, apiKey?: string) {
    if (!apiKey) {
      throw new UnauthorizedException({ error: "unauthorized", message: "Missing API key" });
    }
    // Exit scans keep working after the plan lapses (nobody is locked inside); entries are refused.
    const key = await this.assertApiKey(apiKey, dto.direction === "out");
    if (!dto.qr_jwt && !dto.ticket_code) {
      throw new BadRequestException({ error: "missing_qr", message: "qr_jwt or ticket_code is required" });
    }
    if (!dto.gate_id?.trim()) {
      throw new BadRequestException({ error: "missing_gate", message: "gate_id is required" });
    }

    const token = dto.qr_jwt ?? dto.ticket_code!;

    if (dto.ticket_code && !dto.ticket_code.includes(".")) {
      const external = await this.prisma.externalQrCode.findUnique({ where: { code: dto.ticket_code }, include: { apiKey: true } });
      if (!external) {
        throw new UnauthorizedException({ error: "code_not_found", message: "Code not found" });
      }
      if (key && external.userId !== key.userId) {
        throw new UnauthorizedException({ error: "forbidden", message: "API key cannot verify this QR code" });
      }
      if (external.revokedAt || external.expiresAt.getTime() < Date.now()) {
        return { valid: false, reason: external.revokedAt ? "QR code revoked" : "QR code expired" };
      }
      if (external.isUsed) {
        return { valid: false, reason: "QR code already used" };
      }
      if (dto.mode === "check") return { valid: true, mode: "check", type: "external_qr", qr_id: external.id, gate_id: dto.gate_id };
      return this.verifyToken(external.qrJwt, dto.gate_id, key, dto.direction);
    }

    return this.verifyToken(token, dto.gate_id, key, dto.direction, dto.mode === "check");
  }

  async verifyInternalShowTicket(dto: ApiVerifyQrDto) {
    const token = dto.qr_jwt ?? dto.ticket_code ?? "";
    if (!token || token.length > 8192) throw new BadRequestException({ error: "missing_qr", message: "Ticket QR is required" });
    if (token.length <= 512 && token.split(".").length === 2) {
      const type = peekTokenType(token);
      if (type === "xqr" || type === "xqd") throw new ForbiddenException({ error: "wrong_ticket_type", message: "This scanner only accepts show tickets" });
      return this.verifyEd25519Ticket(token, dto.gate_id, null, dto.mode === "check");
    }
    return this.verifyInternalLegacyTicket(token, dto.gate_id, dto.mode === "check");
  }

  private async verifyInternalLegacyTicket(token: string, gateId: string, checkOnly: boolean) {
    let tid = "unknown";
    let showId: string | null = null;
    let result = "rejected";
    let reason = "Invalid QR signature";
    try {
      const claims = this.verifyQrJwt<{ jti: string; type?: string; show_id?: string }>(token);
      tid = claims.jti;
      showId = claims.show_id ?? null;
      if (!showId || claims.type !== "ticket") throw new Error("not show ticket");
      const ticket = await this.prisma.ticket.findFirst({ where: { jti: tid, showId }, include: { show: { select: { id: true, status: true, endAt: true } } } });
      if (!ticket || ticket.qrJwt !== token) { reason = "Ticket not found"; throw new Error("missing"); }
      const now = new Date();
      if (ticket.isUsed || ticket.status !== "issued") { reason = "Ticket already used"; throw new Error("used"); }
      if (ticket.show.status !== "ACTIVE" || ticket.show.endAt <= now) { reason = "Event ended"; throw new Error("event ended"); }
      if (ticket.expiresAt && ticket.expiresAt <= now) { reason = "Ticket expired"; throw new Error("expired"); }
      if (await this.prisma.revokedResource.findUnique({ where: { resourceType_jti: { resourceType: "ticket", jti: tid } } })) { reason = "Ticket revoked"; throw new Error("revoked"); }
      if (checkOnly) { result = "checked"; reason = "check_only"; return { valid: true, mode: "check", ticket_id: ticket.id, show_id: showId, gate_id: gateId, format: "legacy" }; }
      const claimed = await this.prisma.ticket.updateMany({ where: { id: ticket.id, status: "issued", isUsed: false, expiresAt: { gt: now } }, data: { status: "used", isUsed: true, usedAt: now, useCount: { increment: 1 } } });
      if (!claimed.count) { reason = "Ticket already used"; throw new Error("used"); }
      result = "accepted"; reason = "accepted";
      return { valid: true, ticket_id: ticket.id, show_id: showId, gate_id: gateId, format: "legacy" };
    } catch {
      const code = reason === "Wrong event" ? "WRONG_EVENT" : reason === "Event ended" ? "EVENT_ENDED" : reason === "Ticket expired" ? "EXPIRED" : reason === "Ticket revoked" ? "REVOKED" : reason === "Ticket already used" ? "ALREADY_USED" : "INVALID_SIGNATURE";
      return { valid: false, code, reason };
    } finally {
      await this.prisma.ticketScanLog.create({ data: { tid, showId, gateId, channel: "online_page", scannedAt: new Date(), result, reason } }).catch(() => undefined);
    }
  }

  async verifyDevice(dto: ApiVerifyQrDto, deviceToken?: string) {
    if (!deviceToken) throw new UnauthorizedException({ error: "unauthorized", message: "Missing gate device token" });
    if (!dto.gate_id?.trim()) throw new BadRequestException({ error: "missing_gate", message: "gate_id is required" });
    const token = dto.qr_jwt ?? dto.ticket_code;
    if (!token) throw new BadRequestException({ error: "missing_qr", message: "qr_jwt or ticket_code is required" });
    // Voucher QR tokens are Ed25519-signed but belong to the online cashier flow, never gate-device ticket sync.
    if (token.length <= 2048 && token.split(".").length === 2 && peekTokenType(token) === "voucher") throw new ForbiddenException({ error: "wrong_ticket_type", message: "Voucher QR codes cannot be used at gate devices" });
    const tokenHash = crypto.createHash("sha256").update(deviceToken).digest("hex");
    const device = await this.prisma.gateDevice.findUnique({ where: { tokenHash } });
    if (!device || device.status !== "ACTIVE" || device.gateId !== dto.gate_id) {
      throw new UnauthorizedException({ error: "gate_device_invalid", message: "Gate device is revoked or not assigned to this gate" });
    }
    return this.verifyToken(token, dto.gate_id, { id: device.id, userId: "", showId: device.showId, scopes: ["ticket:verify"], status: "active" }, undefined, dto.mode === "check");
  }

  private async verifyToken(token: string, gateId: string, key: ApiKeyRecord | null, direction?: string, checkOnly = false) {
    if (token.length <= 512 && token.split(".").length === 2) {
      // Two-part tokens are Ed25519: API-rental QR codes carry typ "xqr", everything else is a show ticket.
      const typ = peekTokenType(token);
      if (typ === "xqd") return this.verifyDynamicPass(token, gateId, key, direction);
      return typ === "xqr" ? this.verifyEd25519External(token, gateId, key, direction) : this.verifyEd25519Ticket(token, gateId, key, checkOnly);
    }
    const decoded = this.verifyQrJwt<{ jti: string; type?: string; buyer?: string; show_id?: string; resource_type?: string; resource_id?: string; customer_ref?: string }>(token);

    if (decoded.type === "external_qr") {
      const external = await this.prisma.externalQrCode.findFirst({ where: { qrJwt: token }, include: { apiKey: true } });
      if (!external || external.jti !== decoded.jti) {
        throw new UnauthorizedException({ error: "qr_not_found", message: "QR code not found" });
      }
      if (key && external.userId !== key.userId) {
        throw new UnauthorizedException({ error: "forbidden", message: "API key cannot verify this QR code" });
      }
      if (external.revokedAt) return { valid: false, reason: "QR code revoked" };
      if (external.expiresAt.getTime() < Date.now()) return { valid: false, reason: "QR code expired" };
      if (external.isUsed) return { valid: false, reason: "QR code already used" };
      const now = new Date();
      const marked = await this.prisma.externalQrCode.updateMany({
        where: { id: external.id, isUsed: false },
        data: { isUsed: true, usedAt: now, useCount: { increment: 1 } }
      });
      if (!marked.count) return { valid: false, reason: "QR code already used" };
      return {
        valid: true,
        type: "external_qr",
        qr_id: external.id,
        gate_id: gateId,
        resource_type: external.resourceType,
        resource_id: external.resourceId,
        customer_ref: external.customerRef,
        payload: external.payload
      };
    }

    const ticket = await this.prisma.ticket.findFirst({ where: { qrJwt: token }, include: { show: true } });
    if (!ticket || ticket.jti !== decoded.jti) {
      throw new UnauthorizedException({ error: "ticket_not_found", message: "Ticket not found" });
    }
    if (!this.keyCanVerifyShow(key, ticket.showId, ticket.show.ownerId)) {
      throw new ForbiddenException({ error: "show_key_mismatch", message: "This scanner key is not authorized for this show" });
    }
    if (ticket.isUsed || ticket.status !== "issued") return { valid: false, code: "ALREADY_USED", reason: "Ticket already used" };
    const now = new Date();
    if (ticket.status !== "issued" || ticket.show.status !== "ACTIVE" || ticket.show.endAt <= now || (ticket.expiresAt && ticket.expiresAt <= now)) {
      return { valid: false, code: ticket.show.status !== "ACTIVE" || ticket.show.endAt <= now ? "EVENT_ENDED" : "EXPIRED", reason: "Ticket is expired or event has ended" };
    }
    if (await this.prisma.revokedResource.findUnique({ where: { resourceType_jti: { resourceType: "ticket", jti: ticket.jti } } })) return { valid: false, code: "REVOKED", reason: "Ticket revoked" };
    if (checkOnly) return { valid: true, mode: "check", ticket_id: ticket.id, show_id: ticket.showId, gate_id: gateId };
    const marked = await this.prisma.ticket.updateMany({ where: { id: ticket.id, status: "issued", isUsed: false }, data: { status: "used", isUsed: true, usedAt: new Date(), useCount: { increment: 1 } } });
    if (!marked.count) return { valid: false, code: "ALREADY_USED", reason: "Ticket already used" };
    return { valid: true, ticket_id: ticket.id, show_id: ticket.showId, gate_id: gateId };
  }

  private async verifyEd25519Ticket(token: string, gateId: string, key: ApiKeyRecord | null, checkOnly = false) {
    const pieces = token.split(".");
    let tid = "unknown";
    let eid: string | null = null;
    let result = "rejected";
    let reason = "Invalid signed ticket";
    try {
      if (pieces.length !== 2 || pieces.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) throw new Error("format");
      const bytes = Buffer.from(pieces[0], "base64url");
      const signature = Buffer.from(pieces[1], "base64url");
      if (!bytes.length || signature.length !== 64) throw new Error("format");
      const untrusted = JSON.parse(bytes.toString("utf8")) as { kid?: string };
      if (!untrusted.kid || !/^evt-[A-Za-z0-9_-]+-[1-9][0-9]*$/.test(untrusted.kid)) throw new Error("kid");
      const signingKey = await this.prisma.showSigningKey.findUnique({ where: { kid: untrusted.kid } });
      if (!signingKey || signingKey.status === "REVOKED") throw new Error("unknown key");
      if (!crypto.verify(null, Buffer.concat([Buffer.from("TICKET-v1|"), bytes]), signingKey.publicKey, signature)) throw new Error("signature");
      const payload = JSON.parse(bytes.toString("utf8")) as { v: number; kid: string; tid: string; eid: string; tier: string; nbf: number; exp: number };
      tid = payload.tid;
      eid = payload.eid;
      if (payload.v !== 1 || payload.kid !== signingKey.kid || signingKey.showId !== payload.eid) { reason = "Wrong event"; throw new Error("event"); }
      if (key?.showId && key.showId !== payload.eid) { reason = "Wrong event"; throw new Error("event"); }
      if (payload.nbf > Date.now() / 1000) { reason = "Ticket not yet valid"; throw new Error("not yet valid"); }
      if (payload.exp <= Date.now() / 1000) { reason = "Ticket expired"; throw new Error("expired"); }
      if (await this.prisma.revokedResource.findUnique({ where: { resourceType_jti: { resourceType: "ticket", jti: payload.tid } } })) { reason = "Ticket revoked"; throw new Error("revoked"); }
      const ticket = await this.prisma.ticket.findFirst({ where: { jti: payload.tid, showId: payload.eid }, include: { show: { select: { ownerId: true, status: true, endAt: true } } } });
      if (!ticket) { reason = "Ticket not found"; throw new Error("missing ticket"); }
      if (!this.keyCanVerifyShow(key, ticket.showId, ticket.show.ownerId)) { reason = "Wrong event"; throw new Error("owner"); }
      if (ticket.status !== "issued" || ticket.isUsed) { reason = "Ticket already used"; throw new Error("used"); }
      const now = new Date();
      if (ticket.show.status !== "ACTIVE" || ticket.show.endAt <= now) { reason = "Event ended"; throw new Error("event ended"); }
      if (checkOnly) {
        result = "checked";
        reason = "check_only";
        return { valid: true, mode: "check", ticket_id: ticket.id, show_id: payload.eid, gate_id: gateId, tier: payload.tier };
      }
      const updated = await this.prisma.ticket.updateMany({ where: { id: ticket.id, status: "issued", isUsed: false, expiresAt: { gt: now } }, data: { status: "used", isUsed: true, usedAt: now, useCount: { increment: 1 } } });
      if (!updated.count) { reason = "Ticket already used"; throw new Error("used"); }
      result = "accepted";
      reason = "accepted";
      return { valid: true, ticket_id: ticket.id, show_id: payload.eid, gate_id: gateId, tier: payload.tier };
    } catch {
      if (reason === "Invalid signed ticket" || reason === "Ticket expired or not yet valid" || reason === "Wrong event") return { valid: false, reason };
      const code = reason === "Ticket expired" ? "EXPIRED" : reason === "Ticket not yet valid" ? "NOT_YET_VALID" : reason === "Ticket revoked" ? "REVOKED" : reason === "Event ended" ? "EVENT_ENDED" : reason === "Ticket already used" ? "ALREADY_USED" : "INVALID_SIGNATURE";
      return { valid: false, code, reason };
    } finally {
      await this.prisma.ticketScanLog.create({ data: { tid, showId: eid, gateId, channel: "online_page", scannedAt: new Date(), result, reason } }).catch(() => undefined);
    }
  }

  private async verifyEd25519External(token: string, gateId: string, key: ApiKeyRecord | null, direction?: string) {
    const claims = await verifyExternalQrSignature(this.prisma, token);
    if (!claims) return { valid: false, reason: "Invalid QR signature" };
    const external = await this.prisma.externalQrCode.findUnique({ where: { jti: claims.tid }, include: { apiKey: true } });
    if (!external || external.qrJwt !== token) return { valid: false, reason: "QR code not found" };
    return this.claimExternal(external, claims.ten, gateId, key, null, direction);
  }

  /** Smart Pass rotating code: valid for its 30-second step (plus one step either side for clock drift), and only once. */
  private async verifyDynamicPass(token: string, gateId: string, key: ApiKeyRecord | null, direction?: string) {
    const claims = await verifyDynamicPassSignature(this.prisma, token);
    if (!claims) return { valid: false, reason: "Invalid QR signature" };
    const external = await this.prisma.externalQrCode.findUnique({ where: { jti: claims.tid }, include: { apiKey: true } });
    if (!external || !external.isDynamic) return { valid: false, reason: "QR code not found" };
    const step = currentPassStep();
    const current = claims.st >= step - 1 && claims.st <= step + 1;
    return this.claimExternal(external, claims.ten, gateId, key, current ? claims.st : "stale", direction);
  }

  private async claimExternal(external: ExternalRow, tenant: string, gateId: string, key: ApiKeyRecord | null, step: number | "stale" | null, requested?: string) {
    if (!key || !this.keyOwnsExternal(key, external)) {
      throw new UnauthorizedException({ error: "forbidden", message: "API key cannot verify this QR code" });
    }
    if ((external.apiKey.rentalId ?? external.userId) !== tenant) return { valid: false, reason: "Invalid QR signature" };
    const ctx: AccessContext = { tenantId: tenant, rentalId: external.apiKey.rentalId, isTest: external.isTest, gateId, now: new Date() };
    const gate = await this.access.gate(ctx);
    const zone = gate?.zone ?? null;
    const direction = this.access.direction(gate, requested);
    const deny = async (reason: string, risk?: Risk) => {
      await this.access.denied(ctx, external, zone, direction, reason, risk);
      return risk?.score ? { valid: false, reason, risk } : { valid: false, reason };
    };
    // Plan lapsed: only exits are let through (the key check allowed this request because it claimed "out").
    if (key.rentalExpired && direction !== "out") return deny("API rental has expired - entry refused (exit still allowed)");
    if (step === "stale") return deny("Pass code expired (screenshot?) - show the live pass");
    // A dynamic pass ignores its static code, so a printed or screenshotted copy cannot open the gate.
    if (step === null && external.isDynamic) return deny("Dynamic pass: scan the live code on the pass page");
    const allowedGates = Array.isArray(external.allowedGateIds) ? external.allowedGateIds as string[] : [];
    if (allowedGates.length && !allowedGates.includes(gateId)) return deny("QR code is not allowed at this gate");
    const holder = { name: external.holderName ?? null, photo_url: external.holderPhotoUrl ?? null };
    const zoneView = async () => zone && { key: zone.key, name: zone.name, occupancy: await this.access.occupancy(zone), capacity: zone.capacity };

    if (direction === "out") {
      // Exits never consume a use and ignore expiry and time windows: people must always be able to leave.
      if (typeof step === "number") {
        const fresh = await this.prisma.externalQrCode.updateMany({ where: { id: external.id, OR: [{ dynamicLastStep: null }, { dynamicLastStep: { lt: step } }] }, data: { dynamicLastStep: step } });
        if (!fresh.count) return deny("Pass code already scanned - wait for the next code");
      }
      await this.access.exit(external.id, zone);
      await this.access.allowed(ctx, external, zone, "out", { score: 0, flags: [] }, await this.access.policy(ctx));
      return { valid: true, type: "external_qr", direction: "out", qr_id: external.id, gate_id: gateId, resource_type: external.resourceType, resource_id: external.resourceId, holder, zone: await zoneView() };
    }

    if (external.revokedAt) return deny("QR code revoked");
    if (external.expiresAt.getTime() <= ctx.now.getTime()) return deny("QR code expired");
    if (external.notBefore && external.notBefore.getTime() > ctx.now.getTime()) return deny("QR code is not active yet");
    const ruleBreak = this.access.rules(external, zone, ctx.now);
    if (ruleBreak) return deny(ruleBreak);
    const policy = await this.access.policy(ctx);
    const risk = await this.access.risk(external.id, ctx, gate, policy);
    if (risk.score >= policy.riskBlockAt) return deny(`Blocked by fraud shield (risk ${risk.score})`, risk);
    const entered = await this.access.enter(external.id, zone, gateId);
    if (!entered.ok) return deny(entered.reason, risk);

    // One statement claims a use: two gates scanning the same last use (or the same dynamic step) cannot both succeed.
    const now = ctx.now;
    const claimed = step === null
      ? await this.prisma.$executeRaw`UPDATE external_qr_codes SET use_count = use_count + 1, is_used = (use_count + 1 >= max_uses), used_at = ${now}, updated_at = ${now} WHERE id = ${external.id} AND use_count < max_uses AND revoked_at IS NULL`
      : await this.prisma.$executeRaw`UPDATE external_qr_codes SET use_count = use_count + 1, is_used = (use_count + 1 >= max_uses), used_at = ${now}, updated_at = ${now}, dynamic_last_step = ${step} WHERE id = ${external.id} AND use_count < max_uses AND revoked_at IS NULL AND (dynamic_last_step IS NULL OR dynamic_last_step < ${step})`;
    const fresh = await this.prisma.externalQrCode.findUnique({ where: { id: external.id }, select: { useCount: true, maxUses: true, dynamicLastStep: true } });
    if (!claimed) {
      if (entered.created) await this.access.undoEnter(external.id, zone);
      if (step !== null && fresh && fresh.useCount < fresh.maxUses) return deny("Pass code already scanned - wait for the next code");
      return deny("QR code already used");
    }
    // "Valid for N seconds from arrival": the first accepted entry starts the clock (never beyond the outer expiry).
    let expiresAt = external.expiresAt;
    if (external.validForSeconds && !external.firstUsedAt) {
      const windowEnd = new Date(now.getTime() + external.validForSeconds * 1000);
      if (windowEnd < expiresAt) expiresAt = windowEnd;
      const started = await this.prisma.externalQrCode.updateMany({ where: { id: external.id, firstUsedAt: null }, data: { firstUsedAt: now, expiresAt } });
      if (!started.count) expiresAt = (await this.prisma.externalQrCode.findUnique({ where: { id: external.id }, select: { expiresAt: true } }))?.expiresAt ?? expiresAt;
    }
    await this.access.allowed(ctx, external, zone, "in", risk, policy);
    const useCount = fresh?.useCount ?? external.useCount + 1;
    const maxUses = fresh?.maxUses ?? external.maxUses;
    return {
      valid: true, type: "external_qr", signature: "ed25519", direction: "in", qr_id: external.id, gate_id: gateId,
      resource_type: external.resourceType, resource_id: external.resourceId, customer_ref: external.customerRef,
      payload: external.payload, use_count: useCount, max_uses: maxUses, remaining_uses: Math.max(0, maxUses - useCount),
      // Smart Pass: the guard screen compares this face with the person at the gate.
      holder, dynamic: Boolean(external.isDynamic), zone: await zoneView(), expires_at: expiresAt.toISOString(),
      // Fraud shield: allowed, but the guard (and the webhook) are told when the score passes the warning threshold.
      risk: { score: risk.score, level: risk.score >= policy.riskWarnAt ? "warn" : "ok", flags: risk.flags }
    };
  }

  // Same ownership rule as the QR service: the key's user (and rental, when either side has one) and live/test mode must match.
  private keyOwnsExternal(key: ApiKeyRecord, external: { userId: string; isTest: boolean; apiKey: { rentalId: string | null } }) {
    if (!key.userId || key.userId !== external.userId || Boolean(key.isTest) !== external.isTest) return false;
    if (key.rentalId || external.apiKey.rentalId) return Boolean(key.rentalId && key.rentalId === external.apiKey.rentalId);
    return true;
  }

  // A scanner key bound to a show may only verify that show; an unbound key may only verify shows owned by the key's user.
  private keyCanVerifyShow(key: ApiKeyRecord | null, showId: string, showOwnerId: string) {
    if (!key) return false;
    if (key.showId) return key.showId === showId;
    return Boolean(key.userId) && key.userId === showOwnerId;
  }

  private verifyQrJwt<T extends { jti: string }>(token: string): T {
    for (const secret of this.qrSecrets()) {
      try {
        return jwt.verify(token, secret) as T;
      } catch {
        // Try the next configured legacy secret before rejecting the QR.
      }
    }
    throw new UnauthorizedException({ error: "invalid_qr", message: "Invalid QR signature" });
  }

  private qrSecrets() {
    return Array.from(new Set([
      process.env.QR_JWT_SECRET,
      process.env.JWT_SECRET,
      "smartqr-local-dev-secret-change-in-production",
      "dev-secret"
    ].filter(Boolean) as string[]));
  }

  private async assertApiKey(raw: string, allowExpiredRental = false) {
    const pepper = process.env.API_KEY_PEPPER ?? "local-development-api-key-pepper";
    const keyHash = crypto.createHmac("sha256", pepper).update(raw).digest("hex");
    const key = await this.prisma.apiKey.findUnique({ where: { keyHash }, include: { rental: true } });
    if (!key) {
      throw new UnauthorizedException({ error: "unauthorized", message: "Invalid API key" });
    }
    if (key.status !== "active") {
      throw new ForbiddenException({ error: "forbidden", message: "API key is not active" });
    }
    const rental = (key as { rental?: { status: string; activeUntil?: Date | null } | null }).rental;
    if (rental && rental.status !== "ACTIVE") {
      throw new ForbiddenException({ error: "rental_inactive", message: "API rental is not active" });
    }
    const rentalExpired = Boolean(rental?.activeUntil && rental.activeUntil.getTime() <= Date.now());
    if (!allowExpiredRental && rentalExpired) {
      throw new ForbiddenException({ error: "rental_expired", message: "API rental has expired; renew it in Đơn thuê API" });
    }
    const scopes = Array.isArray(key.scopes) ? key.scopes : [];
    if (!scopes.includes("ticket:verify")) {
      throw new ForbiddenException({ error: "forbidden_scope", message: "API key does not have 'ticket:verify' permission" });
    }
    return { ...(key as ApiKeyRecord), rentalExpired };
  }
}
