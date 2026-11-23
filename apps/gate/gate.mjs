import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const MAX_QR_LENGTH = 512;
const DOMAIN = Buffer.from("TICKET-v1|");

export class LocalGate {
  constructor(dbPath, { gateId, showId, maxOfflineMinutes = 30 }) {
    this.gateId = gateId;
    this.showId = showId;
    this.maxOfflineMinutes = maxOfflineMinutes;
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS keyring (kid TEXT PRIMARY KEY, public_key TEXT NOT NULL, status TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS revoked (tid TEXT PRIMARY KEY, revoked_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS scan_events (tid TEXT PRIMARY KEY, scanned_at TEXT NOT NULL, result TEXT NOT NULL, reason TEXT);
      CREATE TABLE IF NOT EXISTS sync_queue (event_id TEXT PRIMARY KEY, tid TEXT, qr_token TEXT, used_at TEXT NOT NULL, result TEXT NOT NULL, reason TEXT);
      CREATE TABLE IF NOT EXISTS scan_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, tid TEXT, scanned_at TEXT NOT NULL, result TEXT NOT NULL, reason TEXT);`);
  }

  provision(data) {
    if (data.gate_id !== this.gateId || data.show_id !== this.showId) throw new Error("Provisioning scope mismatch");
    this.maxOfflineMinutes = data.max_offline_minutes;
    this.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run("max_offline_minutes", String(data.max_offline_minutes));
    this.db.exec("DELETE FROM keyring");
    for (const key of data.keyring) this.db.prepare("INSERT OR REPLACE INTO keyring(kid,public_key,status) VALUES(?,?,?)").run(key.kid, key.publicKey ?? key.public_key, key.status);
    for (const item of data.revoked ?? []) this.db.prepare("INSERT OR REPLACE INTO revoked(tid,revoked_at) VALUES(?,?)").run(item.tid, item.revoked_at);
    const localAt = Date.now();
    this.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run("last_sync_local_ms", String(localAt));
    this.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run("last_sync_server_ms", String(Date.parse(data.server_time)));
    this.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run("revoked_cursor", data.server_time);
  }

  scan(token) {
    const nowMs = Date.now();
    let tid = null;
    const eventId = crypto.randomUUID();
    let reason = "invalid_ticket";
    let result = "REJECTED";
    try {
      if (typeof token !== "string" || token.length > MAX_QR_LENGTH) { reason = "invalid_format"; throw new Error(reason); }
      const parts = token.split(".");
      if (parts.length !== 2 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) { reason = "invalid_format"; throw new Error(reason); }
      const bytes = Buffer.from(parts[0], "base64url");
      const signature = Buffer.from(parts[1], "base64url");
      if (!bytes.length || signature.length !== 64) { reason = "invalid_format"; throw new Error(reason); }
      const untrusted = JSON.parse(bytes.toString("utf8"));
      if (typeof untrusted.kid !== "string") { reason = "unknown_key"; throw new Error(reason); }
      const key = this.db.prepare("SELECT public_key,status FROM keyring WHERE kid=?").get(untrusted.kid);
      if (!key || key.status === "REVOKED") { reason = "unknown_key"; throw new Error(reason); }
      if (!crypto.verify(null, Buffer.concat([DOMAIN, bytes]), key.public_key, signature)) { reason = "bad_signature"; throw new Error(reason); }
      const payload = JSON.parse(bytes.toString("utf8"));
      tid = payload.tid;
      if (payload.v !== 1 || payload.kid !== untrusted.kid || payload.eid !== this.showId) { reason = "wrong_event"; throw new Error(reason); }
      if (typeof tid !== "string" || !/^[A-Za-z0-9_-]{20,32}$/.test(tid)) { reason = "invalid_tid"; throw new Error(reason); }
      const serverAtSync = Number(this.setting("last_sync_server_ms"));
      const localAtSync = Number(this.setting("last_sync_local_ms"));
      if (!Number.isFinite(serverAtSync) || !Number.isFinite(localAtSync)) { reason = "gate_not_synced"; throw new Error(reason); }
      if (nowMs < localAtSync || nowMs - localAtSync > this.maxOfflineMinutes * 60_000) { reason = "offline_window_exceeded"; throw new Error(reason); }
      const estimatedNow = serverAtSync + (nowMs - localAtSync);
      const nowSeconds = Math.floor(estimatedNow / 1000);
      if (!Number.isInteger(payload.nbf) || !Number.isInteger(payload.exp) || payload.nbf - 300 > nowSeconds || payload.exp + 300 < nowSeconds) { reason = "not_valid_yet_or_expired"; throw new Error(reason); }
      if (this.db.prepare("SELECT 1 FROM revoked WHERE tid=?").get(tid)) { reason = "revoked"; throw new Error(reason); }
      this.db.exec("BEGIN IMMEDIATE");
      if (this.db.prepare("SELECT 1 FROM scan_events WHERE tid=? AND result='ACCEPTED'").get(tid)) {
        this.queueLog({ eventId, tid, token, scannedAt: new Date(nowMs).toISOString(), result: "REJECTED", reason: "already_used" });
        this.db.exec("COMMIT");
        return { valid: false, tid, event_id: eventId, reason: "already_used" };
      }
      const scannedAt = new Date(estimatedNow).toISOString();
      this.db.prepare("INSERT INTO scan_events(tid,scanned_at,result,reason) VALUES(?,?,?,?)").run(tid, scannedAt, "ACCEPTED", null);
      this.queueLog({ eventId, tid, token, scannedAt, result: "ACCEPTED", reason: null });
      this.db.exec("COMMIT");
      return { valid: true, tid, event_id: eventId, show_id: payload.eid, gate_id: this.gateId, tier: payload.tier };
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      if (error?.message && ["already_used"].includes(error.message)) reason = error.message;
      this.queueLog({ eventId, tid, token: token?.length <= MAX_QR_LENGTH ? token : null, scannedAt: new Date(nowMs).toISOString(), result, reason });
      return { valid: false, tid, event_id: eventId, reason };
    }
  }

  pendingSync() { return this.db.prepare("SELECT event_id,tid,qr_token,used_at,result,reason FROM sync_queue ORDER BY rowid LIMIT 500").all(); }
  acceptSync(eventIds) { const remove = this.db.prepare("DELETE FROM sync_queue WHERE event_id=?"); for (const eventId of eventIds) remove.run(eventId); }
  close() { this.db.close(); }
  setting(key) { return this.db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value; }

  queueLog({ eventId, tid, token, scannedAt, result, reason }) {
    this.db.prepare("INSERT INTO scan_logs(event_id,tid,scanned_at,result,reason) VALUES(?,?,?,?,?)").run(eventId, tid, scannedAt, result, reason);
    this.db.prepare("INSERT INTO sync_queue(event_id,tid,qr_token,used_at,result,reason) VALUES(?,?,?,?,?,?)").run(eventId, tid, token, scannedAt, result, reason);
  }
}

async function requestJson(url, config, method = "GET", body) {
  const bodyText = body === undefined ? "" : JSON.stringify(body);
  const headers = { "x-gate-token": config.device_token, "content-type": "application/json" };
  if (config.device_private_key && config.device_nonce) {
    config.request_counter = Number(config.request_counter ?? 0) + 1;
    fs.writeFileSync(config.config_path, JSON.stringify(config, null, 2));
    const counter = String(config.request_counter);
    const requestUrl = new URL(url);
    const requestPath = `${requestUrl.pathname}${requestUrl.search}`;
    const bodyHash = crypto.createHash("sha256").update(bodyText || "{}").digest("hex");
    const canonical = [method.toUpperCase(), requestPath, counter, config.device_nonce, bodyHash].join("\n");
    headers["x-device-signature"] = crypto.sign(null, Buffer.from(canonical), config.device_private_key).toString("base64url");
    headers["x-device-counter"] = counter;
    headers["x-device-nonce"] = config.device_nonce;
  }
  const response = await fetch(url, { method, headers, ...(bodyText ? { body: bodyText } : {}), signal: AbortSignal.timeout(10000) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message ?? result.error ?? `HTTP ${response.status}`);
  return result;
}

async function main(args) {
  const [command, ...rest] = args;
  const opts = Object.fromEntries(rest.map(value => { const [key, ...tail] = value.replace(/^--/, "").split("="); return [key, tail.join("=")]; }));
  const configPath = path.resolve(opts.config ?? "gate-config.json");
  const config = { ...JSON.parse(fs.readFileSync(configPath, "utf8")), config_path: configPath };
  const gate = new LocalGate(config.db_path, config);
  try {
    if (command === "bootstrap") {
      const endpoint = `${config.api_url}/api/v1/gates/devices/${encodeURIComponent(config.gate_id)}/bootstrap?since=${encodeURIComponent(gate.setting("revoked_cursor") ?? new Date(0).toISOString())}`;
      const data = await requestJson(endpoint, config);
      gate.provision(data);
      console.log(JSON.stringify({ synced: true, gate_id: config.gate_id, key_count: data.keyring.length, revoked_count: data.revoked.length }));
    } else if (command === "scan") {
      const token = opts.qr ?? fs.readFileSync(0, "utf8").trim();
      console.log(JSON.stringify(gate.scan(token)));
    } else if (command === "scan-online") {
      const token = opts.qr ?? fs.readFileSync(0, "utf8").trim();
      const data = await requestJson(`${config.api_url}/api/v1/gates/devices/${encodeURIComponent(config.gate_id)}/verify`, config, "POST", { qr_jwt: token, gate_id: config.gate_id });
      console.log(JSON.stringify(data));
    } else if (command === "sync") {
      const items = gate.pendingSync();
      const data = await requestJson(`${config.api_url}/api/v1/gates/devices/${encodeURIComponent(config.gate_id)}/sync`, config, "POST", { events: items });
      if (data.processed_event_ids?.length) gate.acceptSync(data.processed_event_ids);
      const bootstrapUrl = `${config.api_url}/api/v1/gates/devices/${encodeURIComponent(config.gate_id)}/bootstrap?since=${encodeURIComponent(gate.setting("revoked_cursor") ?? new Date(0).toISOString())}`;
      gate.provision(await requestJson(bootstrapUrl, config));
      console.log(JSON.stringify(data));
    } else if (command === "pair") {
      const gateId = opts["gate-id"] ?? config.gate_id;
      const pairingCode = opts.code;
      if (!gateId || !pairingCode || !config.api_url) throw new Error("Usage: node gate.mjs pair --api=http://localhost:4000 --gate-id=gate-a --code=123456 --config=gate-config.json");
      const keys = crypto.generateKeyPairSync("ed25519");
      const privatePem = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
      const publicPem = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
      const response = await fetch(`${config.api_url}/api/v1/gates/devices/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pairing_code: pairingCode, public_key: publicPem, firmware_version: config.firmware_version ?? "smartqr-gate-node/2" }), signal: AbortSignal.timeout(10000) });
      const paired = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(paired.message ?? "Pairing failed");
      Object.assign(config, { gate_id: gateId, show_id: paired.show_id, device_token: paired.device_token, device_nonce: paired.device_nonce, device_private_key: privatePem, request_counter: 0, paired_at: new Date().toISOString() });
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
      console.log(JSON.stringify({ paired: true, gate_id: gateId, show_id: paired.show_id, private_key_saved_on_device: true }));
    } else if (command === "heartbeat") {
      const response = await requestJson(`${config.api_url}/api/v1/gates/devices/${encodeURIComponent(config.gate_id)}/heartbeat`, config, "POST", { device_time: new Date().toISOString(), firmware_version: config.firmware_version ?? "smartqr-gate-node/2", mode: "online" });
      config.device_nonce = response.device_nonce;
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
      console.log(JSON.stringify(response));
    } else {
      throw new Error("Usage: node gate.mjs <pair|bootstrap|heartbeat|scan|scan-online|sync> --config=gate-config.json [--qr=<payload.signature>]");
    }
  } finally { gate.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
