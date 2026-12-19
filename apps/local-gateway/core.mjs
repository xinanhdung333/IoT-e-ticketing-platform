// SmartQR Laptop Gateway - offline ticket store and verification.
// Everything here is synchronous SQLite, so one scan is checked and marked "used"
// in a single step: two gates can never both accept the same ticket.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const DOMAIN = Buffer.from("TICKET-v1|");
// API-rental codes (SmartQR API): fixed codes (typ "xqr") and Smart Pass rotating codes (typ "xqd", 30 s steps).
const EXT_DOMAIN = Buffer.from("SQR-EXT-v1|");
const STEP_SECONDS = 30;
const CLOCK_SKEW_SECONDS = 300;

export const REASONS = {
  offline_window_exceeded: { vi: "Offline allowance expired; reconnect the gateway", oled: "HET HAN OFFLINE" },
  accepted: { vi: "Hợp lệ - mời vào", oled: "MOI VAO" },
  invalid_format: { vi: "Mã QR không đúng định dạng vé", oled: "QR KHONG HOP LE" },
  legacy_ticket: { vi: "Vé định dạng cũ - hãy quét online", oled: "VE CU - QUET ONLINE" },
  unknown_key: { vi: "Không có khóa của show này (chưa đồng bộ?)", oled: "CHUA CO KHOA SHOW" },
  bad_signature: { vi: "Chữ ký vé không hợp lệ (vé giả)", oled: "VE GIA" },
  wrong_event: { vi: "Vé không thuộc show này", oled: "SAI SU KIEN" },
  not_yet_valid: { vi: "Vé chưa đến giờ hiệu lực", oled: "CHUA DEN GIO" },
  expired: { vi: "Vé đã hết hạn", oled: "VE HET HAN" },
  revoked: { vi: "Vé đã bị thu hồi", oled: "VE BI THU HOI" },
  not_in_list: { vi: "Vé không có trong danh sách đã bán", oled: "KHONG CO TRONG DS" },
  already_used: { vi: "Vé đã được sử dụng", oled: "VE DA SU DUNG" },
  gate_not_allowed: { vi: "Mã không được dùng ở cổng này", oled: "SAI CONG" },
  dynamic_required: { vi: "Thẻ động: hãy quét mã đang hiện trên trang thẻ", oled: "QUET MA DONG" },
  stale_code: { vi: "Mã thẻ đã cũ (ảnh chụp màn hình?)", oled: "MA CU - CHUP MH?" },
  step_used: { vi: "Mã thẻ vừa được quét - chờ mã mới", oled: "CHO MA MOI" },
  no_uses_left: { vi: "Mã đã hết lượt sử dụng", oled: "HET LUOT" },
  rental_expired: { vi: "Gói thuê API của đơn vị đã hết hạn", oled: "GOI THUE HET HAN" }
};

