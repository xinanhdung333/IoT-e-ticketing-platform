import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { accessStore } from "./helpers/access-store.mjs";

const require = createRequire(import.meta.url);
const { TicketVerificationService } = require("../dist/services/ticket-verification.service.js");
// Signing lives in the QR service; this test signs with it and verifies with the ticket service.
const { signExternalQr } = require("../../qr-service/dist/security/qr-signing.js");

let fixtureCount = 0;
function fixture({ maxUses = 2, allowedGateIds = [], rentalId = `rental-${++fixtureCount}`, userId = "user-1" } = {}) {
  const keys = new Map();
  const qrRows = new Map();
  const store = accessStore();
  const prisma = {
    ...store.prisma,
    tenantGateKey: {
      findUnique: async ({ where }) => keys.get(where.tenantId) ?? null,
      create: async ({ data }) => { const row = { ...data, previousPublicKey: null }; keys.set(data.tenantId, row); return row; }
    },
    externalQrCode: {
      findUnique: async ({ where }) => {
        const row = where.jti ? [...qrRows.values()].find((qr) => qr.jti === where.jti) : qrRows.get(where.id);
        return row ? { ...row, apiKey: { rentalId } } : null;
      }
    },
    // Mirrors: UPDATE ... SET use_count = use_count + 1 ... WHERE use_count < max_uses AND revoked_at IS NULL
    $executeRaw: async (_strings, ...values) => {
      const row = qrRows.get(values[2]);
      if (!row || row.useCount >= row.maxUses || row.revokedAt) return 0;
      row.useCount += 1; row.isUsed = row.useCount >= row.maxUses; return 1;
    },
    ticketScanLog: { create: async () => ({}) }
  };
  const service = new TicketVerificationService(prisma);
  async function issue(jti = crypto.randomBytes(18).toString("hex")) {
    const expiresAt = new Date(Date.now() + 3600_000);
    const token = await signExternalQr(prisma, rentalId, { jti, expiresAt, isTest: false });
    qrRows.set(`qr-${jti}`, { id: `qr-${jti}`, jti, qrJwt: token, userId, isTest: false, maxUses, useCount: 0, isUsed: false, revokedAt: null, expiresAt, notBefore: null, allowedGateIds, resourceType: "gym_member", resourceId: "m-42", customerRef: null, payload: null });
    return { token, row: qrRows.get(`qr-${jti}`) };
  }
  const ownerKey = { id: "key-1", userId, rentalId, isTest: false, scopes: ["ticket:verify"] };
  return { service, issue, ownerKey, keys };
}

test("API-rental QR is signed with Ed25519 and fits a QR code", async () => {
  const f = fixture();
  const { token } = await f.issue();
  const [payloadPart, signature] = token.split(".");
  const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString());
  assert.equal(payload.typ, "xqr");
  assert.equal(payload.ten, f.ownerKey.rentalId);
  assert.equal(Buffer.from(signature, "base64url").length, 64);
  assert.ok(token.length < 512);
  assert.equal(f.keys.get(`ed25519:${f.ownerKey.rentalId}`).algorithm, "Ed25519");
  assert.match(f.keys.get(`ed25519:${f.ownerKey.rentalId}`).privateKeyEnc, /^enc:v1:/, "private key is stored encrypted");
});

test("multi-use code: allowed max_uses times, then rejected", async () => {
  const f = fixture({ maxUses: 2 });
  const { token } = await f.issue();
  assert.equal((await f.service.verifyToken(token, "gate-1", f.ownerKey)).valid, true);
  const second = await f.service.verifyToken(token, "gate-1", f.ownerKey);
  assert.equal(second.valid, true);
  assert.equal(second.remaining_uses, 0);
  assert.deepEqual(await f.service.verifyToken(token, "gate-1", f.ownerKey), { valid: false, reason: "QR code already used" });
});

test("tampered token, foreign key, wrong gate and revoked code are rejected", async () => {
  const f = fixture({ allowedGateIds: ["gate-vip"] });
  const { token, row } = await f.issue();
  const [p, s] = token.split(".");
  const forged = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, "base64url")), ten: "rental-other" })).toString("base64url")}.${s}`;
  assert.deepEqual(await f.service.verifyToken(forged, "gate-vip", f.ownerKey), { valid: false, reason: "Invalid QR signature" });
  await assert.rejects(f.service.verifyToken(token, "gate-vip", { ...f.ownerKey, userId: "someone-else" }), /cannot verify/);
  await assert.rejects(f.service.verifyToken(token, "gate-vip", { ...f.ownerKey, rentalId: "rental-other" }), /cannot verify/);
  assert.deepEqual(await f.service.verifyToken(token, "gate-1", f.ownerKey), { valid: false, reason: "QR code is not allowed at this gate" });
  row.revokedAt = new Date();
  assert.deepEqual(await f.service.verifyToken(token, "gate-vip", f.ownerKey), { valid: false, reason: "QR code revoked" });
});
