import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { test } from "node:test";
import { GatewayStore } from "../core.mjs";
import { SyncWorker } from "../sync.mjs";

// Same token format as apps/qr-service/src/security/qr-signing.ts
const EXT_DOMAIN = Buffer.from("SQR-EXT-v1|");
const quiet = { info() {}, warn() {}, error() {} };
const step = (ms = Date.now()) => Math.floor(ms / 1000 / 30);

function tenant(id = "rental-gw") {
  const pair = crypto.generateKeyPairSync("ed25519");
  const kid = `xqr-${id}-1`;
  const sign = (payload) => {
    const bytes = Buffer.from(JSON.stringify(payload));
    return `${bytes.toString("base64url")}.${crypto.sign(null, Buffer.concat([EXT_DOMAIN, bytes]), pair.privateKey).toString("base64url")}`;
  };
  const now = Math.floor(Date.now() / 1000);
  return {
    id, kid, publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
    fixed: (tid) => sign({ v: 1, typ: "xqr", kid, tid, ten: id, nbf: now - 10, exp: now + 3600 }),
    live: (tid, st = step()) => sign({ v: 1, typ: "xqd", kid, tid, ten: id, st }),
    sign
  };
}

function code(tid, extra = {}) {
  return { tid, qr_id: `qr-${tid}`, max_uses: 3, use_count: 0, expires_at: new Date(Date.now() + 86400_000).toISOString(), not_before: null,
    allowed_gate_ids: [], revoked: false, holder_name: "Nguyễn Văn A", dynamic: false, last_step: null, valid_for_seconds: null, first_used_at: null,
    updated_at: new Date().toISOString(), ...extra };
}

function seeded(codes, t = tenant()) {
  const store = new GatewayStore(":memory:");
  store.applyExternal({ tenant_id: t.id, kid: t.kid, public_key: t.publicKey, is_test: false, codes });
  return { store, t };
}

test("fixed API code: accepted offline until its uses run out, holder on the OLED", () => {
  const { store, t } = seeded([code("c-1", { max_uses: 2 })]);
  const first = store.check(t.fixed("c-1"), "gate-1");
  assert.equal(first.valid, true);
  assert.equal(first.type, "external_qr");
  assert.equal(first.remaining_uses, 1);
  assert.deepEqual(first.oled, ["MOI VAO", "NGUYEN VAN A"]);
  assert.equal(store.check(t.fixed("c-1"), "gate-2").valid, true);
  const third = store.check(t.fixed("c-1"), "gate-1");
  assert.equal(third.code, "no_uses_left");
  assert.equal(store.pendingScans(10, "ext").length, 3, "all three scans wait for sync");
  assert.equal(store.pendingScans(10, "show").length, 0, "API scans never go to the show sync");
});

