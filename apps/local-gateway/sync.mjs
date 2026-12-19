// Keeps the gateway's offline database in step with the online SmartQR server.
// Order matters: scans are pushed BEFORE the bootstrap call, because the server judges
// an offline scan against the gateway's previous sync time.
export class SyncWorker {
  constructor(store, config, log = console) {
    this.store = store;
    this.config = config;
    this.log = log;
    this.online = false;
    this.hasCheckedOnline = false;
    this.running = false;
    this.lastTicketsPullMs = 0;
  }

  get enabled() { return this.store.get("mode") !== "demo" && Boolean(this.config.device_token && this.config.api_url); }

  /** API-rental codes: synced with a ticket:verify API key (independent of the show gate device token). */
  get apiEnabled() { return this.store.get("mode") !== "demo" && Boolean(this.config.api_key && this.config.api_url); }

  async apiRequest(suffix, init = {}) {
    const response = await fetch(`${this.config.api_url.replace(/\/$/, "")}/api/v1/access/gateway${suffix}`, {
      ...init,
      headers: { "content-type": "application/json", "x-api-key": this.config.api_key, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(8000)
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(`${response.status} ${body.message ?? body.error ?? "server error"}`);
      error.status = response.status;
      throw error;
    }
    return body;
  }

  url(suffix) {
    return `${this.config.api_url.replace(/\/$/, "")}/api/v1/gates/devices/${encodeURIComponent(this.config.server_gate_id)}${suffix}`;
  }

  async request(suffix, init = {}) {
    const response = await fetch(this.url(suffix), {
      ...init,
      headers: { "content-type": "application/json", "x-gate-token": this.config.device_token, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(8000)
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(`${response.status} ${body.message ?? body.error ?? "server error"}`);
      error.status = response.status;
      throw error;
    }
    return body;
  }

  start() {
    if (!this.enabled && !this.apiEnabled) { this.log.info("[sync] tắt (chế độ demo hoặc chưa có device_token / api_key)"); return; }
    const pushEvery = (this.config.push_interval_seconds ?? 10) * 1000;
    const pullEvery = (this.config.pull_interval_seconds ?? 30) * 1000;
    void this.runOnce();
    this.pushTimer = setInterval(() => void this.push().catch(error => this.markOffline(error)), pushEvery);
    this.pullTimer = setInterval(() => void this.runOnce(), pullEvery);
  }

  stop() { clearInterval(this.pushTimer); clearInterval(this.pullTimer); }

  // Wait for any sync that is already in flight (e.g. one using an old token), then run a fresh one.
  async refresh() {
    if (this.current) await this.current.catch(() => undefined);
    return this.runOnce();
  }

  async close() {
    this.stop();
    if (this.current) await this.current.catch(() => undefined);
  }

  runOnce() {
    if (!this.enabled && !this.apiEnabled) return Promise.resolve(this.store.stats());
    if (this.current) return this.current;
    this.current = this.runInner().finally(() => { this.current = null; });
    return this.current;
  }

  async runInner() {
    this.running = true;
    try {
      if (this.enabled) {
        await this.push();
        await this.pullBootstrap();
        await this.pullTickets();
      }
      if (this.apiEnabled) {
        await this.pushExternal();
        await this.pullExternal();
      }
      this.markOnline();
    } catch (error) {
      this.markOffline(error);
    } finally {
      this.running = false;
    }
    return this.store.stats();
  }

  async pullBootstrap() {
    const since = this.store.get("revoked_since");
    const data = await this.request(`/bootstrap${since ? `?since=${encodeURIComponent(since)}` : ""}`);
    this.store.applyBootstrap(data);
    this.store.set("revoked_since", data.server_time);
  }

  async pullTickets() {
    let since = this.store.get("tickets_since");
    let pages = 0;
    let pulled = 0;
    for (;;) {
      const data = await this.request(`/tickets${since ? `?since=${encodeURIComponent(since)}` : ""}`);
      this.store.applyTickets(data.tickets ?? []);
      pulled += (data.tickets ?? []).length;
      since = data.next_since;
      this.store.set("tickets_since", since);
      pages += 1;
      if (!data.has_more || pages > 50) break;
    }
    this.lastTicketsPullMs = Date.now();
    this.store.set("last_tickets_pull_at", new Date().toISOString());
    if (pulled) this.log.info(`[ticket-sync] gateway ${this.config.server_gate_id}: received ${pulled} ticket(s) in ${pages} page(s)`);
  }

  // Called when a gate shows a validly signed ticket that is not in the local list yet
  // (sold after the last pull). Only refreshes if we are online and have not just pulled.
  async refreshTicketsIfStale(minAgeMs = 3000) {
    if ((!this.enabled && !this.apiEnabled) || !this.online || Date.now() - this.lastTicketsPullMs < minAgeMs) return false;
    try {
      if (this.enabled) await this.pullTickets();
      if (this.apiEnabled) await this.pullExternal();
      this.lastTicketsPullMs = Date.now();
      return true;
    } catch (error) { this.markOffline(error); return false; }
  }

  async pullExternal() {
    let since = this.store.get("ext_since");
    for (let pages = 0; pages < 50; pages++) {
      const data = await this.apiRequest(`/bootstrap${since ? `?since=${encodeURIComponent(since)}` : ""}`);
      this.store.applyExternal(data);
      since = data.next_since;
      this.store.set("ext_since", since);
      if (!data.has_more) break;
    }
    this.store.set("last_api_pull_at", new Date().toISOString());
  }

  async pushExternal() {
    this.store.settleRejectedExternal();
    const pending = this.store.pendingScans(500, "ext");
    if (!pending.length) return;
    const events = pending.map(scan => ({ event_id: scan.event_id, tid: scan.tid, gate_id: scan.gate_id, used_at: scan.scanned_at, step: scan.step }));
    const result = await this.apiRequest("/events", { method: "POST", body: JSON.stringify({ events }) });
    const byTid = new Map();
    for (const tid of result.accepted ?? []) byTid.set(tid, "accepted");
    for (const item of result.conflicts ?? []) byTid.set(item.tid, `conflict:${item.reason}`);
    for (const item of result.rejected ?? []) if (item.tid) byTid.set(item.tid, `rejected:${item.reason}`);
    const serverResults = new Map();
    for (const event of events) if (byTid.has(event.tid)) serverResults.set(event.event_id, byTid.get(event.tid));
    this.store.markSynced(result.processed_event_ids ?? [], serverResults);
    if (result.conflicts?.length) this.log.warn(`[sync] ${result.conflicts.length} lượt dùng mã API bị trùng với lượt online`);
  }

  async push() {
    if ((!this.enabled && !this.apiEnabled) || this.pushing) return;
    this.pushing = true;
    try {
      if (this.enabled) await this.pushBatch();
      if (this.apiEnabled) await this.pushExternal();
    } finally { this.pushing = false; }
  }

  async pushBatch() {
    const pending = this.store.pendingScans(500);
    if (!pending.length) return;
    const events = pending.map(scan => ({
      event_id: scan.event_id,
      tid: scan.tid,
      qr_token: scan.qr_token,
      used_at: scan.scanned_at,
      result: scan.result,
      // The physical ESP32 gate is kept in the reason so the server log shows which door was used.
      reason: `lan:${scan.gate_id}:${scan.reason}`.slice(0, 160)
    }));
    const result = await this.request("/sync", { method: "POST", body: JSON.stringify({ events }) });
    const serverResults = new Map();
    const byTid = new Map();
    for (const tid of result.accepted ?? []) byTid.set(tid, "accepted");
    for (const item of result.rejected ?? []) byTid.set(item.tid, `rejected:${item.reason}`);
    for (const item of result.conflicts ?? []) byTid.set(item.tid, `conflict:${item.gates.join(",")}`);
    for (const event of events) if (event.tid && byTid.has(event.tid)) serverResults.set(event.event_id, byTid.get(event.tid));
    this.store.markSynced(result.processed_event_ids ?? [], serverResults);
    this.store.set("last_push_at", new Date().toISOString());
    const processed = new Set(result.processed_event_ids ?? []);
    const perGate = new Map();
    for (const event of events) if (processed.has(event.event_id)) perGate.set(event.reason.split(":")[1] ?? "unknown", (perGate.get(event.reason.split(":")[1] ?? "unknown") ?? 0) + 1);
    for (const [gateId, count] of perGate) this.log.info(`[ticket-sync] ${gateId} synced ${count} scan event(s) via gateway ${this.config.server_gate_id}`);
    if (result.conflicts?.length) this.log.warn(`[sync] ${result.conflicts.length} vé bị quét trùng giữa gateway và nơi khác`);
    this.markOnline();
  }

  markOnline() {
    if (this.hasCheckedOnline && !this.online) this.log.info(`[connectivity] server connection restored for gateway ${this.config.server_gate_id}`);
    this.online = true;
    this.hasCheckedOnline = true;
    this.store.set("last_online_at", new Date().toISOString());
    this.store.set("last_sync_error", null);
  }

  markOffline(error) {
    if (this.online || !this.hasCheckedOnline) this.log.warn(`${error.status ? "[sync] server rejected gateway sync" : "[connectivity] server connection lost"} for gateway ${this.config.server_gate_id}: ${error.message}`);
    this.hasCheckedOnline = true;
    this.online = false;
    this.store.set("last_sync_error", error.message);
  }
}
