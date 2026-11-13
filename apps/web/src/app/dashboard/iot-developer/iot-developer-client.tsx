"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { CheckCircle2, Copy, Cpu, Loader2, Router, ScanLine, Server, Wifi, WifiOff, XCircle } from "lucide-react";
import { API_URL, SCANNER_URL } from "@/lib/api";

// Developer page for the LAN setup: ESP32 gates -> Laptop Gateway (8080) -> online API.
type Health = { status: string; server_online: boolean; mode: string; show_id: string | null; show_name?: string | null; ready: boolean; tickets_total: number; tickets_used: number; pending_sync: number };
type ScanResult = { valid?: boolean; code?: string; message?: string; oled?: string[]; buyer_name?: string | null; tier?: string | null; ms?: number; error?: string };

const STORAGE = "smartqr_iot_dev_lan_v1";
const GATES = ["gate-1", "gate-2", "gate-3"];

export function IotDeveloperClient() {
  const [gatewayUrl, setGatewayUrl] = useState("http://localhost:8080");
  const [gateId, setGateId] = useState("gate-1");
  const [gateKey, setGateKey] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [qr, setQr] = useState("");
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState("");
  const [result, setResult] = useState<ScanResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(STORAGE) ?? "null") as { gatewayUrl?: string; gateId?: string } | null;
      if (saved?.gatewayUrl) setGatewayUrl(saved.gatewayUrl);
      if (saved?.gateId) setGateId(saved.gateId);
    } catch { /* storage unavailable */ }
  }, []);

  useEffect(() => {
    try { window.localStorage.setItem(STORAGE, JSON.stringify({ gatewayUrl, gateId })); } catch { /* storage unavailable */ }
  }, [gatewayUrl, gateId]);

  const base = gatewayUrl.trim().replace(/\/$/, "");
  const pushLog = (line: string) => setLog((current) => [`${new Date().toLocaleTimeString("vi-VN")} - ${line}`, ...current].slice(0, 40));

  async function checkGateway() {
    setBusy(true);
    setHealthError("");
    try {
      const response = await fetch(`${base}/api/health?gate_id=${encodeURIComponent(gateId)}`, { headers: gateKey ? { "X-Gate-Key": gateKey } : {}, signal: AbortSignal.timeout(3000) });
      if (!response.ok) throw new Error(`Gateway trả lỗi ${response.status}`);
      const data = await response.json() as Health;
      setHealth(data);
      pushLog(`Gateway OK · show ${data.show_name ?? data.show_id ?? "chưa đồng bộ"} · ${data.tickets_total} vé`);
    } catch (error) {
      setHealth(null);
      const text = error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError")
        ? `Không gọi được ${base}. Kiểm tra gateway đang chạy và có "${window.location.origin}" trong cors_origins của gateway-config.json.`
        : error instanceof Error ? error.message : "Không kiểm tra được gateway";
      setHealthError(text);
      pushLog(text);
    } finally { setBusy(false); }
  }

  async function scanViaGateway() {
    setBusy(true);
    try {
      const response = await fetch(`${base}/api/scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Gate-Key": gateKey },
        body: JSON.stringify({ gate_id: gateId, qr: qr.trim() }),
        signal: AbortSignal.timeout(3000)
      });
      const body = await response.json().catch(() => ({ error: `HTTP ${response.status}` })) as ScanResult;
      setResult(body);
      pushLog(`LAN ${gateId}: ${body.valid ? "HỢP LỆ" : "TỪ CHỐI"} ${body.code ?? body.error ?? ""}`);
    } catch {
      setResult({ valid: false, error: `Không gọi được gateway ${base}` });
      pushLog("LAN: không gọi được gateway");
    } finally { setBusy(false); }
  }

  async function verifyOnline() {
    setBusy(true);
    try {
      const response = await fetch(`${API_URL}/api/v1/tickets/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey.trim() },
        body: JSON.stringify({ ticket_code: qr.trim(), gate_id: gateId })
      });
      const body = await response.json().catch(() => ({ error: `HTTP ${response.status}` })) as ScanResult & { reason?: string };
      setResult({ ...body, message: body.message ?? body.reason });
      pushLog(`Online: ${body.valid ? "HỢP LỆ" : "TỪ CHỐI"} ${body.reason ?? body.error ?? ""}`);
    } catch {
      setResult({ valid: false, error: `Không gọi được API ${API_URL}` });
    } finally { setBusy(false); }
  }

  const curl = `curl -X POST ${base}/api/scan \\
  -H "Content-Type: application/json" \\
  -H "X-Gate-Key: <khóa của ${gateId}>" \\
  -d '{"gate_id":"${gateId}","qr":"<nội dung QR vé>"}'`;

  async function copyCurl() {
    try { await navigator.clipboard.writeText(curl); pushLog("Đã copy lệnh cURL"); } catch { pushLog("Trình duyệt chặn copy, hãy bôi đen để copy"); }
  }

  return (
    <div className="grid gap-6">
      <div>
        <p className="text-sm font-medium text-zinc-500">IoT for Developer</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight md:text-3xl">Tích hợp cổng ESP32 qua mạng LAN</h1>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-zinc-600">
          Cổng ESP32 không gọi thẳng server. Mỗi cổng gửi mã vé tới <b>Laptop Gateway</b> trong mạng LAN; laptop giữ bản sao vé của show,
          kiểm tra chữ ký Ed25519, chặn quét trùng giữa mọi cổng và tự đồng bộ với server khi có Internet.
        </p>
      </div>

      <section className="grid gap-3 md:grid-cols-4">
        <Tile icon={health ? <Wifi size={16} /> : <WifiOff size={16} />} label="Laptop Gateway" value={health ? "Đang chạy" : "Chưa kiểm tra"} />
        <Tile icon={<Server size={16} />} label="Show đang phục vụ" value={health?.show_name ?? health?.show_id ?? "—"} />
        <Tile icon={<ScanLine size={16} />} label="Vé đã vào / tổng" value={health ? `${health.tickets_used} / ${health.tickets_total}` : "—"} />
        <Tile icon={<Router size={16} />} label="Đồng bộ server" value={health ? (health.mode === "demo" ? "Chế độ demo" : health.server_online ? `Có mạng · chờ ${health.pending_sync}` : "Mất mạng, vẫn quét") : "—"} />
      </section>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="grid content-start gap-6">
          <section className="panel grid gap-4 p-5">
            <h2 className="font-semibold">1. Kết nối Laptop Gateway</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="grid gap-2 text-sm font-medium">Địa chỉ gateway
                <input id="iot-gateway-url" className="field" value={gatewayUrl} onChange={(event) => setGatewayUrl(event.target.value)} placeholder="http://192.168.0.10:8080" />
              </label>
              <label className="grid gap-2 text-sm font-medium">Cổng ESP32
                <select id="iot-gate-id" className="field" value={gateId} onChange={(event) => setGateId(event.target.value)}>
                  {GATES.map((gate) => <option key={gate}>{gate}</option>)}
                </select>
              </label>
              <label className="grid gap-2 text-sm font-medium">X-Gate-Key
                <input id="iot-gate-key" className="field" type="password" value={gateKey} onChange={(event) => setGateKey(event.target.value)} placeholder="trong gateway-config.json" />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn btn-primary h-10 text-sm" onClick={() => void checkGateway()} disabled={busy}>
                {busy ? <Loader2 size={16} className="animate-spin" /> : <Wifi size={16} />} Kiểm tra gateway
              </button>
              <a className="btn btn-secondary h-10 text-sm" href={base} target="_blank" rel="noreferrer"><Server size={16} /> Dashboard gateway</a>
              <a className="btn btn-secondary h-10 text-sm" href={`${SCANNER_URL}/mo-phong`} target="_blank" rel="noreferrer"><Cpu size={16} /> Mô phỏng mạch</a>
            </div>
            {healthError && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{healthError}</p>}
          </section>

          <section className="panel grid gap-4 p-5">
            <h2 className="font-semibold">2. Quét thử một vé</h2>
            <textarea id="iot-qr" className="field min-h-28 font-mono text-xs" value={qr} onChange={(event) => setQr(event.target.value)} placeholder="Dán mã vé (copy ở Dashboard → Show hoặc Vé đã mua)" />
            <label className="grid gap-2 text-sm font-medium">API key ticket:verify <span className="text-xs font-normal text-zinc-500">chỉ cần khi xác minh online trực tiếp lên server</span>
              <input id="iot-api-key" className="field" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="sq_live_..." />
            </label>
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-primary h-10 text-sm" onClick={() => void scanViaGateway()} disabled={busy || !qr.trim() || !gateKey}>
                <Router size={16} /> Quét qua gateway (LAN)
              </button>
              <button className="btn btn-secondary h-10 text-sm" onClick={() => void verifyOnline()} disabled={busy || !qr.trim() || !apiKey.trim()}>
                <Server size={16} /> Xác minh online (API)
              </button>
            </div>
            {result && (
              <div className={`rounded-lg border p-4 ${result.valid ? "border-emerald-200 bg-emerald-50" : "border-red-200 bg-red-50"}`}>
                <p className={`flex items-center gap-2 font-semibold ${result.valid ? "text-emerald-800" : "text-red-800"}`}>
                  {result.valid ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
                  {result.message ?? result.error ?? (result.valid ? "Hợp lệ" : "Từ chối")}
                </p>
                {result.oled && <p className="mt-2 font-mono text-xs text-zinc-700">OLED: {result.oled.join(" | ")}</p>}
                <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs text-zinc-700">{JSON.stringify(result, null, 2)}</pre>
              </div>
            )}
          </section>
        </div>

        <aside className="grid content-start gap-6">
          <section className="panel p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-semibold">ESP32 gọi gateway</h2>
              <button className="btn btn-secondary h-9 px-3 text-xs" onClick={() => void copyCurl()}><Copy size={13} /> Copy</button>
            </div>
            <pre className="mt-3 overflow-x-auto rounded-lg bg-zinc-950 p-4 text-xs leading-5 text-zinc-100">{curl}</pre>
            <pre className="mt-3 overflow-x-auto rounded-lg bg-zinc-100 p-4 text-xs leading-5 text-zinc-800">{`200 → {
  "valid": true,
  "code": "accepted",
  "message": "Hợp lệ - mời vào",
  "oled": ["MOI VAO", "NGUYEN VAN AN"]
}`}</pre>
            <p className="mt-3 text-xs leading-5 text-zinc-500">
              Mã từ chối: already_used, not_in_list, revoked, expired, wrong_event, bad_signature, unknown_key. Firmware mẫu:
              <code> apps/local-gateway/firmware/esp32-gate</code>.
            </p>
          </section>
          <section className="panel p-5">
            <h2 className="font-semibold">Nhật ký</h2>
            <div className="mt-3 grid max-h-64 gap-1 overflow-auto font-mono text-xs text-zinc-600">
              {log.length ? log.map((line, index) => <p key={index}>{line}</p>) : <p>Chưa có thao tác.</p>}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

function Tile({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="panel min-w-0 p-4">
      <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-zinc-500">{icon}{label}</div>
      <b className="mt-2 block truncate text-sm">{value}</b>
    </div>
  );
}
