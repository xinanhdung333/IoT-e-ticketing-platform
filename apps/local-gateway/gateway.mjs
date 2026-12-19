#!/usr/bin/env node
// SmartQR Laptop Gateway
//   node gateway.mjs init        -> tạo gateway-config.json với khóa ngẫu nhiên
//   node gateway.mjs start       -> chạy API LAN cho các cổng ESP32 + đồng bộ server online
//   node gateway.mjs sync        -> đồng bộ 1 lần rồi thoát
//   node gateway.mjs demo-seed   -> tạo show + vé giả để demo khi không có server online
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GatewayStore } from "./core.mjs";
import { SyncWorker } from "./sync.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 16 * 1024;

export function loadConfig(file) {
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  const base = path.dirname(path.resolve(file));
  return {
    // Listen on all interfaces; Windows Firewall should limit access to Ethernet LAN.
    listen_host: "0.0.0.0",
    port: 2411,
    push_interval_seconds: 10,
    pull_interval_seconds: 30,
    // LAN dashboard is same-origin. Add explicit LAN origins only for the separate scanner UI.
    cors_origins: ["http://localhost:3100", "http://127.0.0.1:3100", "http://localhost:3000", "http://127.0.0.1:3000"],
    ...config,
    db_path: config.db_path === ":memory:" ? ":memory:" : path.resolve(base, config.db_path ?? "./data/gateway.sqlite"),
    gates: Array.isArray(config.gates) ? config.gates : []
  };
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ""));
  const right = Buffer.from(String(b ?? ""));
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function createGatewayServer(store, sync, config, log = console, { configPath } = {}) {
  const dashboard = fs.readFileSync(path.join(HERE, "public", "index.html"));
  let scanSession = { active: false, started_at: null, ended_at: null };
  const gateStatus = new Map(store.gates().map(gate => [gate.gate_id, Boolean(gate.last_seen && Date.now() - Date.parse(gate.last_seen) < 30_000)]));
  function markGateOnline(gateId) {
    if (gateStatus.get(gateId) !== true) log.info(`[device] ${gateId} online`);
    gateStatus.set(gateId, true);
  }
  const gateMonitor = setInterval(() => {
    const now = Date.now();
    for (const gate of store.gates()) {
      const online = Boolean(gate.last_seen && now - Date.parse(gate.last_seen) < 30_000);
      if (gateStatus.get(gate.gate_id) === true && !online) log.warn(`[device] ${gate.gate_id} offline; last seen ${gate.last_seen}`);
      gateStatus.set(gate.gate_id, online);
    }
  }, 5_000);
  gateMonitor.unref();

  function send(res, status, body, headers = {}) {
    const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, { "content-type": typeof body === "object" && !Buffer.isBuffer(body) ? "application/json; charset=utf-8" : "text/html; charset=utf-8", "cache-control": "no-store", ...headers });
    res.end(payload);
  }

  function cors(req, res) {
    const origin = req.headers.origin;
    if (origin && (config.cors_origins.includes("*") || config.cors_origins.includes(origin))) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "origin");
      res.setHeader("access-control-allow-headers", "content-type, x-gate-key, x-admin-key");
      res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    }
  }

  async function readJson(req) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw Object.assign(new Error("Body too large"), { status: 413 });
      chunks.push(chunk);
    }
    if (!chunks.length) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { throw Object.assign(new Error("Invalid JSON"), { status: 400 }); }
  }

  const isAdmin = req => safeEqual(req.headers["x-admin-key"], config.admin_key);
  const gateFor = (req, gateId) => config.gates.find(gate => gate.id === gateId && safeEqual(req.headers["x-gate-key"], gate.key));

  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://gateway.local");
    const ip = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    cors(req, res);
    try {
      if (req.method === "OPTIONS") return send(res, 204, "");
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return send(res, 200, dashboard);

      // Public, no personal data: gates use it as a heartbeat / to show Online-Offline on the OLED.
      if (req.method === "GET" && url.pathname === "/api/health") {
        const gateId = url.searchParams.get("gate_id");
        if (gateId && gateFor(req, gateId)) { store.touchGate(gateId, ip); markGateOnline(gateId); }
        const stats = store.stats();
        return send(res, 200, {
          status: "ok",
          scan_active: scanSession.active,
          gateway_time: new Date().toISOString(),
          server_online: sync.online,
          mode: stats.mode,
          show_id: stats.show_id,
          show_name: stats.show_name,
          ready: stats.keys > 0 || stats.api_codes_total > 0,
          tickets_total: stats.tickets_total,
          tickets_used: stats.tickets_used,
          pending_sync: stats.pending_sync
        });
      }

      // The hot path for ESP32 gates. All checks hit the local SQLite file only.
      if (req.method === "POST" && url.pathname === "/api/scan") {
        const body = await readJson(req);
        const gateId = String(body.gate_id ?? "").trim();
        const qr = String(body.qr ?? body.qr_jwt ?? body.ticket_code ?? "").trim();
        if (!gateId || !qr) return send(res, 400, { valid: false, code: "bad_request", message: "Cần gate_id và qr" });
        if (!gateFor(req, gateId) && !isAdmin(req)) return send(res, 401, { valid: false, code: "gate_unauthorized", message: "Sai X-Gate-Key hoặc cổng chưa khai báo", oled: ["SAI KHOA CONG", gateId.slice(0, 20)] });
        if (!scanSession.active) return send(res, 423, { valid: false, code: "scan_closed", message: "Ca quét đang đóng. Hãy bắt đầu ca quét trên dashboard trước." });
        store.touchGate(gateId, ip);
        markGateOnline(gateId);
        let result = store.check(qr, gateId, { consume: true });
        if (result.code === "not_in_list" && await sync.refreshTicketsIfStale()) {
          // Ticket sold after our last pull: we just refreshed, so check again (the failed attempt stays in the log).
          result = scanSession.active
            ? store.check(qr, gateId, { consume: true })
            : { valid: false, code: "scan_closed", message: "Ca quét đã kết thúc.", oled: ["CA QUET DONG", "THU LAI VE"], ms: result.ms };
        }
        log.info(`[scan] ${gateId} ${result.valid ? "OK " : "NO "} ${result.code} ${result.tid ?? ""} ${result.ms.toFixed(1)}ms`);
        return send(res, 200, result);
      }

      // Everything below is for the operator dashboard on the laptop.
      if (url.pathname.startsWith("/api/") && !isAdmin(req)) return send(res, 401, { error: "admin_key_required", message: "Cần X-Admin-Key" });

      if (req.method === "POST" && url.pathname === "/api/scan-session") {
        const body = await readJson(req);
        const action = String(body.action ?? "");
        if (action === "start") {
          scanSession = { active: true, started_at: new Date().toISOString(), ended_at: null };
        } else if (action === "stop") {
          scanSession = { ...scanSession, active: false, ended_at: new Date().toISOString() };
        } else {
          return send(res, 400, { error: "invalid_action", message: "action phải là start hoặc stop" });
        }
        log.info(`[scan-session] ${scanSession.active ? "started" : "stopped"} ${scanSession.active ? scanSession.started_at : scanSession.ended_at}`);
        return send(res, 200, scanSession);
      }

      if (req.method === "GET" && url.pathname === "/api/stats") return send(res, 200, { ...store.stats(), scan_session: scanSession, server_gate_id: config.server_gate_id, server_online: sync.online, sync_enabled: sync.enabled, api_link_enabled: sync.apiEnabled, gates_configured: config.gates.map(gate => ({ id: gate.id, name: gate.name ?? gate.id, ip: gate.ip ?? null })) });
      if (req.method === "GET" && url.pathname === "/api/gates") return send(res, 200, store.gates());
      if (req.method === "GET" && url.pathname === "/api/devices") {
        const seen = new Map(store.gates().map(gate => [gate.gate_id, gate]));
        return send(res, 200, config.gates.map(gate => ({ gate_id: gate.id, name: gate.name ?? gate.id, configured: true, ...(seen.get(gate.id) ?? {}) })));
      }
      if (req.method === "GET" && url.pathname === "/api/system") {
        const interfaces = Object.entries(os.networkInterfaces()).flatMap(([name, items]) => (items ?? []).filter(item => !item.internal).map(item => ({ name, address: item.address, family: item.family, mac: item.mac, netmask: item.netmask, cidr: item.cidr })));
        return send(res, 200, { hostname: os.hostname(), platform: `${os.type()} ${os.release()}`, uptime_seconds: os.uptime(), server_time: new Date().toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, interfaces, gateway_port: config.port, api_url: config.api_url ?? null, server_gate_id: config.server_gate_id ?? null, server_online: sync.online, sync_enabled: sync.enabled });
      }
      if (req.method === "GET" && url.pathname === "/api/system-logs") return send(res, 200, store.systemLogs({ limit: url.searchParams.get("limit"), beforeId: url.searchParams.get("before_id") }));
      if (req.method === "GET" && url.pathname === "/api/scans") return send(res, 200, store.recentScans({ gate: url.searchParams.get("gate") ?? "", limit: url.searchParams.get("limit"), beforeId: url.searchParams.get("before_id") }));
      if (req.method === "GET" && url.pathname === "/api/tickets") return send(res, 200, store.searchTickets({ q: url.searchParams.get("q") ?? "", status: url.searchParams.get("status") ?? "", limit: url.searchParams.get("limit") }));
      if (req.method === "POST" && url.pathname === "/api/lookup") {
        const body = await readJson(req);
        if (body.tid) return send(res, 200, { ticket: store.ticket(String(body.tid)) ?? null });
        return send(res, 200, store.check(String(body.qr ?? ""), "lookup", { consume: false }));
      }
      // Link the gateway to the online server from a UI (dashboard / simulator) instead of editing the JSON file.
      if (req.method === "POST" && url.pathname === "/api/server-link") {
        const body = await readJson(req);
        const token = String(body.device_token ?? "").trim();
        const serverGateId = String(body.server_gate_id ?? "").trim();
        const apiUrl = String(body.api_url ?? config.api_url ?? "").trim().replace(/\/$/, "");
        if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) return send(res, 400, { error: "invalid_token", message: "Device token không hợp lệ (copy nguyên chuỗi trên trang Admin)" });
        if (!/^[a-zA-Z0-9_-]{2,64}$/.test(serverGateId)) return send(res, 400, { error: "invalid_gate", message: "Gate ID phải trùng tên cổng đã gán trên trang Admin" });
        if (!/^https?:\/\/[^\s]+$/.test(apiUrl)) return send(res, 400, { error: "invalid_api_url", message: "Địa chỉ server không hợp lệ" });
        const switching = store.get("mode") === "demo" || store.get("server_gate_id") !== serverGateId;
        if (switching) store.clearForServerLink();
        store.set("server_gate_id", serverGateId);
        sync.stop();
        Object.assign(config, { device_token: token, server_gate_id: serverGateId, api_url: apiUrl });
        if (configPath) {
          const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
          Object.assign(raw, { device_token: token, server_gate_id: serverGateId, api_url: apiUrl });
          fs.writeFileSync(configPath, JSON.stringify(raw, null, 2) + "\n");
        }
        await sync.refresh();
        sync.start();
        const stats = store.stats();
        log.info(`[link] gateway liên kết server ${apiUrl} với cổng ${serverGateId}: ${sync.online ? `OK - show "${stats.show_name}"` : stats.last_sync_error}`);
        return send(res, sync.online ? 200 : 502, {
          ok: sync.online, server_online: sync.online, server_gate_id: serverGateId,
          show_id: stats.show_id, show_name: stats.show_name, show_location: stats.show_location, show_start_at: stats.show_start_at,
          tickets_total: stats.tickets_total, tickets_used: stats.tickets_used, keys: stats.keys,
          message: sync.online ? `Cổng "${serverGateId}" thuộc show "${stats.show_name ?? stats.show_id}" - đã đồng bộ ${stats.tickets_total} vé (${stats.tickets_used} đã vào), ${stats.keys} khóa ký vé` : explainSyncError(stats.last_sync_error, apiUrl)
        });
      }

      // API-rental codes (SmartQR API: Smart Pass, coupons, monthly passes) with a ticket:verify key.
      if (req.method === "POST" && url.pathname === "/api/api-link") {
        const body = await readJson(req);
        const apiKey = String(body.api_key ?? "").trim();
        const apiUrl = String(body.api_url ?? config.api_url ?? "").trim().replace(/\/$/, "");
        if (apiKey && !/^[A-Za-z0-9_]{20,200}$/.test(apiKey)) return send(res, 400, { error: "invalid_api_key", message: "API key không hợp lệ (copy nguyên chuỗi sq_live_... hoặc sq_test_...)" });
        if (!/^https?:\/\/[^\s]+$/.test(apiUrl)) return send(res, 400, { error: "invalid_api_url", message: "Địa chỉ server không hợp lệ" });
        if (apiKey !== (config.api_key ?? "")) store.clearExternal();
        sync.stop();
        Object.assign(config, { api_key: apiKey || undefined, api_url: apiUrl });
        if (configPath) {
          const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
          Object.assign(raw, { api_key: apiKey || undefined, api_url: apiUrl });
          fs.writeFileSync(configPath, JSON.stringify(raw, null, 2) + "\n");
        }
        await sync.refresh();
        sync.start();
        const stats = store.stats();
        if (!apiKey) return send(res, 200, { ok: true, message: "Đã tắt nhận mã thuê API" });
        log.info(`[api-link] ${sync.online ? `OK - ${stats.api_codes_total} mã của ${stats.api_tenant_id}` : stats.last_sync_error}`);
        return send(res, sync.online ? 200 : 502, {
          ok: sync.online, api_tenant_id: stats.api_tenant_id, api_codes_total: stats.api_codes_total,
          message: sync.online ? `Đã tải ${stats.api_codes_total} mã thuê API - cổng LAN quét được cả khi mất mạng` : explainSyncError(stats.last_sync_error, apiUrl)
        });
      }

      if (req.method === "POST" && url.pathname === "/api/sync") return send(res, 200, { ...(await sync.runOnce()), server_online: sync.online });
      if (req.method === "GET" && url.pathname === "/api/demo/tickets") {
        if (store.get("mode") !== "demo") return send(res, 404, { error: "not_demo", message: "Chỉ có ở chế độ demo-seed" });
        const file = path.join(path.dirname(config.db_path), "demo-tickets.json");
        const tokens = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
        return send(res, 200, tokens.map(item => ({ ...item, used: Boolean(store.ticket(item.tid)?.is_used) })));
      }
      return send(res, 404, { error: "not_found" });
    } catch (error) {
      log.error(`[http] ${error.message}`);
      return send(res, error.status ?? 500, { valid: false, code: "gateway_error", message: error.status ? error.message : "Lỗi gateway" });
    }
  });
}

