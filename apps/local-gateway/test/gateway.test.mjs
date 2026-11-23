import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { test } from "node:test";
import { GatewayStore } from "../core.mjs";
import { SyncWorker } from "../sync.mjs";
import { createGatewayServer } from "../gateway.mjs";

const DOMAIN = Buffer.from("TICKET-v1|");
const quiet = { info() {}, warn() {}, error() {} };

function makeShow(showId = "show-1") {
  const pair = crypto.generateKeyPairSync("ed25519");
  const kid = `evt-${showId}-1`;
  const sign = payload => {
    const bytes = Buffer.from(JSON.stringify(payload));
    return `${bytes.toString("base64url")}.${crypto.sign(null, Buffer.concat([DOMAIN, bytes]), pair.privateKey).toString("base64url")}`;
  };
  const now = Math.floor(Date.now() / 1000);
  const ticket = (tid, extra = {}) => sign({ v: 1, kid, tid, eid: showId, tier: "general", nbf: now - 10, exp: now + 3600, ...extra });
  return { showId, kid, publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(), ticket, sign };
}

function seeded(show = makeShow()) {
  const store = new GatewayStore(":memory:");
  store.applyBootstrap({ show_id: show.showId, server_time: new Date().toISOString(), max_offline_minutes: 30, keyring: [{ kid: show.kid, publicKey: show.publicKey, status: "ACTIVE" }], revoked: [{ tid: "t-revoked", revoked_at: new Date().toISOString() }] });
  store.applyTickets(["t-1", "t-2", "t-revoked"].map(tid => ({ tid, kid: show.kid, format: "ed25519", tier: "general", status: "issued", is_used: false, buyer_name: "Nguyễn Văn An" })));
  return { store, show };
}

test("valid ticket is accepted once; second gate gets already_used", () => {
  const { store, show } = seeded();
  const qr = show.ticket("t-1");
  const first = store.check(qr, "gate-1");
  assert.equal(first.valid, true);
  assert.deepEqual(first.oled, ["MOI VAO", "NGUYEN VAN AN"]);
  const second = store.check(qr, "gate-2");
  assert.equal(second.valid, false);
  assert.equal(second.code, "already_used");
  assert.match(second.message, /gate-1/);
  assert.equal(store.stats().pending_sync, 2);
});

test("forged, foreign, expired, revoked, unknown and legacy tickets are rejected", () => {
  const { store, show } = seeded();
  const other = makeShow("show-2");
  const good = show.ticket("t-2");
  const [payload] = good.split(".");
  const forged = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url")), tier: "vip" })).toString("base64url")}.${good.split(".")[1]}`;
  assert.equal(store.check(forged, "gate-1").code, "bad_signature");
  assert.equal(store.check(other.ticket("t-1"), "gate-1").code, "unknown_key");
  assert.equal(store.check(show.ticket("t-2", { eid: "show-2" }), "gate-1").code, "wrong_event");
  assert.equal(store.check(show.ticket("t-2", { exp: Math.floor(Date.now() / 1000) - 1000 }), "gate-1").code, "expired");
  assert.equal(store.check(show.ticket("t-revoked"), "gate-1").code, "revoked");
  assert.equal(store.check(show.ticket("not-sold"), "gate-1").code, "not_in_list");
  assert.equal(store.check("aaa.bbb.ccc", "gate-1").code, "legacy_ticket");
  assert.equal(store.check("hello", "gate-1").code, "invalid_format");
  assert.equal(store.ticket("t-2").is_used, 0, "rejections never consume the real ticket");
});

test("server pull never un-uses a ticket that was scanned locally", () => {
  const { store, show } = seeded();
  store.check(show.ticket("t-1"), "gate-3");
  store.applyTickets([{ tid: "t-1", kid: show.kid, is_used: false, status: "issued" }]);
  assert.equal(store.ticket("t-1").is_used, 1);
  assert.equal(store.ticket("t-1").used_gate, "gate-3");
  store.applyTickets([{ tid: "t-2", kid: show.kid, is_used: true, used_at: new Date().toISOString(), status: "used" }]);
  assert.equal(store.check(show.ticket("t-2"), "gate-1").code, "already_used", "ticket used online elsewhere is blocked at the LAN gates");
});

