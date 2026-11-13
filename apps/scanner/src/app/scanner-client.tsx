"use client";

import { useEffect, useRef, useState } from "react";
import { importSPKI, jwtVerify, type KeyLike } from "jose";
import { Html5Qrcode } from "html5-qrcode";
import { CheckCircle2, ImagePlus, KeyRound, ScanLine, ShieldCheck, Wifi, WifiOff, XCircle } from "lucide-react";
import { API_URL, NetworkError, api } from "../lib/api";
import { readPrunedUsedMap } from "../lib/offline-scan";
import { IoTGateModel } from "./iot-gate-model";
import { LanGatewayPanel } from "./lan-gateway-panel";
import { DEFAULT_LAN, loadLanConfig, scanViaGateway, type LanConfig } from "../lib/lan-gateway";

type OfflinePayload = { jti?: string; tenant_id?: string; type?: string; resource_type?: string; resource_id?: string };
type UsageEvent = { jti: string; gate_id: string; used_at: string; resource_type: "external_qr" | "ticket" };
type ShowTicketPayload = { v: number; kid: string; tid: string; eid: string; tier: string; nbf: number; exp: number };
type DeviceSyncEvent = { event_id: string; tid: string; qr_token: string; used_at: string; result: "ACCEPTED"; reason: string };

const STORAGE_SHOW_USED = "show_scanner_offline_used_v1";
const STORAGE_SHOW_QUEUE = "show_scanner_offline_queue_v1";
const STORAGE_SHOW_PUBLIC_KEY = "show_scanner_public_key_v1";
const STORAGE_SHOW_TENANT_ID = "show_scanner_tenant_id_v1";
const STORAGE_DEVICE_QUEUE = "smartqr_iot_gate_sync_queue_v1";
const STORAGE_DEVICE_USED = "smartqr_iot_gate_used_v1";
const STORAGE_DEVICE_CONFIG = "smartqr_iot_demo_public_key_v1";