function explainSyncError(error, apiUrl) {
  const text = String(error ?? "");
  if (/fetch failed|ECONNREFUSED|timeout|aborted/i.test(text)) return `Không kết nối được server API ${apiUrl} - kiểm tra API (cổng 4000) đang chạy.`;
  if (/^401/.test(text)) return "Server từ chối: device token sai, đã bị thu hồi, hoặc Gate ID không khớp tên cổng đã gán trên Admin.";
  if (/^404/.test(text)) return "Server chưa có API cho gateway - khởi động lại API để nạp code mới.";
  return `Server báo lỗi: ${text}`;
}

// ---------------- commands ----------------
function randomKey(bytes = 18) { return crypto.randomBytes(bytes).toString("base64url"); }

export function lanAddresses(interfaces = os.networkInterfaces()) {
  const entries = Object.entries(interfaces).flatMap(([name, items]) => (items ?? [])
    .filter(item => item && item.family === "IPv4" && !item.internal)
    .map(item => ({ name, address: item.address })));
  // Prefer the wired Ethernet adapter for LAN-connected ESP32 gates. Keep all
  // other addresses listed after it for users connecting over another network.
  const preferred = entries.filter(({ name }) => /ethernet/i.test(name) && !/vmware|virtual|vethernet/i.test(name));
  const selected = preferred.length ? [...preferred, ...entries.filter(entry => !preferred.includes(entry))] : entries;
  return [...new Set(selected.map(({ address }) => address))];
}