test("show tickets stop scanning after the offline allowance or a local clock rollback", () => {
  const { store, show } = seeded();
  const qr = show.ticket("t-1");
  store.set("last_online_at", new Date(Date.now() - 31 * 60_000).toISOString());
  assert.equal(store.check(qr, "gate-1").code, "offline_window_exceeded");
  store.set("last_online_at", new Date(Date.now() + 60_000).toISOString());
  assert.equal(store.check(qr, "gate-1").code, "offline_window_exceeded");
});

// Fake online SmartQR API: bootstrap, tickets delta, sync.
function fakeServer(show, state, token = "device-secret") {
  return http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const json = body => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.headers["x-gate-token"] !== token) { res.writeHead(401); return res.end("{}"); }
    if (state.down) { res.writeHead(503); return res.end("{}"); }
    if (req.url.startsWith("/api/v1/gates/devices/lan-gateway/bootstrap")) { state.calls.push("bootstrap"); return json({ gate_id: "lan-gateway", show_id: show.showId, show: { name: "Chung kết C1", location: "Sân A", start_at: new Date().toISOString() }, server_time: new Date().toISOString(), max_offline_minutes: 30, keyring: [{ kid: show.kid, publicKey: show.publicKey, status: "ACTIVE" }], revoked: [] }); }
    if (req.url.startsWith("/api/v1/gates/devices/lan-gateway/tickets")) { state.calls.push("tickets"); return json({ show_id: show.showId, server_time: new Date().toISOString(), next_since: new Date().toISOString(), has_more: false, tickets: state.tickets }); }
    if (req.url === "/api/v1/gates/devices/lan-gateway/sync") {
      state.calls.push("sync");
      const { events } = JSON.parse(Buffer.concat(chunks).toString());
      state.pushed.push(...events);
      return json({ accepted: events.filter(e => e.result === "ACCEPTED").map(e => e.tid), conflicts: [], rejected: [], processed_event_ids: events.map(e => e.event_id) });
    }
    res.writeHead(404); res.end("{}");
  });
}

const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

test("end to end: pull list, ESP32 scans over HTTP while offline, logs are pushed when back online", async t => {
  const show = makeShow();
  const state = { calls: [], pushed: [], down: false, tickets: [{ tid: "t-1", kid: show.kid, format: "ed25519", tier: "vip", status: "issued", is_used: false, buyer_name: "Trần Thị Bình" }] };
  const upstream = fakeServer(show, state);
  const upstreamPort = await listen(upstream);
  const config = { api_url: `http://127.0.0.1:${upstreamPort}`, server_gate_id: "lan-gateway", device_token: "device-secret", admin_key: "admin-secret", cors_origins: ["http://localhost:3100"], gates: [{ id: "gate-1", key: "k1" }, { id: "gate-2", key: "k2" }] };
  const store = new GatewayStore(":memory:");
  const sync = new SyncWorker(store, config, quiet);
  const gateway = createGatewayServer(store, sync, config, quiet);
  const port = await listen(gateway);
  t.after(() => { gateway.close(); upstream.close(); store.close(); });
  const scan = (gate, key, qr) => fetch(`http://127.0.0.1:${port}/api/scan`, { method: "POST", headers: { "content-type": "application/json", "x-gate-key": key }, body: JSON.stringify({ gate_id: gate, qr }) }).then(async r => ({ status: r.status, ...(await r.json()) }));

  await sync.runOnce();
  assert.equal(sync.online, true);
  assert.deepEqual(state.calls, ["bootstrap", "tickets"]);

  state.down = true; // 4G drops
  await sync.runOnce();
  assert.equal(sync.online, false);

  assert.equal((await scan("gate-1", "wrong", show.ticket("t-1"))).status, 401);
  const ok = await scan("gate-1", "k1", show.ticket("t-1"));
  assert.equal(ok.valid, true);
  assert.equal(ok.buyer_name, "Trần Thị Bình");
  const dup = await scan("gate-2", "k2", show.ticket("t-1"));
  assert.equal(dup.code, "already_used");

  // A ticket sold after the last pull is found once the gateway is online again.
  state.tickets.push({ tid: "t-new", kid: show.kid, format: "ed25519", tier: "general", status: "issued", is_used: false, buyer_name: "Lê Hoàng Cường" });
  state.down = false;
  state.calls.length = 0;
  await sync.runOnce();
  assert.deepEqual(state.calls, ["sync", "bootstrap", "tickets"], "scans are pushed before bootstrap");
  assert.equal(state.pushed.length, 2);
  assert.match(state.pushed[0].reason, /^lan:gate-1:accepted$/);
  assert.equal(store.stats().pending_sync, 0);
  assert.equal((await scan("gate-2", "k2", show.ticket("t-new"))).valid, true);

  const cors = await fetch(`http://127.0.0.1:${port}/api/scan`, { method: "OPTIONS", headers: { origin: "http://localhost:3100" } });
  assert.equal(cors.headers.get("access-control-allow-origin"), "http://localhost:3100");
  const stats = await fetch(`http://127.0.0.1:${port}/api/stats`).then(r => r.status);
  assert.equal(stats, 401, "dashboard data needs the admin key");
});

