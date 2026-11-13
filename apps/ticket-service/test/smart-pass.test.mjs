import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { accessStore } from "./helpers/access-store.mjs";

const require = createRequire(import.meta.url);
const { TicketVerificationService } = require("../dist/services/ticket-verification.service.js");
const { signExternalQr, signDynamicPassCode, currentPassStep } = require("../../qr-service/dist/security/qr-signing.js");

let seq = 0;
async function fixture({ maxUses = 10 } = {}) {
  const rentalId = `rental-pass-${++seq}`;
  const keys = new Map();
  const rows = new Map();
  const store = accessStore();
  const prisma = {
    ...store.prisma,
    tenantGateKey: {
      findUnique: async ({ where }) => keys.get(where.tenantId) ?? null,
      create: async ({ data }) => { const row = { ...data, previousPublicKey: null }; keys.set(data.tenantId, row); return row; }
    },
    externalQrCode: {
      findUnique: async ({ where }) => {
        const row = where.jti ? [...rows.values()].find((qr) => qr.jti === where.jti) : rows.get(where.id);
        return row ? { ...row, apiKey: { rentalId } } : null;
      }
    },
    // Static: [now, now, id]. Dynamic: [now, now, step, id, step] with "dynamic_last_step < step".
    $executeRaw: async (_strings, ...values) => {
      const dynamic = values.length === 5;
      const row = rows.get(dynamic ? values[3] : values[2]);
      if (!row || row.useCount >= row.maxUses || row.revokedAt) return 0;
      if (dynamic && row.dynamicLastStep !== null && row.dynamicLastStep >= values[2]) return 0;
      row.useCount += 1; row.isUsed = row.useCount >= row.maxUses;
      if (dynamic) row.dynamicLastStep = values[2];
      return 1;
    },
    ticketScanLog: { create: async () => ({}) }
  };
  const jti = crypto.randomBytes(18).toString("hex");
  const expiresAt = new Date(Date.now() + 3600_000);
  const staticToken = await signExternalQr(prisma, rentalId, { jti, expiresAt, isTest: false });
  rows.set("qr-1", {
    id: "qr-1", jti, qrJwt: staticToken, userId: "user-1", isTest: false, maxUses, useCount: 0, isUsed: false, revokedAt: null,
    expiresAt, notBefore: null, allowedGateIds: [], resourceType: "gym_member", resourceId: "m-7", customerRef: null, payload: null,
    holderName: "Nguyen Van A", holderPhotoUrl: "https://example.com/a.jpg", isDynamic: true, dynamicLastStep: null
  });
  const code = (step) => signDynamicPassCode(prisma, rentalId, { jti, isTest: false }, step);
  const key = { id: "key-1", userId: "user-1", rentalId, isTest: false, scopes: ["ticket:verify"] };
  return { service: new TicketVerificationService(prisma), staticToken, code, key, row: rows.get("qr-1") };
}

test("live pass code opens the gate once and shows the holder", async () => {
  const f = await fixture();
  const live = await f.code(currentPassStep());
  const ok = await f.service.verifyToken(live, "gate-1", f.key);
  assert.equal(ok.valid, true);
  assert.deepEqual(ok.holder, { name: "Nguyen Van A", photo_url: "https://example.com/a.jpg" });
  assert.equal(ok.dynamic, true);
  assert.deepEqual(await f.service.verifyToken(live, "gate-2", f.key), { valid: false, reason: "Pass code already scanned - wait for the next code" });
  assert.equal((await f.service.verifyToken(await f.code(currentPassStep() + 1), "gate-1", f.key)).valid, true, "next code works");
});

test("screenshot (old code) and the static code of a dynamic pass are rejected", async () => {
  const f = await fixture();
  const old = await f.code(currentPassStep() - 3);
  assert.deepEqual(await f.service.verifyToken(old, "gate-1", f.key), { valid: false, reason: "Pass code expired (screenshot?) - show the live pass" });
  assert.deepEqual(await f.service.verifyToken(f.staticToken, "gate-1", f.key), { valid: false, reason: "Dynamic pass: scan the live code on the pass page" });
  assert.equal(f.row.useCount, 0);
});

test("forged step and foreign API key are rejected", async () => {
  const f = await fixture();
  const [p, s] = (await f.code(currentPassStep() - 5)).split(".");
  const forged = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, "base64url")), st: currentPassStep() })).toString("base64url")}.${s}`;
  assert.deepEqual(await f.service.verifyToken(forged, "gate-1", f.key), { valid: false, reason: "Invalid QR signature" });
  await assert.rejects(f.service.verifyToken(await f.code(currentPassStep()), "gate-1", { ...f.key, rentalId: "other" }), /cannot verify/);
});