export function ScannerClient() {
  const [qr, setQr] = useState("");
  const [gate, setGate] = useState("gate-main");
  const [direction, setDirection] = useState<"in" | "out">("in");
  const [deviceToken, setDeviceToken] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [result, setResult] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);
  const [offlineMode, setOfflineMode] = useState(false);
  const [expectedTenantId, setExpectedTenantId] = useState<string | null>(null);
  const [lan, setLan] = useState<LanConfig>(DEFAULT_LAN);
  const publicKeyRef = useRef<KeyLike | null>(null);
  const validResult = Boolean(result && typeof result === "object" && "valid" in result && (result as { valid?: boolean }).valid);
  const invalidResult = Boolean(result && typeof result === "object" && "valid" in result && !(result as { valid?: boolean }).valid);
  const scanSignal = validResult ? "accepted" : invalidResult ? "rejected" : null;
  // Smart Pass: the guard compares the photo with the person at the gate.
  const holder = result && typeof result === "object" && "holder" in result ? (result as { holder?: { name?: string | null; photo_url?: string | null } }).holder : undefined;
  // Access control: zone occupancy and the fraud-shield verdict for this scan.
  const access = (result && typeof result === "object" ? result : {}) as { zone?: { name: string; occupancy: number | null; capacity: number | null } | null; risk?: { score: number; level?: string; flags: { code: string; detail?: string }[] }; direction?: string };

  useEffect(() => {
    const savedGate = window.localStorage.getItem("smartqr_iot_demo_gate_id");
    if (savedGate) setGate(savedGate);
    const savedLan = loadLanConfig();
    setLan(savedLan);
    if (savedLan.enabled) setGate(savedLan.gateId);
  }, []);

  function changeLan(next: LanConfig) {
    setLan(next);
    if (next.enabled) setGate(next.gateId);
  }

  useEffect(() => {
    window.localStorage.setItem("smartqr_iot_demo_gate_id", gate);
  }, [gate]);

  useEffect(() => {
    const loadPublicKey = async () => {
      const cachedKey = window.localStorage.getItem(STORAGE_SHOW_PUBLIC_KEY);
      const cachedTenant = window.localStorage.getItem(STORAGE_SHOW_TENANT_ID);
      if (cachedKey && cachedTenant) {
        publicKeyRef.current = await importSPKI(cachedKey, "RS256");
        setExpectedTenantId(cachedTenant);
      }
      if (offlineMode) return;
      try {
        const data = await api<{ public_key: string; tenant_id: string }>("/api/v1/gates/session-public-key", { cache: "no-store" });
        publicKeyRef.current = await importSPKI(data.public_key, "RS256");
        setExpectedTenantId(data.tenant_id);
        window.localStorage.setItem(STORAGE_SHOW_PUBLIC_KEY, data.public_key);
        window.localStorage.setItem(STORAGE_SHOW_TENANT_ID, data.tenant_id);
      } catch {
        // Online scan still works. Offline mode will show a clear error if no key is cached.
      }
    };
    void loadPublicKey();
  }, [offlineMode]);

  useEffect(() => {
    void flushOfflineQueue();
  }, [apiKey, deviceToken, gate, offlineMode]);

  async function verify() {
    setLoading(true);
    try {
      if (lan.enabled) {
        // Same path as a physical ESP32 gate: LAN -> laptop gateway -> offline SQLite.
        setResult(await scanViaGateway(lan, qr));
        return;
      }
      if (!offlineMode && navigator.onLine) {
        setResult(await verifyOnline());
        return;
      }
      setResult(await verifyOffline(qr.trim()));
    } catch (error) {
      if (error instanceof NetworkError && !offlineMode && navigator.onLine) {
        try {
          setResult(await verifyOffline(qr.trim()));
          return;
        } catch {
          // Keep the online error if both paths fail.
        }
      }
      setResult({ valid: false, error: error instanceof Error ? error.message : "Xác minh thất bại" });
    } finally {
      setLoading(false);
    }
  }

  async function verifyOnlineOnly() {
    setLoading(true);
    try {
      setResult(await verifyOnline());
    } catch (error) {
      setResult({ valid: false, error: error instanceof Error ? error.message : "Xác minh online thất bại" });
    } finally {
      setLoading(false);
    }
  }

  function verifyOnline() {
    if (deviceToken.trim()) return api(`/api/v1/gates/devices/${encodeURIComponent(gate)}/verify`, {
      method: "POST",
      headers: { "x-gate-token": deviceToken.trim() },
      body: JSON.stringify({ qr_jwt: qr.trim(), gate_id: gate })
    });
    return api("/api/v1/tickets/verify", {
      method: "POST",
      headers: apiKey ? { "x-api-key": apiKey } : { "x-demo-scan": "true" },
      body: JSON.stringify({ ticket_code: qr.trim(), gate_id: gate, direction })
    });
  }

  async function verifyOffline(value: string) {
    const token = offlineTokenFromInput(value);
    if (!token) return { valid: false, offline: true, reason: "Ve nay khong ho tro offline" };
    if (token.split(".").length === 2) return verifyShowTicketOffline(token);
    if (!publicKeyRef.current || !expectedTenantId) return { valid: false, offline: true, reason: "Chua co public key offline cho tenant nay" };
    const { payload } = await jwtVerify<OfflinePayload>(token, publicKeyRef.current, { algorithms: ["RS256"] });
    if (payload.tenant_id !== expectedTenantId) return { valid: false, offline: true, reason: "Ve khong thuoc tenant cua may quet nay" };
    if (payload.type !== "ticket_offline") return { valid: false, offline: true, reason: "Token khong phai ve show (ticket_offline)" };
    if (!payload.jti) return { valid: false, offline: true, reason: "QR thieu jti" };

    const used = readPrunedUsedMap(STORAGE_SHOW_USED);
    if (used[payload.jti]) return { valid: false, offline: true, reason: `Ve da dung luc ${used[payload.jti]} tai may nay` };

    const usedAt = new Date().toISOString();
    used[payload.jti] = usedAt;
    window.localStorage.setItem(STORAGE_SHOW_USED, JSON.stringify(used));

    const queue: UsageEvent[] = JSON.parse(window.localStorage.getItem(STORAGE_SHOW_QUEUE) ?? "[]");
    queue.push({ jti: payload.jti, gate_id: gate, used_at: usedAt, resource_type: payload.type === "ticket_offline" ? "ticket" : "external_qr" });
    window.localStorage.setItem(STORAGE_SHOW_QUEUE, JSON.stringify(queue));

    return { valid: true, offline: true, gate_id: gate, resource_type: payload.resource_type, resource_id: payload.resource_id };
  }

  async function flushOfflineQueue() {
    if (deviceToken && !offlineMode) {
      const deviceQueue: DeviceSyncEvent[] = JSON.parse(window.localStorage.getItem(STORAGE_DEVICE_QUEUE) ?? "[]");
      if (deviceQueue.length) {
        try {
          const response = await fetch(`${API_URL}/api/v1/gates/devices/${encodeURIComponent(gate)}/sync`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-gate-token": deviceToken },
            credentials: "include",
            body: JSON.stringify({ events: deviceQueue.slice(0, 500) })
          });
          if (response.ok) window.localStorage.setItem(STORAGE_DEVICE_QUEUE, JSON.stringify(deviceQueue.slice(500)));
        } catch { /* Keep events for the next connection. */ }
      }
    }
    if (!apiKey || offlineMode) return;
    const queue: UsageEvent[] = JSON.parse(window.localStorage.getItem(STORAGE_SHOW_QUEUE) ?? "[]");
    if (!queue.length) return;
    try {
      const response = await fetch(`${API_URL}/api/v1/gates/usage-events`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey },
        body: JSON.stringify({ events: queue })
      });
      if (response.ok) window.localStorage.setItem(STORAGE_SHOW_QUEUE, "[]");
    } catch {
      // Keep queue for the next online attempt.
    }
  }

  function offlineTokenFromInput(value: string) {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (trimmed.split(".").length === 2 || trimmed.split(".").length === 3) return trimmed;
    try {
      const parsed = JSON.parse(trimmed) as { qr_jwt?: string; qr_offline_jwt?: string; qrOfflineJwt?: string; token?: string; qr?: { jwt?: string; offline_jwt?: string } };
      return parsed.qr_jwt ?? parsed.qr_offline_jwt ?? parsed.qrOfflineJwt ?? parsed.token ?? parsed.qr?.jwt ?? parsed.qr?.offline_jwt ?? null;
    } catch {
      return null;
    }
  }

  async function verifyShowTicketOffline(token: string) {
    try {
      const [payloadPart, signaturePart] = token.split(".");
      const payloadBytes = decodeBase64Url(payloadPart);
      const signature = decodeBase64Url(signaturePart);
      const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as ShowTicketPayload;
      const config = JSON.parse(window.localStorage.getItem(STORAGE_DEVICE_CONFIG) ?? "null") as { showId?: string; keyring?: Array<{ kid: string; publicKey: string }>; revoked?: string[] } | null;
      const key = config?.keyring?.find(item => item.kid === payload.kid);
      if (!config?.showId || !key) return { valid: false, offline: true, reason: "Chưa nạp public key cho kid của vé này" };
      if (payload.v !== 1 || payload.eid !== config.showId || !payload.tid) return { valid: false, offline: true, reason: "Vé không thuộc show đã provision cho cổng này" };
      const pem = key.publicKey.replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\\s/g, "");
      const der = Uint8Array.from(atob(pem), character => character.charCodeAt(0));
      const imported = await crypto.subtle.importKey("spki", der, { name: "Ed25519" }, false, ["verify"]);
      const prefix = new TextEncoder().encode("TICKET-v1|");
      const signed = new Uint8Array(prefix.length + payloadBytes.length);
      signed.set(prefix); signed.set(payloadBytes, prefix.length);
      const validSignature = await crypto.subtle.verify("Ed25519", imported, signature, signed);
      if (!validSignature) return { valid: false, offline: true, reason: "Chữ ký Ed25519 không hợp lệ" };
      const now = Math.floor(Date.now() / 1000);
      if (payload.nbf - 300 > now || payload.exp + 300 < now) return { valid: false, offline: true, reason: "Vé chưa hiệu lực hoặc đã hết hạn" };
      if (config.revoked?.includes(payload.tid)) return { valid: false, offline: true, reason: "Vé đã bị thu hồi ở lần đồng bộ gần nhất" };
      const used = JSON.parse(window.localStorage.getItem(STORAGE_DEVICE_USED) ?? "{}") as Record<string, string>;
      if (used[payload.tid]) return { valid: false, offline: true, reason: `Vé đã quét tại cổng này lúc ${used[payload.tid]}` };
      const usedAt = new Date().toISOString();
      used[payload.tid] = usedAt;
      window.localStorage.setItem(STORAGE_DEVICE_USED, JSON.stringify(used));
      const queue: DeviceSyncEvent[] = JSON.parse(window.localStorage.getItem(STORAGE_DEVICE_QUEUE) ?? "[]");
      queue.push({ event_id: crypto.randomUUID(), tid: payload.tid, qr_token: token, used_at: usedAt, result: "ACCEPTED", reason: "offline_ed25519_verified" });
      window.localStorage.setItem(STORAGE_DEVICE_QUEUE, JSON.stringify(queue));
      return { valid: true, offline: true, tid: payload.tid, kid: payload.kid, show_id: payload.eid, gate_id: gate, tier: payload.tier };
    } catch (error) {
      return { valid: false, offline: true, reason: error instanceof Error ? error.message : "Không xác minh được vé offline" };
    }
  }

  function decodeBase64Url(value: string) {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    return Uint8Array.from(atob(base64 + "=".repeat((4 - base64.length % 4) % 4)), character => character.charCodeAt(0));
  }

  function verifyOnlineValue(value: string) {
    if (deviceToken.trim()) return api(`/api/v1/gates/devices/${encodeURIComponent(gate)}/verify`, {
      method: "POST",
      headers: { "x-gate-token": deviceToken.trim() },
      body: JSON.stringify({ qr_jwt: value.trim(), gate_id: gate })
    });
    return api("/api/v1/tickets/verify", {
      method: "POST",
      headers: apiKey ? { "x-api-key": apiKey } : { "x-demo-scan": "true" },
      body: JSON.stringify({ ticket_code: value.trim(), gate_id: gate })
    });
  }

  async function scanFile(file?: File) {
    if (!file) return;
    setFileLoading(true);
    try {
      if (file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg")) {
        setResult({ decoded: false, error: "Could not read SVG. Upload a PNG QR image instead." });
        return;
      }
      const reader = new Html5Qrcode("qr-reader");
      const decodedText = await reader.scanFile(file, false);
      setQr(decodedText);
      setLoading(true);
      try {
        const verified = lan.enabled
          ? await scanViaGateway(lan, decodedText)
          : offlineMode && !navigator.onLine
          ? await verifyOffline(decodedText)
          : await verifyOnlineValue(decodedText);
        setResult({ ...verified as object, source: file.name });
      } catch (error) {
        setResult({ valid: false, error: error instanceof Error ? error.message : "Could not verify QR code.", source: file.name });
      } finally {
        setLoading(false);
      }
    } catch (error) {
      setResult({ decoded: false, error: error instanceof Error ? error.message : "Could not read a QR code from this image." });
    } finally {
      setFileLoading(false);
    }
  }

  return (
    <main className="min-w-0 w-full px-3 py-4 md:px-6 lg:py-6">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.16em] text-zinc-500">SmartQR Gate - SP-01</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-950 md:text-3xl">Xác minh QR và quan sát cổng</h1>
          <p className="mt-1 text-sm text-zinc-600">Kết quả xác minh sẽ cập nhật đèn, còi và barrier trên mô hình.</p>
        </div>
        <button className={`btn border text-sm ${offlineMode ? "border-amber-200 bg-amber-50 text-amber-800" : "border-emerald-200 bg-emerald-50 text-emerald-800"}`} onClick={() => setOfflineMode(value => !value)}>
          {offlineMode ? <WifiOff size={16} /> : <Wifi size={16} />}{offlineMode ? "Chế độ offline" : "Đang online"}
        </button>
      </header>

      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        <ScanStat icon={<Wifi size={15} />} label="Kết nối" value={offlineMode ? "Offline" : "Online"} tone={offlineMode ? "amber" : "emerald"} />
        <ScanStat icon={<ShieldCheck size={15} />} label="Public key" value={expectedTenantId ? "Đã đồng bộ" : "Chưa đồng bộ"} tone="violet" />
        <ScanStat icon={<KeyRound size={15} />} label="API key" value={apiKey ? "Đã nhập" : "Demo mode"} tone="blue" />
        <ScanStat icon={<ScanLine size={15} />} label="Gate" value={gate || "Chưa đặt"} tone="zinc" />
      </div>

      <LanGatewayPanel config={lan} onChange={changeLan} onPickQr={setQr} />

      <div className="scanner-live-layout">
        <section className="panel h-fit overflow-hidden">
          <div className={`border-b p-5 ${validResult ? "border-emerald-200 bg-emerald-50" : invalidResult ? "border-red-200 bg-red-50" : "border-zinc-200 bg-zinc-50"}`}>
            <div className="flex items-center gap-2">
              {validResult ? <CheckCircle2 size={18} className="text-emerald-700" /> : invalidResult ? <XCircle size={18} className="text-red-700" /> : <ScanLine size={18} className="text-zinc-500" />}
              <h2 className="font-semibold">{validResult ? "Ticket valid - gate open" : invalidResult ? "Ticket rejected - gate stays closed" : "Verify ticket"}</h2>
            </div>
            <p className="mt-1 text-sm text-zinc-600">Nhập token, mã vé hoặc tải ảnh QR để kiểm tra.</p>
            {access.risk && access.risk.score > 0 && (
              <div className={`mt-3 rounded-lg border p-3 text-sm ${access.risk.level === "warn" || !validResult ? "border-amber-300 bg-amber-50 text-amber-900" : "border-zinc-200 bg-white text-zinc-600"}`}>
                <b>Rủi ro {access.risk.score}/100</b>{access.risk.level === "warn" ? " - kiểm tra kỹ giấy tờ/khuôn mặt" : ""}
                <ul className="mt-1 list-disc pl-5 text-xs">{access.risk.flags.map((flag) => <li key={flag.code}>{flag.code}{flag.detail ? `: ${flag.detail}` : ""}</li>)}</ul>
              </div>
            )}
            {access.zone && (
              <p className="mt-2 text-sm text-zinc-600">{access.direction === "out" ? "Đã ra khỏi" : "Vào"} <b>{access.zone.name}</b> · hiện có {access.zone.occupancy ?? "?"}{access.zone.capacity ? `/${access.zone.capacity}` : ""} người</p>
            )}
            {holder && (holder.name || holder.photo_url) && (
              <div className="mt-3 flex items-center gap-3 rounded-lg border border-zinc-200 bg-white p-3">
                {holder.photo_url
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={holder.photo_url} alt="" className="h-20 w-20 rounded-lg object-cover" referrerPolicy="no-referrer" />
                  : <div className="grid h-20 w-20 place-items-center rounded-lg bg-zinc-100 text-xl font-semibold text-zinc-500">{(holder.name ?? "?").slice(0, 1)}</div>}
                <div>
                  <div className="text-xs uppercase tracking-wide text-zinc-500">Chủ thẻ</div>
                  <div className="text-lg font-semibold">{holder.name ?? "Không có tên"}</div>
                  <div className="text-xs text-zinc-500">Đối chiếu khuôn mặt trước khi cho qua</div>
                </div>
              </div>
            )}
          </div>
          <div className="grid gap-4 p-4 md:p-5">
            <div id="qr-reader" className="hidden" aria-hidden="true" />
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-zinc-300 bg-zinc-50 p-4">
              <label className="btn btn-secondary cursor-pointer text-sm">
                <ImagePlus size={16} />{fileLoading ? "Đang đọc ảnh QR" : "Tải ảnh QR"}
                <input className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" disabled={fileLoading || loading} onChange={event => { void scanFile(event.target.files?.[0]); event.currentTarget.value = ""; }} />
              </label>
              <span className="text-xs text-zinc-500">PNG, JPG, or WebP - verifies automatically after reading</span>
            </div>
            <label className="grid gap-2 text-sm font-medium">
              QR JWT, offline JWT hoặc mã vé
              <textarea className="field min-h-32 resize-y font-mono text-xs" value={qr} onChange={event => setQr(event.target.value)} placeholder="Dan qr_jwt, qr_offline_jwt hoac ticket code" />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-2 text-sm font-medium">Gate ID
                <div className="flex gap-2">
                  <input className="field flex-1" value={gate} onChange={event => setGate(event.target.value)} />
                  <select className="field w-24" value={direction} onChange={event => setDirection(event.target.value as "in" | "out")} aria-label="Chiều"><option value="in">Vào</option><option value="out">Ra</option></select>
                </div>
              </label>
              <label className="grid gap-2 text-sm font-medium">API key (tùy chọn)<input className="field" type="password" value={apiKey} onChange={event => setApiKey(event.target.value)} placeholder="ticket:verify" /></label>
            </div>
            <p className="text-xs text-zinc-500">Offline tenant key: {expectedTenantId ?? "chưa nạp public key"}</p>
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-primary" onClick={verify} disabled={loading || !qr.trim()}><ScanLine size={16} />{loading ? "Đang xác minh" : "Xác minh QR"}</button>
              <button className="btn btn-secondary text-sm" onClick={verifyOnlineOnly} disabled={loading || !qr.trim()}>Chỉ xác minh online</button>
            </div>
            <div className="rounded-lg bg-zinc-950 p-4 text-xs leading-6 text-zinc-100">
              <div className="mb-2 flex items-center justify-between text-zinc-400"><span>KẾT QUẢ API</span><span>{loading ? "VERIFYING" : validResult ? "ACCEPTED" : invalidResult ? "REJECTED" : "WAITING"}</span></div>
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all">{result ? JSON.stringify(result, null, 2) : "Chưa có kết quả. Mô hình bên cạnh đang chờ QR."}</pre>
            </div>
          </div>
        </section>

        <div className="min-w-0">
          <IoTGateModel gateId={gate} setGateId={setGate} deviceToken={deviceToken} setDeviceToken={setDeviceToken} scanSignal={scanSignal} />
        </div>
      </div>
    </main>
  );
}

function ScanStat({ icon, label, value, tone }: { icon: React.ReactNode; label: string; value: string; tone: "emerald" | "amber" | "violet" | "blue" | "zinc" }) { const color = tone === "emerald" ? "bg-emerald-50 text-emerald-700" : tone === "amber" ? "bg-amber-50 text-amber-700" : tone === "violet" ? "bg-violet-50 text-violet-700" : tone === "blue" ? "bg-blue-50 text-blue-700" : "bg-zinc-100 text-zinc-600"; return <div className="panel min-w-0 p-4"><div className="flex items-center gap-2"><span className={`grid size-7 place-items-center rounded-lg ${color}`}>{icon}</span><span className="truncate text-xs uppercase text-zinc-500">{label}</span></div><b className="mt-2 block truncate text-sm">{value}</b></div>; }