export class GatewayStore {
  constructor(dbPath) {
    if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS signing_keys (kid TEXT PRIMARY KEY, public_key TEXT NOT NULL, status TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tickets (
        tid TEXT PRIMARY KEY, kid TEXT, format TEXT, tier TEXT, status TEXT,
        is_used INTEGER NOT NULL DEFAULT 0, used_at TEXT, used_gate TEXT,
        buyer_name TEXT, order_id TEXT, expires_at TEXT, server_updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS revoked (tid TEXT PRIMARY KEY, revoked_at TEXT);
      CREATE TABLE IF NOT EXISTS scans (
        id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL,
        gate_id TEXT NOT NULL, tid TEXT, qr_token TEXT, result TEXT NOT NULL, reason TEXT NOT NULL,
        scanned_at TEXT NOT NULL, synced INTEGER NOT NULL DEFAULT 0, server_result TEXT
      );
      CREATE INDEX IF NOT EXISTS scans_pending ON scans (synced, id);
      CREATE INDEX IF NOT EXISTS scans_gate ON scans (gate_id, id);
      CREATE TABLE IF NOT EXISTS gates (gate_id TEXT PRIMARY KEY, ip TEXT, last_seen TEXT, ok_count INTEGER NOT NULL DEFAULT 0, fail_count INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS system_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, level TEXT NOT NULL, message TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS system_logs_created ON system_logs (id DESC);
      CREATE TABLE IF NOT EXISTS ext_keys (tenant_id TEXT PRIMARY KEY, kid TEXT NOT NULL, public_key TEXT NOT NULL, is_test INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS ext_codes (
        tid TEXT PRIMARY KEY, qr_id TEXT, max_uses INTEGER NOT NULL, use_count INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT, not_before TEXT, allowed_gates TEXT, revoked INTEGER NOT NULL DEFAULT 0, holder TEXT,
        dynamic INTEGER NOT NULL DEFAULT 0, last_step INTEGER, valid_for INTEGER, first_used_at TEXT,
        used_at TEXT, used_gate TEXT, updated_at TEXT
      );
    `);
    // Older databases: scans gained a kind ("show" | "ext") and the dynamic step.
    const columns = this.db.prepare("PRAGMA table_info(scans)").all().map((c) => c.name);
    if (!columns.includes("kind")) this.db.exec("ALTER TABLE scans ADD COLUMN kind TEXT NOT NULL DEFAULT 'show'");
    if (!columns.includes("step")) this.db.exec("ALTER TABLE scans ADD COLUMN step INTEGER");
  }

  close() { this.db.close(); }

  get(key) { return this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null; }
  set(key, value) { this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value == null ? null : String(value)); }

  transaction(work) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = work(); this.db.exec("COMMIT"); return result; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  // ---- data coming from the online server ----
  applyBootstrap(data) {
    this.transaction(() => {
      if (this.get("show_id") && this.get("show_id") !== data.show_id) this.resetShowData();
      this.set("show_id", data.show_id);
      this.set("show_name", data.show?.name ?? null);
      this.set("show_location", data.show?.location ?? null);
      this.set("show_banner_url", data.show?.banner_url ?? null);
      this.set("show_start_at", data.show?.start_at ?? null);
      this.set("max_offline_minutes", data.max_offline_minutes);
      this.set("last_bootstrap_at", new Date().toISOString());
      this.set("server_time", data.server_time);
      this.set("last_online_at", new Date().toISOString());
      this.db.exec("DELETE FROM signing_keys");
      const insertKey = this.db.prepare("INSERT INTO signing_keys (kid, public_key, status) VALUES (?, ?, ?)");
      for (const key of data.keyring ?? []) insertKey.run(key.kid, key.publicKey, key.status ?? "ACTIVE");
      const insertRevoked = this.db.prepare("INSERT OR IGNORE INTO revoked (tid, revoked_at) VALUES (?, ?)");
      for (const item of data.revoked ?? []) insertRevoked.run(item.tid, item.revoked_at);
    });
  }

  applyTickets(rows) {
    // Local "used" always wins: a scan that is still waiting to be pushed must not be undone.
    const upsert = this.db.prepare(`
      INSERT INTO tickets (tid, kid, format, tier, status, is_used, used_at, used_gate, buyer_name, order_id, expires_at, server_updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tid) DO UPDATE SET
        kid = excluded.kid, format = excluded.format, tier = excluded.tier, status = excluded.status,
        buyer_name = excluded.buyer_name, order_id = excluded.order_id, expires_at = excluded.expires_at,
        server_updated_at = excluded.server_updated_at,
        is_used = MAX(tickets.is_used, excluded.is_used),
        used_at = COALESCE(tickets.used_at, excluded.used_at),
        used_gate = COALESCE(tickets.used_gate, excluded.used_gate)`);
    this.transaction(() => {
      for (const t of rows) {
        upsert.run(t.tid, t.kid ?? null, t.format ?? null, t.tier ?? "general", t.status ?? "issued", t.is_used ? 1 : 0,
          t.used_at ?? null, t.is_used ? "online" : null, t.buyer_name ?? null, t.order_id ?? null, t.expires_at ?? null, t.updated_at ?? null);
      }
    });
  }

  /** API-rental codes from the server: the tenant's public key and its codes (delta by updated_at). */
  applyExternal(data) {
    const upsert = this.db.prepare(`
      INSERT INTO ext_codes (tid, qr_id, max_uses, use_count, expires_at, not_before, allowed_gates, revoked, holder, dynamic, last_step, valid_for, first_used_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tid) DO UPDATE SET
        qr_id = excluded.qr_id, max_uses = excluded.max_uses, not_before = excluded.not_before, allowed_gates = excluded.allowed_gates,
        revoked = excluded.revoked, holder = excluded.holder, dynamic = excluded.dynamic, valid_for = excluded.valid_for, updated_at = excluded.updated_at,
        -- local uses not pushed yet must not be undone; the server wins once it knows more
        use_count = MAX(ext_codes.use_count, excluded.use_count),
        last_step = MAX(COALESCE(ext_codes.last_step, -1), COALESCE(excluded.last_step, -1)),
        first_used_at = COALESCE(ext_codes.first_used_at, excluded.first_used_at),
        -- a window started here (not synced yet) keeps its local end; otherwise the server value (it may have been extended)
        expires_at = CASE WHEN ext_codes.first_used_at IS NOT NULL AND excluded.first_used_at IS NULL THEN ext_codes.expires_at ELSE excluded.expires_at END`);
    this.transaction(() => {
      const current = this.db.prepare("SELECT tenant_id FROM ext_keys").get();
      if (current && current.tenant_id !== data.tenant_id) this.db.exec("DELETE FROM ext_codes; DELETE FROM ext_keys;");
      this.db.prepare("INSERT INTO ext_keys (tenant_id, kid, public_key, is_test) VALUES (?, ?, ?, ?) ON CONFLICT(tenant_id) DO UPDATE SET kid = excluded.kid, public_key = excluded.public_key, is_test = excluded.is_test")
        .run(data.tenant_id, data.kid, data.public_key, data.is_test ? 1 : 0);
      if ("rental_active_until" in data) this.set("api_rental_active_until", data.rental_active_until ?? null);
      for (const c of data.codes ?? []) {
        upsert.run(c.tid, c.qr_id ?? null, c.max_uses, c.use_count ?? 0, c.expires_at ?? null, c.not_before ?? null, JSON.stringify(c.allowed_gate_ids ?? []),
          c.revoked ? 1 : 0, c.holder_name ?? null, c.dynamic ? 1 : 0, c.last_step ?? null, c.valid_for_seconds ?? null, c.first_used_at ?? null, c.updated_at ?? null);
      }
    });
  }

  extCode(tid) { return this.db.prepare("SELECT * FROM ext_codes WHERE tid = ?").get(tid); }

  clearExternal() { this.db.exec("DELETE FROM ext_codes; DELETE FROM ext_keys;"); this.set("ext_since", null); this.set("api_rental_active_until", null); }

  // Leaving demo mode (or switching server gate): drop demo tickets and scans so nothing fake is pushed upstream.
  clearForServerLink() {
    this.transaction(() => {
      this.resetShowData();
      this.db.exec("DELETE FROM scans; DELETE FROM gates;");
      for (const key of ["mode", "show_id", "show_name", "show_location", "show_banner_url", "show_start_at", "last_bootstrap_at", "last_tickets_pull_at", "last_push_at", "last_sync_error"]) this.set(key, null);
    });
  }

  resetShowData() {
    this.db.exec("DELETE FROM signing_keys; DELETE FROM tickets; DELETE FROM revoked;");
    for (const key of ["tickets_since", "revoked_since"]) this.set(key, null);
  }

  // ---- the scan itself ----
  check(qrRaw, gateId, { consume = true, now = new Date() } = {}) {
    const started = process.hrtime.bigint();
    const qr = String(qrRaw ?? "").trim();
    const decision = this.decide(qr, now, gateId);
    let result = decision;
    if (decision.ok && consume && decision.ext) {
      result = this.consumeExternal(decision, gateId, now);
    } else if (decision.ok && consume) {
      const usedAt = now.toISOString();
      const marked = this.db.prepare("UPDATE tickets SET is_used = 1, used_at = ?, used_gate = ? WHERE tid = ? AND is_used = 0").run(usedAt, gateId, decision.tid);
      if (!marked.changes) {
        const row = this.ticket(decision.tid);
        result = { ...decision, ok: false, code: "already_used", used_at: row?.used_at, used_gate: row?.used_gate };
      }
    } else if (decision.ok && !consume) {
      result = { ...decision, code: "accepted" };
    }
    const code = result.ok ? "accepted" : result.code;
    if (consume) this.recordScan(gateId, result, qr, now, code, decision.ext ? "ext" : "show", decision.step ?? null);
    const reason = REASONS[code] ?? { vi: code, oled: code.toUpperCase() };
    return {
      valid: result.ok,
      code,
      message: code === "already_used" && result.used_at ? `${reason.vi} lúc ${formatTime(result.used_at)} tại ${result.used_gate}` : reason.vi,
      oled: result.ok ? [reason.oled, asciiName(result.buyer_name) || (result.tier ?? "").toUpperCase()] : [reason.oled, code === "already_used" ? `${result.used_gate ?? ""} ${formatTime(result.used_at)}`.trim() : ""],
      tid: result.tid ?? null,
      tier: result.tier ?? null,
      buyer_name: result.buyer_name ?? null,
      ...(decision.ext ? { type: "external_qr", remaining_uses: result.remaining_uses ?? null } : {}),
      gate_id: gateId,
      offline_store: true,
      ms: Number(process.hrtime.bigint() - started) / 1e6
    };
  }

  decide(qr, now, gateId = "") {
    const parts = qr.split(".");
    if (parts.length === 3) return { ok: false, code: "legacy_ticket" };
    if (qr.length > 512 || parts.length !== 2 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) return { ok: false, code: "invalid_format" };
    let payload;
    try {
      const bytes = Buffer.from(parts[0], "base64url");
      const signature = Buffer.from(parts[1], "base64url");
      if (signature.length !== 64) return { ok: false, code: "invalid_format" };
      const untrusted = JSON.parse(bytes.toString("utf8"));
      if (untrusted.typ === "xqr" || untrusted.typ === "xqd") return this.decideExternal(untrusted, bytes, signature, now, gateId);
      const key = this.db.prepare("SELECT public_key, status FROM signing_keys WHERE kid = ?").get(String(untrusted.kid ?? ""));
      if (!key || key.status === "REVOKED") return { ok: false, code: "unknown_key" };
      if (!crypto.verify(null, Buffer.concat([DOMAIN, bytes]), key.public_key, signature)) return { ok: false, code: "bad_signature" };
      payload = untrusted;
    } catch {
      return { ok: false, code: "invalid_format" };
    }
    const base = { tid: payload.tid, tier: payload.tier };
    if (payload.v !== 1 || payload.eid !== this.get("show_id") || !payload.tid) return { ...base, ok: false, code: "wrong_event" };
    const seconds = Math.floor(now.getTime() / 1000);
    if (payload.nbf - CLOCK_SKEW_SECONDS > seconds) return { ...base, ok: false, code: "not_yet_valid" };
    if (payload.exp + CLOCK_SKEW_SECONDS < seconds) return { ...base, ok: false, code: "expired" };
    if (this.db.prepare("SELECT 1 FROM revoked WHERE tid = ?").get(payload.tid)) return { ...base, ok: false, code: "revoked" };
    const row = this.ticket(payload.tid);
    if (!row) return { ...base, ok: false, code: "not_in_list" };
    if (row.status === "revoked") return { ...base, ok: false, code: "revoked" };
    if (this.get("mode") !== "demo") {
      const lastOnlineAt = Date.parse(this.get("last_online_at") ?? "");
      const maxOfflineMinutes = Number(this.get("max_offline_minutes"));
      const offlineAge = now.getTime() - lastOnlineAt;
      if (!Number.isFinite(lastOnlineAt) || !Number.isFinite(maxOfflineMinutes) || maxOfflineMinutes < 1 || offlineAge < 0 || offlineAge > maxOfflineMinutes * 60_000) {
        return { ...base, ok: false, code: "offline_window_exceeded" };
      }
    }
    if (row.is_used) return { ...base, ok: false, code: "already_used", used_at: row.used_at, used_gate: row.used_gate };
    return { ...base, ok: true, buyer_name: row.buyer_name, tier: row.tier ?? payload.tier };
  }

  /** API-rental code: signed by the tenant's key (fixed "xqr" or 30-second "xqd"), then the local list decides. */
  decideExternal(payload, bytes, signature, now, gateId) {
    const key = this.db.prepare("SELECT * FROM ext_keys WHERE kid = ?").get(String(payload.kid ?? ""));
    if (!key || payload.ten !== key.tenant_id) return { ok: false, code: "unknown_key", ext: true };
    if (!crypto.verify(null, Buffer.concat([EXT_DOMAIN, bytes]), key.public_key, signature)) return { ok: false, code: "bad_signature", ext: true };
    if (payload.v !== 1 || !payload.tid) return { ok: false, code: "invalid_format", ext: true };
    const row = this.extCode(payload.tid);
    const base = { ext: true, tid: payload.tid, tier: "API", buyer_name: row?.holder ?? null };
    const paidUntil = this.get("api_rental_active_until");
    if (paidUntil && Date.parse(paidUntil) <= now.getTime()) return { ...base, ok: false, code: "rental_expired" };
    if (!row) return { ...base, ok: false, code: "not_in_list" };
    if (row.revoked) return { ...base, ok: false, code: "revoked" };
    const ms = now.getTime();
    if (row.not_before && Date.parse(row.not_before) > ms) return { ...base, ok: false, code: "not_yet_valid" };
    if (row.expires_at && Date.parse(row.expires_at) <= ms) return { ...base, ok: false, code: "expired" };
    const gates = JSON.parse(row.allowed_gates || "[]");
    if (gates.length && !gates.includes(gateId)) return { ...base, ok: false, code: "gate_not_allowed" };
    let step = null;
    if (payload.typ === "xqr") {
      // A Smart Pass only opens with its live code, so a printed/screenshotted fixed code is refused.
      if (row.dynamic) return { ...base, ok: false, code: "dynamic_required" };
    } else {
      const current = Math.floor(ms / 1000 / STEP_SECONDS);
      if (!Number.isInteger(payload.st) || payload.st < current - 1 || payload.st > current + 1) return { ...base, ok: false, code: "stale_code" };
      if (row.last_step != null && row.last_step >= payload.st) return { ...base, ok: false, code: "step_used" };
      step = payload.st;
    }
    if (row.use_count >= row.max_uses) return { ...base, ok: false, code: "no_uses_left" };
    return { ...base, ok: true, step, remaining_uses: row.max_uses - row.use_count };
  }

  /** One statement claims the use (and the dynamic step), so two LAN gates cannot both spend the last one. */
  consumeExternal(decision, gateId, now) {
    const row = this.extCode(decision.tid);
    const usedAt = now.toISOString();
    // "Valid for N seconds from arrival": the first accepted entry starts the clock.
    let expires = row.expires_at;
    if (row.valid_for && !row.first_used_at) {
      const windowEnd = new Date(now.getTime() + row.valid_for * 1000).toISOString();
      if (!expires || Date.parse(windowEnd) < Date.parse(expires)) expires = windowEnd;
    }
    const marked = this.db.prepare(`UPDATE ext_codes SET use_count = use_count + 1, used_at = ?, used_gate = ?,
        last_step = COALESCE(?, last_step), first_used_at = COALESCE(first_used_at, ?), expires_at = ?
      WHERE tid = ? AND use_count < max_uses AND (? IS NULL OR last_step IS NULL OR last_step < ?)`)
      .run(usedAt, gateId, decision.step, usedAt, expires, decision.tid, decision.step, decision.step);
    if (!marked.changes) return { ...decision, ok: false, code: decision.step != null ? "step_used" : "no_uses_left" };
    return { ...decision, remaining_uses: row.max_uses - row.use_count - 1 };
  }

  recordScan(gateId, result, qr, now, code, kind = "show", step = null) {
    const ok = Boolean(result.ok);
    this.db.prepare("INSERT INTO scans (event_id, gate_id, tid, qr_token, result, reason, scanned_at, kind, step) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(crypto.randomUUID(), gateId, result.tid ? String(result.tid).slice(0, 100) : null, qr.length <= 512 ? qr : null, ok ? "ACCEPTED" : "REJECTED", code, now.toISOString(), kind, step);
    this.db.prepare(`INSERT INTO gates (gate_id, last_seen, ok_count, fail_count) VALUES (?, ?, ?, ?)
      ON CONFLICT(gate_id) DO UPDATE SET last_seen = excluded.last_seen, ok_count = gates.ok_count + excluded.ok_count, fail_count = gates.fail_count + excluded.fail_count`)
      .run(gateId, now.toISOString(), ok ? 1 : 0, ok ? 0 : 1);
  }

  touchGate(gateId, ip) {
    this.db.prepare(`INSERT INTO gates (gate_id, ip, last_seen) VALUES (?, ?, ?)
      ON CONFLICT(gate_id) DO UPDATE SET ip = excluded.ip, last_seen = excluded.last_seen`).run(gateId, ip ?? null, new Date().toISOString());
  }

  // ---- queries for the dashboard / API ----
  ticket(tid) { return this.db.prepare("SELECT * FROM tickets WHERE tid = ?").get(tid); }

  searchTickets({ q = "", status = "", limit = 50 } = {}) {
    const where = [];
    const args = [];
    if (q) { where.push("(tid LIKE ? OR buyer_name LIKE ? OR order_id LIKE ?)"); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    if (status === "used") where.push("is_used = 1");
    if (status === "unused") where.push("is_used = 0");
    args.push(Math.min(Math.max(Number(limit) || 50, 1), 500));
    return this.db.prepare(`SELECT tid, tier, status, is_used, used_at, used_gate, buyer_name, order_id FROM tickets ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY COALESCE(used_at, '') DESC, tid LIMIT ?`).all(...args);
  }

  recentScans({ gate = "", limit = 50, beforeId = null } = {}) {
    const n = Math.min(Math.max(Number(limit) || 50, 1), 500);
    const cursor = Number(beforeId);
    const hasCursor = Number.isSafeInteger(cursor) && cursor > 0;
    const clauses = [];
    const args = [];
    if (gate) { clauses.push("gate_id = ?"); args.push(gate); }
    if (hasCursor) { clauses.push("id < ?"); args.push(cursor); }
    args.push(n);
    return this.db.prepare(`SELECT id, gate_id, tid, result, reason, scanned_at, synced, server_result FROM scans ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`).all(...args);
  }

  gates() { return this.db.prepare("SELECT * FROM gates ORDER BY gate_id").all(); }

  appendSystemLog(level, message) {
    this.db.prepare("INSERT INTO system_logs (created_at, level, message) VALUES (?, ?, ?)").run(new Date().toISOString(), String(level).slice(0, 12), String(message).slice(0, 4000));
  }

  systemLogs({ limit = 100, beforeId = null } = {}) {
    const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const cursor = Number(beforeId);
    return Number.isSafeInteger(cursor) && cursor > 0
      ? this.db.prepare("SELECT id, created_at, level, message FROM system_logs WHERE id < ? ORDER BY id DESC LIMIT ?").all(cursor, n)
      : this.db.prepare("SELECT id, created_at, level, message FROM system_logs ORDER BY id DESC LIMIT ?").all(n);
  }

  pendingScans(limit = 500, kind = "show") {
    return this.db.prepare("SELECT event_id, tid, qr_token, result, reason, scanned_at, gate_id, step FROM scans WHERE synced = 0 AND kind = ? ORDER BY id LIMIT ?").all(kind, limit);
  }

  /** Rejected API-code scans have nothing to apply online: mark them synced right away. */
  settleRejectedExternal() {
    this.db.prepare("UPDATE scans SET synced = 1, server_result = 'local_reject' WHERE synced = 0 AND kind = 'ext' AND result = 'REJECTED'").run();
  }

  markSynced(eventIds, serverResults = new Map()) {
    const update = this.db.prepare("UPDATE scans SET synced = 1, server_result = COALESCE(?, server_result) WHERE event_id = ?");
    this.transaction(() => { for (const id of eventIds) update.run(serverResults.get(id) ?? null, id); });
  }

  stats() {
    const one = sql => this.db.prepare(sql).get();
    return {
      show_id: this.get("show_id"),
      show_name: this.get("show_name"),
      show_location: this.get("show_location"),
      show_banner_url: this.get("show_banner_url"),
      show_start_at: this.get("show_start_at"),
      server_gate_id: this.get("server_gate_id"),
      mode: this.get("mode") ?? "online-sync",
      tickets_total: one("SELECT COUNT(*) AS n FROM tickets").n,
      tickets_used: one("SELECT COUNT(*) AS n FROM tickets WHERE is_used = 1").n,
      keys: one("SELECT COUNT(*) AS n FROM signing_keys").n,
      revoked: one("SELECT COUNT(*) AS n FROM revoked").n,
      scans_total: one("SELECT COUNT(*) AS n FROM scans").n,
      scans_accepted: one("SELECT COUNT(*) AS n FROM scans WHERE result = 'ACCEPTED'").n,
      pending_sync: one("SELECT COUNT(*) AS n FROM scans WHERE synced = 0").n,
      last_bootstrap_at: this.get("last_bootstrap_at"),
      last_tickets_pull_at: this.get("last_tickets_pull_at"),
      last_push_at: this.get("last_push_at"),
      last_online_at: this.get("last_online_at"),
      last_sync_error: this.get("last_sync_error"),
      api_tenant_id: this.db.prepare("SELECT tenant_id FROM ext_keys").get()?.tenant_id ?? null,
      api_codes_total: one("SELECT COUNT(*) AS n FROM ext_codes").n,
      api_codes_pending: one("SELECT COUNT(*) AS n FROM scans WHERE synced = 0 AND kind = 'ext'").n,
      last_api_pull_at: this.get("last_api_pull_at"),
      max_offline_minutes: Number(this.get("max_offline_minutes") ?? 0) || null
    };
  }
}

function formatTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

// OLED fonts on the ESP32 have no Vietnamese glyphs: strip accents and cap length.
export function asciiName(value) {
  if (!value) return "";
  return String(value).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").replace(/[^\x20-\x7e]/g, "").trim().slice(0, 20).toUpperCase();
}
