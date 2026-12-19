import { ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { PrismaService } from "./prisma.service";

type Device = { id: string; showId: string; gateId: string; status: string; tokenHash: string; maxOfflineMinutes: number; lastSyncAt: Date | null };

@Injectable()
export class GateDeviceService {
  constructor(private readonly prisma: PrismaService) {}

  async issuePairingCode(ownerId: string, showId: string, gateId: string, ttlMinutes = 5) {
    if (!/^[a-zA-Z0-9_-]{2,64}$/.test(gateId)) throw new ForbiddenException("gate_id must be 2-64 safe characters");
    if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > 15) throw new ForbiddenException("Pairing code lifetime must be 1-15 minutes");
    const show = await this.prisma.show.findUnique({ where: { id: showId }, select: { ownerId: true, status: true } });
    if (!show) throw new NotFoundException("Show not found");
    if (show.ownerId !== ownerId) throw new ForbiddenException("Only the show owner can pair a scanner");
    if (show.status !== "ACTIVE") throw new ForbiddenException("Show must be active before pairing a scanner");
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
    await this.prisma.gatePairingCode.create({ data: { showId, gateId, codeHash: this.hash(code), expiresAt, createdBy: ownerId } });
    return { show_id: showId, gate_id: gateId, pairing_code: code, expires_at: expiresAt.toISOString() };
  }

  async pair(code: string, publicKeyPem: string, firmwareVersion?: string) {
    if (!/^\d{6}$/.test(code) || typeof publicKeyPem !== "string" || publicKeyPem.length > 4096) throw new ForbiddenException("Invalid pairing request");
    let publicKey: crypto.KeyObject;
    try { publicKey = crypto.createPublicKey(publicKeyPem); } catch { throw new ForbiddenException("Invalid device public key"); }
    if (publicKey.asymmetricKeyType !== "ed25519") throw new ForbiddenException("Device key must be Ed25519");
    const pairing = await this.prisma.gatePairingCode.findUnique({ where: { codeHash: this.hash(code) }, include: { show: { select: { status: true } } } });
    if (!pairing || pairing.consumedAt || pairing.expiresAt <= new Date() || pairing.show.status !== "ACTIVE") throw new UnauthorizedException("Pairing code is invalid, expired, or already used");
    const consumed = await this.prisma.gatePairingCode.updateMany({ where: { id: pairing.id, consumedAt: null, expiresAt: { gt: new Date() } }, data: { consumedAt: new Date() } });
    if (!consumed.count) throw new UnauthorizedException("Pairing code was already used");
    const existing = await this.prisma.gateDevice.findUnique({ where: { showId_gateId: { showId: pairing.showId, gateId: pairing.gateId } } });
    const deviceToken = crypto.randomBytes(32).toString("base64url");
    const nonce = crypto.randomBytes(24).toString("base64url");
    const data = { tokenHash: this.hash(deviceToken), publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(), pairedAt: new Date(), pairingExpiresAt: new Date(Date.now() + 365 * 24 * 60 * 60_000), lastCounter: 0n, challengeNonce: nonce, challengeExpiresAt: new Date(Date.now() + 48 * 60 * 60_000), firmwareVersion: firmwareVersion?.slice(0, 80) ?? null, status: "ACTIVE", revokedAt: null };
    const device = existing
      ? await this.prisma.gateDevice.update({ where: { id: existing.id }, data })
      : await this.prisma.gateDevice.create({ data: { showId: pairing.showId, gateId: pairing.gateId, ...data } });
    const keyring = await this.prisma.showSigningKey.findMany({ where: { showId: pairing.showId, status: { not: "REVOKED" } }, select: { kid: true, publicKey: true, status: true }, orderBy: { version: "desc" } });
    return { device_id: device.id, show_id: pairing.showId, gate_id: pairing.gateId, device_token: deviceToken, device_nonce: nonce, server_time: new Date().toISOString(), keyring };
  }

  async verifyDeviceRequest(input: { rawToken?: string; gateId: string; method: string; path: string; body: unknown; signature?: string; counter?: string; nonce?: string }) {
    const device = await this.findDevice(input.rawToken, input.gateId);
    if (!device.publicKey) return device; // One-release compatibility for already provisioned legacy gates.
    if (!input.signature || input.signature.length > 128 || !/^[A-Za-z0-9_-]+$/.test(input.signature) || !input.counter || input.counter.length > 20 || !/^\d+$/.test(input.counter) || !input.nonce || input.nonce.length > 128) throw new UnauthorizedException("Device signature is required");
    const counter = BigInt(input.counter);
    if (counter < 1n) throw new UnauthorizedException("Device counter must be positive");
    const now = new Date();
    const isHeartbeat = input.method.toUpperCase() === "POST" && input.path.endsWith("/heartbeat");
    if (!device.challengeNonce || input.nonce !== device.challengeNonce || !device.challengeExpiresAt || (!isHeartbeat && device.challengeExpiresAt <= now)) throw new UnauthorizedException("Device nonce expired; send a heartbeat to refresh it");
    const bodyHash = crypto.createHash("sha256").update(JSON.stringify(input.body ?? {})).digest("hex");
    const canonical = [input.method.toUpperCase(), input.path, input.counter, input.nonce, bodyHash].join("\n");
    let valid = false;
    try { valid = crypto.verify(null, Buffer.from(canonical), device.publicKey, Buffer.from(input.signature, "base64url")); } catch { valid = false; }
    if (!valid) throw new UnauthorizedException("Invalid device signature");
    const accepted = await this.prisma.gateDevice.updateMany({ where: { id: device.id, status: "ACTIVE", challengeNonce: input.nonce, lastCounter: { lt: counter } }, data: { lastCounter: counter } });
    if (!accepted.count) throw new UnauthorizedException("Device request replayed or counter is stale");
    return device;
  }

  async heartbeat(rawToken: string | undefined, gateId: string, body: { device_time?: string; firmware_version?: string; mode?: string }) {
    const device = await this.findDevice(rawToken, gateId);
    const now = new Date();
    const nonce = device.challengeNonce ?? crypto.randomBytes(24).toString("base64url");
    await this.prisma.gateDevice.update({ where: { id: device.id }, data: {
      lastHeartbeatAt: now, deviceTime: body.device_time && Number.isFinite(Date.parse(body.device_time)) ? new Date(body.device_time) : null,
      firmwareVersion: body.firmware_version?.slice(0, 80), mode: body.mode === "lan_offline" || body.mode === "hybrid" ? body.mode : "online",
      challengeNonce: nonce, challengeExpiresAt: new Date(now.getTime() + 48 * 60 * 60_000)
    } });
    return { ok: true, server_time: now.toISOString(), device_nonce: nonce, clock_skew_ms: body.device_time ? now.getTime() - Date.parse(body.device_time) : null };
  }

  async listForShow(showId: string) {
    return this.prisma.gateDevice.findMany({ where: { showId }, select: { gateId: true, status: true, mode: true, firmwareVersion: true, maxOfflineMinutes: true, lastHeartbeatAt: true, lastSyncAt: true, revokedAt: true, pairedAt: true, createdAt: true }, orderBy: { createdAt: "asc" } });
  }

  private async findDevice(rawToken: string | undefined, gateId: string) {
    if (!rawToken) throw new UnauthorizedException("Missing gate device token");
    const device = await this.prisma.gateDevice.findUnique({ where: { tokenHash: this.hash(rawToken) } });
    if (!device || device.status !== "ACTIVE" || device.gateId !== gateId) throw new UnauthorizedException("Gate device is revoked or invalid");
    if (device.pairingExpiresAt && device.pairingExpiresAt <= new Date()) throw new UnauthorizedException("Gate device pairing has expired");
    return device;
  }

  async assign(showId: string, gateId: string, maxOfflineMinutes = 30) {
    if (!/^[a-zA-Z0-9_-]{2,64}$/.test(gateId)) throw new ForbiddenException("gate_id must be 2-64 safe characters");
    if (!Number.isInteger(maxOfflineMinutes) || maxOfflineMinutes < 1 || maxOfflineMinutes > 1440) throw new ForbiddenException("max_offline_minutes must be 1-1440");
    const show = await this.prisma.show.findUnique({ where: { id: showId }, select: { id: true, status: true } });
    if (!show) throw new NotFoundException("Show not found");
    if (show.status !== "ACTIVE") throw new ForbiddenException("Approve the show before assigning scanner gates");
    const keys = await this.prisma.showSigningKey.findMany({ where: { showId, status: { not: "REVOKED" } }, select: { kid: true, publicKey: true, status: true }, orderBy: { version: "desc" } });
    if (!keys.length) throw new ForbiddenException("Show has no signing key to provision");
    const deviceToken = crypto.randomBytes(32).toString("base64url");
    const created = await this.prisma.gateDevice.create({ data: { showId, gateId, tokenHash: this.hash(deviceToken), maxOfflineMinutes } });
    return { gate_id: created.gateId, show_id: showId, device_token: deviceToken, max_offline_minutes: created.maxOfflineMinutes, keyring: keys };
  }

  async revoke(showId: string, gateId: string) {
    const result = await this.prisma.gateDevice.updateMany({ where: { showId, gateId, status: "ACTIVE" }, data: { status: "REVOKED", revokedAt: new Date() } });
    if (!result.count) throw new NotFoundException("Active gate not found");
    return { revoked: true, show_id: showId, gate_id: gateId };
  }

  async bootstrap(rawToken: string | undefined, gateId: string, since?: string) {
    const device = await this.authenticate(rawToken, gateId);
    const now = new Date();
    const keys = await this.prisma.showSigningKey.findMany({ where: { showId: device.showId, status: { not: "REVOKED" } }, select: { kid: true, publicKey: true, status: true }, orderBy: { version: "desc" } });
    const cursor = since ? new Date(new Date(since).getTime() - 5 * 60_000) : new Date(0);
    if (Number.isNaN(cursor.getTime())) throw new ForbiddenException("since must be a valid timestamp");
    const revoked = await this.prisma.revokedResource.findMany({ where: { showId: device.showId, resourceType: "ticket", revokedAt: { gt: cursor } }, select: { jti: true, revokedAt: true } });
    await this.prisma.gateDevice.update({ where: { id: device.id }, data: { lastSyncAt: now } });
    const show = await this.prisma.show.findUnique({ where: { id: device.showId }, select: { name: true, location: true, bannerUrl: true, startAt: true, endAt: true } });
    return { gate_id: gateId, show_id: device.showId, show: show ? { name: show.name, location: show.location, banner_url: show.bannerUrl, start_at: show.startAt.toISOString(), end_at: show.endAt?.toISOString() ?? null } : null, server_time: now.toISOString(), max_offline_minutes: device.maxOfflineMinutes, keyring: keys, revoked: revoked.map(item => ({ tid: item.jti, revoked_at: item.revokedAt.toISOString() })) };
  }

  // Ticket list for a LAN gateway: delta by updatedAt so the gateway keeps an offline copy of every sold ticket.
  async tickets(rawToken: string | undefined, gateId: string, since?: string) {
    const device = await this.authenticate(rawToken, gateId);
    const cursor = since ? new Date(since) : new Date(0);
    if (Number.isNaN(cursor.getTime())) throw new ForbiddenException("since must be a valid timestamp");
    const take = 2000;
    const rows = await this.prisma.ticket.findMany({
      where: { showId: device.showId, updatedAt: { gt: cursor } },
      select: { jti: true, kid: true, tier: true, status: true, isUsed: true, usedAt: true, expiresAt: true, updatedAt: true, ticketOrder: { select: { id: true, buyerName: true } } },
      orderBy: { updatedAt: "asc" },
      take
    });
    const last = rows[rows.length - 1];
    return {
      show_id: device.showId,
      server_time: new Date().toISOString(),
      next_since: last ? last.updatedAt.toISOString() : cursor.toISOString(),
      has_more: rows.length === take,
      tickets: rows.map(row => ({
        tid: row.jti,
        kid: row.kid,
        format: row.kid ? "ed25519" : "legacy",
        tier: row.tier,
        status: row.status,
        is_used: row.isUsed,
        used_at: row.usedAt?.toISOString() ?? null,
        expires_at: row.expiresAt?.toISOString() ?? null,
        updated_at: row.updatedAt.toISOString(),
        order_id: row.ticketOrder?.id ?? null,
        buyer_name: row.ticketOrder?.buyerName ?? null
      }))
    };
  }

  async sync(rawToken: string | undefined, gateId: string, events: { event_id: string; tid?: string | null; qr_token?: string | null; used_at: string; result: "ACCEPTED" | "REJECTED"; reason?: string | null }[]) {
    const device = await this.authenticate(rawToken, gateId);
    if (!Array.isArray(events) || events.length > 500 || events.some(item => !item || !/^[0-9a-f-]{36}$/i.test(item.event_id) || (item.tid != null && (typeof item.tid !== "string" || item.tid.length > 100)) || !Number.isFinite(Date.parse(item.used_at)) || !["ACCEPTED", "REJECTED"].includes(item.result) || (item.qr_token != null && item.qr_token.length > 512))) {
      throw new ForbiddenException("events must contain 0-500 valid scan records");
    }
    const accepted: string[] = [];
    const conflicts: { tid: string; gates: string[] }[] = [];
    const rejected: { tid: string; reason: string }[] = [];
    const processed_event_ids: string[] = [];
    for (const event of events) {
      if (await this.prisma.gateScanAudit.findUnique({ where: { showId_gateId_eventId: { showId: device.showId, gateId, eventId: event.event_id } } })) {
        processed_event_ids.push(event.event_id);
        continue;
      }
      const usedAt = new Date(event.used_at);
      let finalResult = "REJECTED";
      let finalReason = event.reason?.slice(0, 160) ?? "gate_rejected";
      if (event.result === "REJECTED") {
        await this.recordAudit(device.showId, gateId, event, "REJECTED", finalReason);
        rejected.push({ tid: event.tid ?? "", reason: finalReason });
        processed_event_ids.push(event.event_id);
        continue;
      }
      if (!device.lastSyncAt || usedAt.getTime() < device.lastSyncAt.getTime() - 300_000 || usedAt.getTime() > device.lastSyncAt.getTime() + device.maxOfflineMinutes * 60_000 + 300_000) {
        finalReason = "offline_window_exceeded";
        await this.recordAudit(device.showId, gateId, event, finalResult, finalReason);
        rejected.push({ tid: event.tid ?? "", reason: finalReason });
        processed_event_ids.push(event.event_id);
        continue;
      }
      const payload = await this.verifyTicketToken(device.showId, event.qr_token ?? "", usedAt);
      if (!payload || payload.tid !== event.tid) {
        finalReason = "invalid_signed_ticket";
        await this.recordAudit(device.showId, gateId, event, finalResult, finalReason);
        rejected.push({ tid: event.tid ?? "", reason: finalReason });
        processed_event_ids.push(event.event_id);
        continue;
      }
      const tid = payload.tid;
      const ticket = await this.prisma.ticket.findFirst({ where: { showId: device.showId, jti: event.tid }, select: { id: true, isUsed: true, status: true, show: { select: { endAt: true, status: true } } } });
      if (!ticket) { finalReason = "unknown_ticket"; await this.recordAudit(device.showId, gateId, event, finalResult, finalReason); rejected.push({ tid, reason: finalReason }); processed_event_ids.push(event.event_id); continue; }
      if (ticket.status !== "issued" || ticket.show.status !== "ACTIVE" || new Date() >= ticket.show.endAt || usedAt >= ticket.show.endAt) { finalReason = "show_ended_or_ticket_inactive"; await this.recordAudit(device.showId, gateId, event, finalResult, finalReason); rejected.push({ tid, reason: finalReason }); processed_event_ids.push(event.event_id); continue; }
      const revoked = await this.prisma.revokedResource.findUnique({ where: { resourceType_jti: { resourceType: "ticket", jti: tid } } });
      if (revoked) { finalReason = "revoked"; await this.recordAudit(device.showId, gateId, event, finalResult, finalReason); rejected.push({ tid, reason: finalReason }); processed_event_ids.push(event.event_id); continue; }
      const priorGates = await this.prisma.gateScanEvent.findMany({ where: { showId: device.showId, tid, result: { in: ["ACCEPTED", "CONFLICT"] } }, select: { gateId: true } });
      const onlineScans = await this.prisma.ticketScanLog.findMany({ where: { showId: device.showId, tid, result: "accepted" }, select: { gateId: true } });
      const gates = Array.from(new Set([...priorGates.map(row => row.gateId), ...onlineScans.map(row => row.gateId), gateId]));
      const conflict = gates.length > 1;
      if (ticket.isUsed && !conflict) {
        finalReason = "already_used";
        await this.recordAudit(device.showId, gateId, event, finalResult, finalReason);
        rejected.push({ tid, reason: finalReason });
        processed_event_ids.push(event.event_id);
        continue;
      }
      try {
        await this.prisma.gateScanEvent.create({ data: { showId: device.showId, gateId, tid, usedAt, result: conflict ? "CONFLICT" : "ACCEPTED" } });
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "P2002")) throw error;
      }
      if (conflict) {
        await this.prisma.gateScanEvent.updateMany({ where: { showId: device.showId, tid, result: "ACCEPTED" }, data: { result: "CONFLICT" } });
        finalResult = "CONFLICT";
        finalReason = `duplicate_scan:${gates.join(",")}`;
        conflicts.push({ tid, gates });
      } else {
        await this.prisma.ticket.updateMany({ where: { id: ticket.id, status: "issued", isUsed: false }, data: { status: "used", isUsed: true, usedAt, useCount: { increment: 1 } } });
        finalResult = "ACCEPTED";
        finalReason = "offline_sync";
        accepted.push(tid);
      }
      await this.recordAudit(device.showId, gateId, event, finalResult, finalReason);
      await this.prisma.ticketScanLog.create({ data: { tid, showId: device.showId, gateId, scannedAt: usedAt, result: conflict ? "conflict" : "accepted", reason: finalReason } });
      processed_event_ids.push(event.event_id);
    }
    const syncedAt = new Date();
    await this.prisma.gateDevice.update({ where: { id: device.id }, data: { lastSyncAt: syncedAt, lastUsageSyncAt: syncedAt } });
    return { accepted, conflicts, rejected, processed_event_ids, server_time: syncedAt.toISOString() };
  }

  async conflicts(showId: string) {
    return this.prisma.gateScanEvent.findMany({ where: { showId, result: "CONFLICT" }, orderBy: { receivedAt: "desc" }, take: 500, select: { tid: true, gateId: true, usedAt: true, receivedAt: true } });
  }

  private async recordAudit(showId: string, gateId: string, event: { event_id: string; tid?: string | null; used_at: string }, result: string, reason: string) {
    await this.prisma.gateScanAudit.create({ data: { showId, gateId, eventId: event.event_id, tid: event.tid ?? null, scannedAt: new Date(event.used_at), result, reason } }).catch((error: unknown) => {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    });
  }

  private async verifyTicketToken(showId: string, token: string, usedAt: Date): Promise<{ tid: string; kid: string } | null> {
    if (!token || token.length > 512) return null;
    const parts = token.split(".");
    if (parts.length !== 2 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
    try {
      const bytes = Buffer.from(parts[0], "base64url");
      const signature = Buffer.from(parts[1], "base64url");
      if (signature.length !== 64) return null;
      const untrusted = JSON.parse(bytes.toString("utf8")) as { kid?: string };
      if (!untrusted.kid) return null;
      const key = await this.prisma.showSigningKey.findUnique({ where: { kid: untrusted.kid } });
      if (!key || key.showId !== showId || key.status === "REVOKED") return null;
      if (!crypto.verify(null, Buffer.concat([Buffer.from("TICKET-v1|"), bytes]), key.publicKey, signature)) return null;
      const payload = JSON.parse(bytes.toString("utf8")) as { v: number; kid: string; tid: string; eid: string; nbf: number; exp: number };
      const scannedSeconds = Math.floor(usedAt.getTime() / 1000);
      if (payload.v !== 1 || payload.kid !== untrusted.kid || payload.eid !== showId || !payload.tid || payload.nbf - 300 > scannedSeconds || payload.exp + 300 < scannedSeconds) return null;
      return { tid: payload.tid, kid: payload.kid };
    } catch { return null; }
  }

  private async authenticate(rawToken: string | undefined, gateId: string): Promise<Device> {
    if (!rawToken) throw new UnauthorizedException("Missing gate device token");
    const device = await this.prisma.gateDevice.findUnique({ where: { tokenHash: this.hash(rawToken) } });
    if (!device || device.status !== "ACTIVE" || device.gateId !== gateId) throw new UnauthorizedException("Gate device is revoked or invalid");
    return device;
  }

  private hash(value: string) { return crypto.createHash("sha256").update(value).digest("hex"); }
}