test("forged, foreign-tenant, unknown, revoked, expired and wrong-gate codes are refused", () => {
  const { store, t } = seeded([code("c-ok"), code("c-rev", { revoked: true }), code("c-old", { expires_at: new Date(Date.now() - 1000).toISOString() }), code("c-vip", { allowed_gate_ids: ["vip"] })]);
  const [p, s] = t.fixed("c-ok").split(".");
  const forged = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, "base64url")), tid: "c-rev" })).toString("base64url")}.${s}`;
  assert.equal(store.check(forged, "g").code, "bad_signature");
  assert.equal(store.check(tenant("other").fixed("c-ok"), "g").code, "unknown_key");
  assert.equal(store.check(t.fixed("c-missing"), "g").code, "not_in_list");
  assert.equal(store.check(t.fixed("c-rev"), "g").code, "revoked");
  assert.equal(store.check(t.fixed("c-old"), "g").code, "expired");
  assert.equal(store.check(t.fixed("c-vip"), "g").code, "gate_not_allowed");
  assert.equal(store.check(t.fixed("c-vip"), "vip").valid, true);
});

test("Smart Pass: live code once per step, screenshot and fixed code refused", () => {
  const { store, t } = seeded([code("p-1", { dynamic: true, max_uses: 10 })]);
  assert.equal(store.check(t.fixed("p-1"), "g").code, "dynamic_required");
  assert.equal(store.check(t.live("p-1", step() - 4), "g").code, "stale_code");
  const now = t.live("p-1");
  assert.equal(store.check(now, "g").valid, true);
  assert.equal(store.check(now, "g2").code, "step_used", "same 30 s code cannot open a second gate");
  assert.equal(store.check(t.live("p-1", step() + 1), "g").valid, true, "next code works");
  assert.equal(store.pendingScans(10, "ext").find((s) => s.result === "ACCEPTED").step, step());
});

test("valid_for_seconds: first entry starts the window; server sync never undoes local uses", () => {
  const { store, t } = seeded([code("h-1", { valid_for_seconds: 3600, max_uses: 5 })]);
  assert.equal(store.check(t.fixed("h-1"), "g").valid, true);
  const row = store.extCode("h-1");
  assert.ok(Math.abs(Date.parse(row.expires_at) - (Date.now() + 3600_000)) < 5000);
  // A pull that does not know about the local use yet keeps the local count and window.
  store.applyExternal({ tenant_id: t.id, kid: t.kid, public_key: t.publicKey, codes: [code("h-1", { valid_for_seconds: 3600, max_uses: 5 })] });
  assert.equal(store.extCode("h-1").use_count, 1);
  assert.equal(store.extCode("h-1").expires_at, row.expires_at);
  // An extended expiry from the server is taken once the server knows about the first use.
  const later = new Date(Date.now() + 7200_000).toISOString();
  store.applyExternal({ tenant_id: t.id, kid: t.kid, public_key: t.publicKey, codes: [code("h-1", { valid_for_seconds: 3600, max_uses: 5, use_count: 1, first_used_at: row.first_used_at, expires_at: later })] });
  assert.equal(store.extCode("h-1").expires_at, later);
});

test("sync round trip: pull codes with the API key, scan offline, push uses back once", async () => {
  const t = tenant("rental-sync");
  const received = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      assert.equal(req.headers["x-api-key"], "sq_test_abcdefghijklmnopqrstuvwxyz");
      res.setHeader("content-type", "application/json");
      if (req.url.startsWith("/api/v1/access/gateway/bootstrap")) {
        return res.end(JSON.stringify({ tenant_id: t.id, kid: t.kid, public_key: t.publicKey, is_test: true, server_time: new Date().toISOString(), codes: [code("s-1")], next_since: new Date().toISOString(), has_more: false }));
      }
      if (req.url === "/api/v1/access/gateway/events") {
        const events = JSON.parse(body).events;
        received.push(...events);
        return res.end(JSON.stringify({ processed_event_ids: events.map((e) => e.event_id), accepted: events.map((e) => e.tid), conflicts: [], rejected: [] }));
      }
      res.statusCode = 404; res.end("{}");
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const store = new GatewayStore(":memory:");
  const sync = new SyncWorker(store, { api_url: `http://127.0.0.1:${server.address().port}`, api_key: "sq_test_abcdefghijklmnopqrstuvwxyz" }, quiet);
  try {
    assert.equal(sync.apiEnabled, true);
    assert.equal(sync.enabled, false, "no show device token needed");
    await sync.runOnce();
    assert.equal(store.stats().api_codes_total, 1);
    assert.equal(store.check(t.fixed("s-1"), "gate-1").valid, true);
    assert.equal(store.check(t.fixed("nope"), "gate-1").valid, false);
    await sync.runOnce();
    assert.equal(received.length, 1, "only the accepted use is pushed");
    assert.equal(received[0].tid, "s-1");
    assert.equal(store.stats().api_codes_pending, 0);
    await sync.runOnce();
    assert.equal(received.length, 1, "nothing is pushed twice");
  } finally {
    await sync.close(); store.close(); server.close();
  }
});

test("rental expiry: after the paid period the gateway refuses entries; a renewal pulled later re-opens", () => {
  const { store, t } = seeded([code("r-1")]);
  store.applyExternal({ tenant_id: t.id, kid: t.kid, public_key: t.publicKey, rental_active_until: new Date(Date.now() - 1000).toISOString(), codes: [] });
  assert.equal(store.check(t.fixed("r-1"), "g").code, "rental_expired");
  store.applyExternal({ tenant_id: t.id, kid: t.kid, public_key: t.publicKey, rental_active_until: new Date(Date.now() + 86400_000).toISOString(), codes: [] });
  assert.equal(store.check(t.fixed("r-1"), "g").valid, true);
});