function cmdInit(configPath) {
  if (fs.existsSync(configPath)) { console.log(`Đã có ${configPath} - không ghi đè.`); return; }
  const example = JSON.parse(fs.readFileSync(path.join(HERE, "gateway-config.example.json"), "utf8"));
  example.admin_key = randomKey();
  example.gates = example.gates.map(gate => ({ ...gate, key: randomKey(12) }));
  fs.writeFileSync(configPath, JSON.stringify(example, null, 2));
  console.log(`Đã tạo ${configPath}`);
  console.log(`  admin_key (mở dashboard): ${example.admin_key}`);
  for (const gate of example.gates) console.log(`  ${gate.id} X-Gate-Key: ${gate.key}`);
  console.log("Chạy demo: không cần làm gì thêm. Chạy thật: dán device_token của cổng 'lan-gateway' (cấp trong trang Admin) vào file config.");
}

function cmdDemoSeed(config, count = 20) {
  const store = new GatewayStore(config.db_path);
  const pair = crypto.generateKeyPairSync("ed25519");
  const showId = "demo-show";
  const kid = `evt-${showId}-1`;
  const now = Math.floor(Date.now() / 1000);
  const names = ["Nguyễn Văn An", "Trần Thị Bình", "Lê Hoàng Cường", "Phạm Thu Dung", "Hoàng Minh Đức", "Vũ Ngọc Hà", "Đặng Quốc Huy", "Bùi Lan Hương", "Đỗ Gia Khánh", "Ngô Mai Linh"];
  store.resetShowData();
  store.set("mode", "demo");
  store.applyBootstrap({ show_id: showId, show: { name: "Show demo SmartQR", location: "Sân demo", start_at: new Date().toISOString() }, server_time: new Date().toISOString(), max_offline_minutes: 1440, keyring: [{ kid, publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(), status: "ACTIVE" }], revoked: [] });
  const tickets = [];
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const tid = crypto.randomBytes(16).toString("base64url");
    const tier = i % 5 === 0 ? "vip" : "general";
    const bytes = Buffer.from(JSON.stringify({ v: 1, kid, tid, eid: showId, tier, nbf: now - 60, exp: now + 7 * 86400 }));
    const token = `${bytes.toString("base64url")}.${crypto.sign(null, Buffer.concat([Buffer.from("TICKET-v1|"), bytes]), pair.privateKey).toString("base64url")}`;
    const buyer = names[i % names.length];
    tickets.push({ tid, tier, buyer_name: buyer, qr: token });
    rows.push({ tid, kid, format: "ed25519", tier, status: "issued", is_used: false, buyer_name: buyer, order_id: `demo-order-${Math.floor(i / 2) + 1}` });
  }
  store.applyTickets(rows);
  // One extra validly-signed ticket that is NOT in the sold list, to demo "không có trong danh sách".
  const ghostBytes = Buffer.from(JSON.stringify({ v: 1, kid, tid: "ghost-ticket", eid: showId, tier: "general", nbf: now - 60, exp: now + 86400 }));
  const ghost = `${ghostBytes.toString("base64url")}.${crypto.sign(null, Buffer.concat([Buffer.from("TICKET-v1|"), ghostBytes]), pair.privateKey).toString("base64url")}`;
  tickets.push({ tid: "ghost-ticket", tier: "general", buyer_name: "(vé không có trong danh sách)", qr: ghost });
  fs.writeFileSync(path.join(path.dirname(config.db_path), "demo-tickets.json"), JSON.stringify(tickets, null, 2));
  store.close();
  console.log(`Đã tạo show demo với ${count} vé (+1 vé ngoài danh sách). Mã QR nằm trong ${path.join(path.dirname(config.db_path), "demo-tickets.json")}`);
  console.log("Chế độ demo KHÔNG đồng bộ lên server online. Xóa thư mục data/ để quay về chế độ thật.");
}

