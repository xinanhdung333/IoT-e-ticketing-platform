import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { accessStore } from "./helpers/access-store.mjs";

const require = createRequire(import.meta.url);
const { TicketVerificationService } = require("../dist/services/ticket-verification.service.js");
const { signExternalQr } = require("../../qr-service/dist/security/qr-signing.js");

let seq = 0;
function fixture(storeOptions) {
  const rentalId = `rental-acl-${++seq}`;
  const store = accessStore(storeOptions);
  const keys = new Map();
  const rows = new Map();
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
      },
      updateMany: async ({ where, data }) => {
        const row = rows.get(where.id);
        if (!row) return { count: 0 };
        if ("firstUsedAt" in where && row.firstUsedAt) return { count: 0 };
        Object.assign(row, data); return { count: 1 };
      }
    },
    $executeRaw: async (_strings, ...values) => {
      const row = rows.get(values[2]);
      if (!row || row.useCount >= row.maxUses || row.revokedAt) return 0;
      row.useCount += 1; return 1;
    },
    ticketScanLog: { create: async () => ({}) }
  };
  const service = new TicketVerificationService(prisma);
  async function issue(data = {}) {
    const jti = crypto.randomBytes(18).toString("hex");
    const expiresAt = data.expiresAt ?? new Date(Date.now() + 3600_000);
    const token = await signExternalQr(prisma, rentalId, { jti, expiresAt, isTest: false });
    const id = `qr-${jti.slice(0, 8)}`;
    rows.set(id, { id, jti, qrJwt: token, userId: "user-1", isTest: false, maxUses: 100, useCount: 0, revokedAt: null, expiresAt, notBefore: null,
      allowedGateIds: [], resourceType: "member", resourceId: id, customerRef: null, payload: null, holderName: data.holderName ?? "Member", holderPhotoUrl: null,
      isDynamic: false, dynamicLastStep: null, zoneKeys: data.zoneKeys ?? [], schedule: data.schedule ?? null,
      validForSeconds: data.validForSeconds ?? null, firstUsedAt: null });
    return { token, row: rows.get(id) };
  }
  const key = { id: "key-1", userId: "user-1", rentalId, isTest: false, scopes: ["ticket:verify"] };
  const scan = (token, gate, direction) => service.verifyToken(token, gate, key, direction);
  return { store, rentalId, issue, scan, rows };
}

// A window that is certainly closed now (UTC): starts in 2 hours, lasts 1 hour.
function closedNow() {
  const hhmm = (d) => d.toISOString().slice(11, 16);
  return { tz: "UTC", windows: [{ from: hhmm(new Date(Date.now() + 2 * 3600_000)), to: hhmm(new Date(Date.now() + 3 * 3600_000)) }] };
}

test("anti-passback and capacity: in, again (refused), out, in; zone full refuses without spending a use", async () => {
  const f = fixture();
  const gym = f.store.zone(f.rentalId, { key: "gym", name: "Gym", capacity: 2, antiPassback: true });
  f.store.gate(f.rentalId, "gym-in", { zoneId: gym.id, direction: "in" });
  f.store.gate(f.rentalId, "gym-out", { zoneId: gym.id, direction: "out" });
  const a = await f.issue({ holderName: "A" });
  const first = await f.scan(a.token, "gym-in");
  assert.equal(first.valid, true);
  assert.deepEqual(first.zone, { key: "gym", name: "Gym", occupancy: 1, capacity: 2 });
  const again = await f.scan(a.token, "gym-in");
  assert.equal(again.valid, false);
  assert.equal(again.reason, "Already inside - scan out first (anti-passback)");
  assert.ok(f.store.webhooks.some((w) => w.event === "access.duplicate_scan"), "duplicate scan alert");
  const out = await f.scan(a.token, "gym-out");
  assert.equal(out.direction, "out");
  assert.equal(gym.occupancy, 0);
  assert.equal((await f.scan(a.token, "gym-in")).valid, true);

  const b = await f.issue({ holderName: "B" });
  assert.equal((await f.scan(b.token, "gym-in")).valid, true);
  assert.ok(f.store.webhooks.some((w) => w.event === "zone.full"), "zone full alert");
  const c = await f.issue({ holderName: "C" });
  assert.deepEqual(await f.scan(c.token, "gym-in"), { valid: false, reason: "Zone Gym is full" });
  assert.equal(c.row.useCount, 0, "a refused entry does not spend a use");
  assert.equal(gym.occupancy, 2);
});