test("server-link from the UI leaves demo mode, saves the token and pulls real tickets", async t => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const TOKEN = "poDWFkD4Ybks6xEI7p50xkJ_tCibNNUn8";
  const show = makeShow("real-show");
  const state = { calls: [], pushed: [], down: false, tickets: [{ tid: "r-1", kid: show.kid, format: "ed25519", tier: "general", status: "issued", is_used: false, buyer_name: "Khách thật" }] };
  const upstream = fakeServer(show, state, TOKEN);
  const apiUrl = `http://127.0.0.1:${await listen(upstream)}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-link-"));
  const configPath = path.join(dir, "gateway-config.json");
  fs.writeFileSync(configPath, JSON.stringify({ api_url: "http://localhost:4000", server_gate_id: "lan-gateway", device_token: "", admin_key: "admin-secret", gates: [{ id: "gate-1", key: "k1" }] }));
  const config = { ...JSON.parse(fs.readFileSync(configPath, "utf8")), cors_origins: [] };
  const { store, show: demo } = seeded(makeShow("demo-show"));
  store.set("mode", "demo");
  store.check(demo.ticket("t-1"), "gate-1");
  const sync = new SyncWorker(store, config, quiet);
  const gateway = createGatewayServer(store, sync, config, quiet, { configPath });
  const port = await listen(gateway);
  t.after(async () => { await sync.close(); gateway.close(); upstream.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const link = (body, key = "admin-secret") => fetch(`http://127.0.0.1:${port}/api/server-link`, { method: "POST", headers: { "content-type": "application/json", "x-admin-key": key }, body: JSON.stringify({ api_url: apiUrl, server_gate_id: "lan-gateway", ...body }) }).then(async r => ({ status: r.status, ...(await r.json()) }));

  assert.equal((await link({ device_token: TOKEN }, "wrong")).status, 401, "needs the admin key");
  assert.equal((await link({ device_token: "short" })).status, 400);
  const wrong = await link({ device_token: "x".repeat(33) });
  assert.equal(wrong.status, 502, "a wrong token is reported back to the UI");

  const ok = await link({ device_token: TOKEN });
  assert.equal(ok.status, 200);
  assert.equal(ok.tickets_total, 1);
  assert.equal(ok.show_name, "Chung kết C1");
  assert.match(ok.message, /Chung kết C1/);
  assert.equal(store.get("mode"), null, "demo mode is gone");
  assert.equal(store.stats().scans_total, 0, "demo scans are never pushed to the real server");
  assert.equal(store.ticket("t-1"), undefined, "demo tickets are gone");
  assert.equal(JSON.parse(fs.readFileSync(configPath, "utf8")).device_token, TOKEN, "token saved to gateway-config.json");
  assert.equal(store.check(show.ticket("r-1"), "gate-1").valid, true);
});