async function main(argv) {
  const command = argv[0] ?? "start";
  const configArg = argv.find(arg => arg.startsWith("--config="));
  const configPath = path.resolve(configArg ? configArg.slice(9) : path.join(HERE, "gateway-config.json"));
  if (command === "init") return cmdInit(configPath);
  if (!fs.existsSync(configPath)) {
    // First run: create the config (random keys) instead of failing, then carry on.
    console.log("Chưa có file cấu hình - tạo mới:");
    cmdInit(configPath);
    console.log("");
  }
  const config = loadConfig(configPath);
  if (command === "demo-seed") return cmdDemoSeed(config, Number(argv.find(arg => /^\d+$/.test(arg)) ?? 20));

  const store = new GatewayStore(config.db_path);
  const persistentLog = Object.fromEntries(["info", "warn", "error"].map(level => [level, (...args) => {
    const message = args.map(value => value instanceof Error ? value.stack ?? value.message : typeof value === "string" ? value : JSON.stringify(value)).join(" ");
    try { store.appendSystemLog(level, message); } catch {}
    console[level](...args);
  }]));
  const sync = new SyncWorker(store, config, persistentLog);
  if (command === "sync") { console.log(await sync.runOnce()); store.close(); return; }
  if (command !== "start") throw new Error(`Lệnh không hợp lệ: ${command}`);
  if (!config.admin_key || config.gates.some(gate => !gate.key)) throw new Error("Thiếu admin_key hoặc key của cổng trong config. Chạy lại: node gateway.mjs init (với file mới)");

  const server = createGatewayServer(store, sync, config, persistentLog, { configPath });
  server.listen(config.port, config.listen_host, () => {
    console.log(`SmartQR Laptop Gateway đang chạy cổng ${config.port}`);
    console.log(`  Dashboard: http://localhost:${config.port}`);
    const addresses = lanAddresses();
    for (const address of addresses) console.log(`  Dashboard trong LAN: http://${address}:${config.port}`);
    if (addresses.length) console.log(`  ESP32 API (chọn IP cùng mạng Wi-Fi với ESP32): POST http://${addresses[0]}:${config.port}/api/scan`);
    else console.log(`  ESP32 API: POST http://<IP-LAN-laptop>:${config.port}/api/scan`);
    console.log(`  Chế độ: ${store.get("mode") === "demo" ? "DEMO (không đồng bộ)" : sync.enabled ? `đồng bộ với ${config.api_url}` : "chưa có device_token - chỉ chạy offline"}`);
  });
  sync.start();
  const shutdown = () => { sync.stop(); server.close(); store.close(); process.exit(0); };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