test("zone permission and time windows (zone and pass); exit still works when closed or expired", async () => {
  const f = fixture();
  const vip = f.store.zone(f.rentalId, { key: "vip", name: "VIP" });
  const pool = f.store.zone(f.rentalId, { key: "pool", name: "Pool", schedule: closedNow() });
  f.store.gate(f.rentalId, "vip-1", { zoneId: vip.id });
  f.store.gate(f.rentalId, "pool-1", { zoneId: pool.id });
  const lobbyOnly = await f.issue({ zoneKeys: ["lobby"] });
  assert.deepEqual(await f.scan(lobbyOnly.token, "vip-1"), { valid: false, reason: "Not allowed in zone VIP" });
  const any = await f.issue();
  assert.deepEqual(await f.scan(any.token, "pool-1"), { valid: false, reason: "Zone Pool is closed at this time" });
  const offPeak = await f.issue({ schedule: closedNow() });
  assert.deepEqual(await f.scan(offPeak.token, "vip-1"), { valid: false, reason: "Outside this pass's access hours" });
  assert.equal((await f.scan(any.token, "vip-1")).valid, true);
  any.row.expiresAt = new Date(Date.now() - 1000);
  const leaving = await f.scan(any.token, "vip-1", "out");
  assert.equal(leaving.valid, true, "an expired pass can still leave");
  assert.equal(vip.occupancy, 0);
});

test("fraud shield: impossible travel warns, customer threshold blocks, off-hours adds risk", async () => {
  const f = fixture();
  f.store.gate(f.rentalId, "hanoi", { lat: 21.0285, lng: 105.8542 });
  f.store.gate(f.rentalId, "saigon", { lat: 10.7769, lng: 106.7009 });
  const shared = await f.issue({ holderName: "Shared" });
  assert.equal((await f.scan(shared.token, "hanoi")).risk.score, 0);
  const far = await f.scan(shared.token, "saigon");
  assert.equal(far.valid, true);
  assert.equal(far.risk.level, "warn");
  assert.equal(far.risk.flags[0].code, "impossible_travel");
  assert.ok(f.store.webhooks.some((w) => w.event === "access.risk_warning"));

  f.store.policy(f.rentalId, { riskBlockAt: 60, riskWarnAt: 30, normalHours: closedNow() });
  const blocked = await f.scan(shared.token, "hanoi");
  assert.equal(blocked.valid, false);
  assert.match(blocked.reason, /Blocked by fraud shield \(risk \d+\)/);
  assert.deepEqual(blocked.risk.flags.map((x) => x.code).sort(), ["impossible_travel", "off_hours"]);
  assert.ok(f.store.webhooks.some((w) => w.event === "access.risk_blocked"));
});

test("repeated rejects at a gate raise one gate alert", async () => {
  const f = fixture();
  f.store.zone(f.rentalId, { key: "lab", name: "Lab", schedule: closedNow() });
  f.store.gate(f.rentalId, "lab-1", { zoneId: f.store.zones[0].id });
  const { token } = await f.issue();
  for (let i = 0; i < 6; i++) assert.equal((await f.scan(token, "lab-1")).valid, false);
  assert.equal(f.store.webhooks.filter((w) => w.event === "gate.repeated_rejects").length, 1);
});

test("valid_for_seconds: the clock starts at the first entry, then the pass expires", async () => {
  const f = fixture();
  const { token, row } = await f.issue({ validForSeconds: 7200, expiresAt: new Date(Date.now() + 86400_000) });
  const outer = row.expiresAt.getTime();
  const first = await f.scan(token, "door");
  assert.equal(first.valid, true);
  const end = Date.parse(first.expires_at);
  assert.ok(Math.abs(end - (Date.now() + 7200_000)) < 5000, "expires 2 hours after the first entry");
  assert.ok(end <= outer);
  assert.ok(row.firstUsedAt instanceof Date);
  const second = await f.scan(token, "door");
  assert.equal(Date.parse(second.expires_at), end, "later entries keep the same window");
  row.expiresAt = new Date(Date.now() - 1000); // two hours later
  assert.deepEqual(await f.scan(token, "door"), { valid: false, reason: "QR code expired" });
  assert.equal((await f.scan(token, "door", "out")).valid, true, "can still leave");
});

test("webhook alerts are a Business feature: a Starter rental gets none", async () => {
  const f = fixture({ plan: "starter" });
  f.store.zone(f.rentalId, { key: "lab", name: "Lab", schedule: closedNow() });
  f.store.gate(f.rentalId, "lab-1", { zoneId: f.store.zones[0].id });
  const { token } = await f.issue();
  for (let i = 0; i < 6; i++) await f.scan(token, "lab-1");
  assert.equal(f.store.webhooks.length, 0);
});
