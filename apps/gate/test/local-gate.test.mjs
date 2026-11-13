import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { LocalGate } from "../gate.mjs";

const DOMAIN = Buffer.from("TICKET-v1|");
const pair = () => crypto.generateKeyPairSync("ed25519");
function token(privateKey, payload) {
  const bytes = Buffer.from(JSON.stringify(payload));
  return `${bytes.toString("base64url")}.${crypto.sign(null, Buffer.concat([DOMAIN, bytes]), privateKey).toString("base64url")}`;
}
function fixture(t, showId = "show-a") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smartqr-gate-"));
  const keys = pair();
  const gate = new LocalGate(path.join(dir, "gate.sqlite"), { gateId: "gate-a", showId });
  gate.provision({ gate_id: "gate-a", show_id: showId, max_offline_minutes: 30, server_time: new Date().toISOString(), keyring: [{ kid: "evt-show-a-1", publicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(), status: "ACTIVE" }], revoked: [] });
  t.after(() => { gate.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const make = (overrides = {}) => token(keys.privateKey, { v: 1, kid: "evt-show-a-1", tid: crypto.randomBytes(16).toString("base64url"), eid: showId, tier: "general", nbf: Math.floor(Date.now() / 1000) - 1, exp: Math.floor(Date.now() / 1000) + 3600, ...overrides });
  return { gate, make, keys, dir };
}

test("valid ticket is accepted and a repeated scan is denied", t => {
  const { gate, make } = fixture(t);
  const qr = make();
  assert.equal(gate.scan(qr).valid, true);
  assert.equal(gate.scan(qr).reason, "already_used");
  assert.equal(gate.pendingSync().length, 2);
});

test("payload tampering and signature from a different key are rejected", t => {
  const { gate, make, keys } = fixture(t);
  const [payload, signature] = make().split(".");
  const changed = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url")), tier: "vip" })).toString("base64url");
  assert.equal(gate.scan(`${changed}.${signature}`).reason, "bad_signature");
  const other = pair();
  assert.equal(gate.scan(token(other.privateKey, { v: 1, kid: "evt-show-a-1", tid: "abcdefghijklmnopqrstuv", eid: "show-a", tier: "general", nbf: 0, exp: 9999999999 })).reason, "bad_signature");
  assert.ok(keys.publicKey);
});

test("unknown kid, wrong show, expired tickets, and locally revoked tids are rejected", t => {
  const { gate, make, keys } = fixture(t);
  assert.equal(gate.scan(make({ kid: "evt-unknown-1" })).reason, "unknown_key");
  assert.equal(gate.scan(make({ eid: "show-b" })).reason, "wrong_event");
  assert.equal(gate.scan(make({ exp: Math.floor(Date.now() / 1000) - 1000 })).reason, "not_valid_yet_or_expired");
  const tid = "abcdefghijklmnopqrstuv";
  gate.provision({ gate_id: "gate-a", show_id: "show-a", max_offline_minutes: 30, server_time: new Date().toISOString(), keyring: [{ kid: "evt-show-a-1", publicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(), status: "ACTIVE" }], revoked: [{ tid, revoked_at: new Date().toISOString() }] });
  assert.equal(gate.scan(make({ tid })).reason, "revoked");
});

test("time skew tolerance accepts 299 seconds and rejects 301 seconds", t => {
  const { gate, make } = fixture(t);
  const nbf = Math.floor(Date.now() / 1000);
  assert.equal(gate.scan(make({ nbf: nbf + 299 })).valid, true);
  assert.equal(gate.scan(make({ tid: crypto.randomBytes(16).toString("base64url"), nbf: nbf + 301 })).reason, "not_valid_yet_or_expired");
});

test("gate stops accepting scans after the configured offline window", t => {
  const { gate, make } = fixture(t);
  gate.db.prepare("UPDATE settings SET value=? WHERE key='last_sync_local_ms'").run(String(Date.now() - 31 * 60_000));
  assert.equal(gate.scan(make()).reason, "offline_window_exceeded");
});

test("rotated keyring keeps valid old tickets and accepts new-key tickets", t => {
  const { gate, make, keys } = fixture(t);
  const oldQr = make();
  const next = pair();
  const now = Math.floor(Date.now() / 1000);
  const newQr = token(next.privateKey, { v: 1, kid: "evt-show-a-2", tid: crypto.randomBytes(16).toString("base64url"), eid: "show-a", tier: "general", nbf: now - 1, exp: now + 3600 });
  gate.provision({ gate_id: "gate-a", show_id: "show-a", max_offline_minutes: 30, server_time: new Date().toISOString(), keyring: [
    { kid: "evt-show-a-1", publicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(), status: "RETIRED" },
    { kid: "evt-show-a-2", publicKey: next.publicKey.export({ type: "spki", format: "pem" }).toString(), status: "ACTIVE" }
  ], revoked: [] });
  assert.equal(gate.scan(oldQr).valid, true);
  assert.equal(gate.scan(newQr).valid, true);
  assert.equal(JSON.stringify(gate.db.prepare("SELECT * FROM keyring").all()).includes("private"), false);
});

test("two local gate processes sharing one SQLite store atomically admit a tid once", async t => {
  const { gate, make, dir } = fixture(t);
  const second = new LocalGate(path.join(dir, "gate.sqlite"), { gateId: "gate-a", showId: "show-a" });
  const qr = make();
  const results = await Promise.all([Promise.resolve().then(() => gate.scan(qr)), Promise.resolve().then(() => second.scan(qr))]);
  second.close();
  assert.equal(results.filter(result => result.valid).length, 1);
  assert.equal(results.filter(result => result.reason === "already_used").length, 1);
});
