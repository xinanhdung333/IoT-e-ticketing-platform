import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { GateDeviceService } = require("../dist/services/gate-device.service.js");

function makeFixture() {
  const kp = crypto.generateKeyPairSync("ed25519");
  const showId = "show-sync";
  const tid = crypto.randomBytes(16).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({ v: 1, kid: "evt-show-sync-1", tid, eid: showId, tier: "general", nbf: now - 5, exp: now + 3600 }));
  const signature = crypto.sign(null, Buffer.concat([Buffer.from("TICKET-v1|"), payload]), kp.privateKey);
  const qr = `${payload.toString("base64url")}.${signature.toString("base64url")}`;
  const deviceTokens = { "gate-a": "token-a", "gate-b": "token-b" };
  const devices = Object.entries(deviceTokens).map(([gateId, token]) => ({ id: gateId, showId, gateId, status: "ACTIVE", tokenHash: crypto.createHash("sha256").update(token).digest("hex"), maxOfflineMinutes: 30, lastSyncAt: new Date(Date.now() - 60_000) }));
  const audits = new Map();
  const gateEvents = [];
  const scanLogs = [];
  const ticket = { id: "ticket-1", isUsed: false, status: "issued", show: { status: "ACTIVE", endAt: new Date(Date.now() + 86_400_000) } };
  const prisma = {
    gateDevice: {
      findUnique: async ({ where }) => devices.find(device => device.tokenHash === where.tokenHash) ?? null,
      update: async ({ where, data }) => Object.assign(devices.find(device => device.id === where.id), data)
    },
    showSigningKey: { findUnique: async () => ({ kid: "evt-show-sync-1", showId, status: "ACTIVE", publicKey: kp.publicKey.export({ type: "spki", format: "pem" }).toString() }) },
    ticket: {
      findFirst: async () => ticket,
      updateMany: async ({ data }) => { if (ticket.isUsed) return { count: 0 }; ticket.isUsed = true; ticket.usedAt = data.usedAt; return { count: 1 }; }
    },
    revokedResource: { findUnique: async () => null },
    gateScanAudit: {
      findUnique: async ({ where }) => audits.get(where.showId_gateId_eventId.eventId) ?? null,
      create: async ({ data }) => { audits.set(data.eventId, data); return data; }
    },
    gateScanEvent: {
      findMany: async ({ where }) => gateEvents.filter(row => row.showId === where.showId && row.tid === where.tid && where.result.in.includes(row.result)),
      create: async ({ data }) => { gateEvents.push(data); return data; },
      updateMany: async ({ where, data }) => { let count = 0; for (const row of gateEvents) if (row.showId === where.showId && row.tid === where.tid && row.result === where.result) { row.result = data.result; count += 1; } return { count }; }
    },
    ticketScanLog: { findMany: async () => [], create: async ({ data }) => { scanLogs.push(data); return data; } }
  };
  return { service: new GateDeviceService(prisma), showId, tid, qr, audits, gateEvents, scanLogs, devices, ticket };
}

test("offline sync verifies signatures, deduplicates retries, and flags two-gate conflicts", async () => {
  const f = makeFixture();
  const usedAt = new Date().toISOString();
  const firstEvent = { event_id: crypto.randomUUID(), tid: f.tid, qr_token: f.qr, used_at: usedAt, result: "ACCEPTED" };
  const first = await f.service.sync("token-a", "gate-a", [firstEvent]);
  assert.deepEqual(first.accepted, [f.tid]);
  assert.equal(f.devices[0].lastSyncAt instanceof Date, true);

  const retried = await f.service.sync("token-a", "gate-a", [firstEvent]);
  assert.deepEqual(retried.processed_event_ids, [firstEvent.event_id]);
  assert.equal(f.gateEvents.length, 1);

  const otherGate = await f.service.sync("token-b", "gate-b", [{ ...firstEvent, event_id: crypto.randomUUID() }]);
  assert.deepEqual(otherGate.conflicts, [{ tid: f.tid, gates: ["gate-a", "gate-b"] }]);
  assert.ok(f.gateEvents.every(row => row.result === "CONFLICT"));

  const [payload, sig] = f.qr.split(".");
  const tampered = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url")), tier: "vip" })).toString("base64url")}.${sig}`;
  const bad = await f.service.sync("token-a", "gate-a", [{ event_id: crypto.randomUUID(), tid: f.tid, qr_token: tampered, used_at: usedAt, result: "ACCEPTED" }]);
  assert.equal(bad.rejected[0].reason, "invalid_signed_ticket");
  assert.equal(f.audits.size, 3);
});

