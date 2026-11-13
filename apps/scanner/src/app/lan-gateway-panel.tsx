"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Cpu, Network, RefreshCw, Router, Server, Ticket } from "lucide-react";
import { demoTickets, gatewayHealth, saveLanConfig, type LanConfig, type LanHealth } from "../lib/lan-gateway";

const GATES = [
  { id: "gate-1", label: "Cổng 1", ip: "192.168.1.21" },
  { id: "gate-2", label: "Cổng 2", ip: "192.168.1.22" },
  { id: "gate-3", label: "Cổng 3", ip: "192.168.1.23" }
];

export function LanGatewayPanel({ config, onChange, onPickQr }: { config: LanConfig; onChange: (next: LanConfig) => void; onPickQr: (qr: string) => void }) {
  const [health, setHealth] = useState<LanHealth | null>(null);
  const [checked, setChecked] = useState(false);
  const [message, setMessage] = useState("");

  function update(patch: Partial<LanConfig>) {
    const next = { ...config, ...patch };
    saveLanConfig(next);
    onChange(next);
  }

  useEffect(() => {
    if (!config.enabled) return;
    let alive = true;
    const poll = async () => {
      const result = await gatewayHealth(config);
      if (!alive) return;
      setHealth(result);
      setChecked(true);
    };
    void poll();
    const timer = window.setInterval(poll, 3000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [config]);

  async function pickDemo() {
    setMessage("");
    try {
      const tickets = await demoTickets(config);
      const unused = tickets.filter(ticket => !ticket.used && ticket.tid !== "ghost-ticket");
      const pick = unused[Math.floor(Math.random() * unused.length)] ?? tickets[0];
      if (!pick) throw new Error("Gateway chưa có vé demo. Chạy: npm run gateway:demo");
      onPickQr(pick.qr);
      setMessage(`Đã chọn vé của ${pick.buyer_name} (${pick.tier})${unused.length ? "" : " - hết vé chưa dùng"}`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Không lấy được vé demo"); }
  }

  const gatewayUp = Boolean(health);
  const pill = (ok: boolean, on: string, off: string) => <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"}`}>{ok ? on : off}</span>;

  return (
    <section className="panel mb-5 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 bg-zinc-50 p-4">
        <div className="flex items-center gap-2">
          <Network size={18} className="text-zinc-600" />
          <div>
            <h2 className="font-semibold">Chế độ LAN Gateway (mô phỏng IoT thật)</h2>
            <p className="text-xs text-zinc-500">ESP32 phát Wi-Fi · cổng quét gửi vé tới laptop 192.168.1.10 · laptop đối chiếu DB offline và đồng bộ server sau</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
        <Link href="/mo-phong" className="btn btn-secondary min-h-9 text-sm"><Cpu size={15} />Mô phỏng mạch (kiểu Proteus)</Link>
        <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
          <input type="checkbox" className="size-4" checked={config.enabled} onChange={event => update({ enabled: event.target.checked })} />
          Quét qua gateway
        </label>
        </div>
      </div>

      {config.enabled && (
        <div className="grid gap-4 p-4 md:grid-cols-[1.2fr_1fr]">
          <div className="grid gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-sm font-medium">Địa chỉ gateway
                <input className="field" value={config.url} onChange={event => update({ url: event.target.value })} placeholder="http://192.168.1.10:8080" />
              </label>
              <label className="grid gap-1 text-sm font-medium">Cổng ESP32 đang mô phỏng
                <select className="field" value={config.gateId} onChange={event => update({ gateId: event.target.value })}>
                  {GATES.map(gate => <option key={gate.id} value={gate.id}>{gate.label} - {gate.ip}</option>)}
                </select>
              </label>
              <label className="grid gap-1 text-sm font-medium">X-Gate-Key của cổng
                <input className="field" type="password" value={config.gateKey} onChange={event => update({ gateKey: event.target.value })} placeholder="trong gateway-config.json" />
              </label>
              <label className="grid gap-1 text-sm font-medium">Admin key (lấy vé demo)
                <input className="field" type="password" value={config.adminKey} onChange={event => update({ adminKey: event.target.value })} placeholder="tùy chọn" />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn btn-secondary text-sm" onClick={pickDemo} disabled={!config.adminKey || health?.mode !== "demo"}><Ticket size={15} />Lấy vé demo ngẫu nhiên</button>
              <a className="btn btn-secondary text-sm" href={config.url} target="_blank" rel="noreferrer"><Server size={15} />Mở dashboard gateway</a>
              {message && <span className="text-xs text-zinc-600">{message}</span>}
            </div>
          </div>

          <div className="grid content-start gap-2 rounded-lg border border-zinc-200 p-3 text-sm">
            <div className="flex items-center justify-between"><span className="flex items-center gap-2"><Router size={15} />Laptop Gateway</span>{checked ? pill(gatewayUp, "Kết nối LAN", "Không thấy gateway") : <RefreshCw size={14} className="animate-spin text-zinc-400" />}</div>
            <div className="flex items-center justify-between"><span>Server online (4G)</span>{health?.mode === "demo" ? <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">Demo</span> : pill(Boolean(health?.server_online), "Đồng bộ được", "Mất mạng - vẫn quét")}</div>
            <div className="flex items-center justify-between gap-2"><span>Show</span><b className="truncate">{health?.show_name ?? health?.show_id ?? "—"}</b></div>
            <div className="flex items-center justify-between"><span>Vé trong DB offline</span><b>{health ? `${health.tickets_used}/${health.tickets_total} đã vào` : "—"}</b></div>
            <div className="flex items-center justify-between"><span>Log chờ đồng bộ</span><b>{health?.pending_sync ?? "—"}</b></div>
            {!gatewayUp && checked && <p className="text-xs text-red-700">Chạy gateway: <code>npm run gateway</code> (hoặc <code>apps\local-gateway\start-gateway.bat</code>)</p>}
          </div>
        </div>
      )}
    </section>
  );
}
