import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { TicketVerificationService } = require("../dist/services/ticket-verification.service.js");

function fixture() {
  const keyPair = crypto.generateKeyPairSync("ed25519");
  const showId = "show-verify";
  const tid = crypto.randomBytes(16).toString("base64url");
  const payload = { v: 1, kid: "evt-show-verify-1", tid, eid: showId, tier: "general", nbf: Math.floor(Date.now() / 1000) - 1, exp: Math.floor(Date.now() / 1000) + 3600 };
  const bytes = Buffer.from(JSON.stringify(payload));
  const signature = crypto.sign(null, Buffer.concat([Buffer.from("TICKET-v1|"), bytes]), keyPair.privateKey);
  const qr = `${bytes.toString("base64url")}.${signature.toString("base64url")}`;
  const state = { used: false, revoked: false, logs: [] };
  const prisma = {
    showSigningKey: { findUnique: async ({ where }) => where.kid === payload.kid ? ({ kid: payload.kid, showId, status: "ACTIVE", publicKey: keyPair.publicKey.export({ type: "spki", format: "pem" }).toString() }) : null },
    revokedResource: { findUnique: async () => state.revoked ? { id: "revoked" } : null },
    ticket: {
      findFirst: async () => ({ id: "ticket-1", showId, status: state.used ? "used" : "issued", isUsed: state.used, expiresAt: new Date(Date.now() + 3600000), show: { ownerId: "owner-1", status: "ACTIVE", endAt: new Date(Date.now() + 3600000) } }),
      updateMany: async () => { if (state.used) return { count: 0 }; state.used = true; return { count: 1 }; }
    },
    ticketScanLog: { create: async ({ data }) => { state.logs.push(data); return data; } }
  };
  const sign = value => { const bytes = Buffer.from(JSON.stringify(value)); return `${bytes.toString("base64url")}.${crypto.sign(null, Buffer.concat([Buffer.from("TICKET-v1|"), bytes]), keyPair.privateKey).toString("base64url")}`; };
  const ownerKey = { id: "key-owner", userId: "owner-1", showId: null, scopes: ["ticket:verify"] };
  return { service: new TicketVerificationService(prisma), showId, payload, qr, sign, state, ownerKey };
}

test("online concurrent scans atomically admit exactly one request and log both", async () => {
  const f = fixture();
  const results = await Promise.all([
    f.service.verifyToken(f.qr, "gate-a", f.ownerKey),
    f.service.verifyToken(f.qr, "gate-b", f.ownerKey)
  ]);
  assert.equal(results.filter(result => result.valid).length, 1);
  assert.equal(results.filter(result => result.reason === "Ticket already used").length, 1);
  assert.equal(f.state.logs.length, 2);
});

test("check-only validates a ticket without consuming it", async () => {
  const f = fixture();
  const result = await f.service.verifyToken(f.qr, "gate-a", f.ownerKey, undefined, true);
  assert.equal(result.valid, true);
  assert.equal(result.mode, "check");
  assert.equal(f.state.used, false);
  assert.equal(f.state.logs[0]?.result, "checked");
});

test("twenty simultaneous consume requests only admit one scan", async () => {
  const f = fixture();
  const results = await Promise.all(Array.from({ length: 20 }, (_, index) => f.service.verifyToken(f.qr, `gate-${index}`, f.ownerKey)));
  assert.equal(results.filter(result => result.valid).length, 1);
  assert.equal(results.filter(result => result.code === "ALREADY_USED").length, 19);
  assert.equal(f.state.logs.length, 20);
});

test("wrong show, expired ticket, tampering, and revoked ticket are denied", async () => {
  const f = fixture();
  const [encoded, signature] = f.qr.split(".");
  const tampered = Buffer.from(JSON.stringify({ ...f.payload, tier: "vip" })).toString("base64url");
  assert.deepEqual(await f.service.verifyToken(`${tampered}.${signature}`, "gate-a", null), { valid: false, reason: "Invalid signed ticket" });
  assert.deepEqual(await f.service.verifyToken(`${encoded}.${signature}`, "gate-b", { showId: "another-show" }), { valid: false, reason: "Wrong event" });
  const expired = f.sign({ ...f.payload, exp: Math.floor(Date.now() / 1000) - 1000 });
  assert.deepEqual(await f.service.verifyToken(expired, "gate-a", null), { valid: false, code: "EXPIRED", reason: "Ticket expired" });
  f.state.revoked = true;
  assert.deepEqual(await f.service.verifyToken(f.qr, "gate-a", null), { valid: false, code: "REVOKED", reason: "Ticket revoked" });
  const unknownKid = f.sign({ ...f.payload, kid: "evt-missing-1" });
  assert.deepEqual(await f.service.verifyToken(unknownKid, "gate-a", null), { valid: false, reason: "Invalid signed ticket" });
});

test("API key of another user cannot verify or consume a show ticket", async () => {
  const f = fixture();
  const strangerKey = { id: "key-stranger", userId: "someone-else", showId: null, scopes: ["ticket:verify"] };
  assert.deepEqual(await f.service.verifyToken(f.qr, "gate-a", strangerKey), { valid: false, reason: "Wrong event" });
  assert.equal(f.state.used, false);
  assert.equal((await f.service.verifyToken(f.qr, "gate-a", f.ownerKey)).valid, true);
  const showKey = { id: "key-show", userId: "owner-1", showId: f.showId, scopes: ["ticket:verify"] };
  assert.deepEqual(await f.service.verifyToken(f.qr, "gate-b", showKey), { valid: false, code: "ALREADY_USED", reason: "Ticket already used" });
});