test("revoked gate credentials cannot sync scan data", async () => {
  const f = makeFixture();
  f.devices[0].status = "REVOKED";
  await assert.rejects(() => f.service.sync("token-a", "gate-a", []), /revoked or invalid/);
});

test("offline sync rejects ended shows and revoked tickets", async () => {
  const ended = makeFixture();
  ended.ticket.show.endAt = new Date(Date.now() - 1);
  const event = { event_id: crypto.randomUUID(), tid: ended.tid, qr_token: ended.qr, used_at: new Date().toISOString(), result: "ACCEPTED" };
  const afterEnd = await ended.service.sync("token-a", "gate-a", [event]);
  assert.deepEqual(afterEnd.rejected, [{ tid: ended.tid, reason: "show_ended_or_ticket_inactive" }]);

  const revoked = makeFixture();
  revoked.ticket.status = "revoked";
  const revokedResult = await revoked.service.sync("token-a", "gate-a", [{ ...event, event_id: crypto.randomUUID(), tid: revoked.tid, qr_token: revoked.qr }]);
  assert.deepEqual(revokedResult.rejected, [{ tid: revoked.tid, reason: "show_ended_or_ticket_inactive" }]);
});

test("paired device requests require Ed25519 signatures and reject replay", async () => {
  const keys = crypto.generateKeyPairSync("ed25519");
  const token = "paired-gate-token";
  const device = {
    id: "paired-device", showId: "show-paired", gateId: "gate-a", status: "ACTIVE",
    tokenHash: crypto.createHash("sha256").update(token).digest("hex"),
    publicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
    challengeNonce: "nonce-1", challengeExpiresAt: new Date(Date.now() + 60_000), lastCounter: 0n,
    pairingExpiresAt: new Date(Date.now() + 86_400_000), lastHeartbeatAt: null
  };
  const prisma = { gateDevice: {
    findUnique: async ({ where }) => where.tokenHash === device.tokenHash ? device : null,
    updateMany: async ({ where, data }) => {
      if (device.status !== where.status || device.challengeNonce !== where.challengeNonce || device.lastCounter >= where.lastCounter.lt) return { count: 0 };
      device.lastCounter = data.lastCounter; return { count: 1 };
    },
    update: async ({ data }) => Object.assign(device, data)
  } };
  const { GateDeviceService } = require("../dist/services/gate-device.service.js");
  const service = new GateDeviceService(prisma);
  const body = { device_time: new Date().toISOString(), mode: "online" };
  const bodyHash = crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const canonical = ["POST", "/api/v1/gates/devices/gate-a/heartbeat", "1", "nonce-1", bodyHash].join("\n");
  const signature = crypto.sign(null, Buffer.from(canonical), keys.privateKey).toString("base64url");
  const proof = { rawToken: token, gateId: "gate-a", method: "POST", path: "/api/v1/gates/devices/gate-a/heartbeat", body, signature, counter: "1", nonce: "nonce-1" };
  await service.verifyDeviceRequest(proof);
  await assert.rejects(() => service.verifyDeviceRequest(proof), /replayed or counter is stale/);
  device.challengeExpiresAt = new Date(Date.now() - 1);
  const renewalCanonical = ["POST", proof.path, "2", "nonce-1", bodyHash].join("\n");
  await service.verifyDeviceRequest({ ...proof, counter: "2", signature: crypto.sign(null, Buffer.from(renewalCanonical), keys.privateKey).toString("base64url") });
  const renewed = await service.heartbeat(token, "gate-a", body);
  assert.ok(renewed.device_nonce);
  assert.equal(renewed.device_nonce, "nonce-1");
  assert.ok(device.challengeExpiresAt > new Date());
});
