"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, AlertTriangle, DoorClosed, DoorOpen, KeyRound, LayoutGrid, RefreshCw, Shield, ShieldAlert, Trash2, Users } from "lucide-react";
import { API_URL } from "@/lib/api";

type Zone = { key: string; name: string; occupancy: number; capacity: number | null; percent: number | null; near_full_percent: number; status: "ok" | "near_full" | "full"; open: boolean; anti_passback: boolean; schedule: Schedule | null; gates: { gate_id: string; direction: string }[] };
type Gate = { gate_id: string; name: string | null; zone: string | null; direction: "in" | "out" | "both"; lat: number | null; lng: number | null };
type Schedule = { tz?: string; windows: { days?: number[]; from: string; to: string }[] };
type Flag = { code: string; points: number; detail?: string };
type Live = {
  window_minutes: number; generated_at: string;
  totals: { inside: number; entries: number; exits: number; denied: number; risk_alerts: number; entries_per_minute_5m: number };
  zones: Zone[];
  per_minute: { t: string; in: number; out: number; denied: number }[];
  busiest_gates: { gate_id: string; name: string | null; allowed: number; denied: number }[];
  recent: { at: string; gate_id: string; zone: string | null; direction: string; decision: string; reason: string | null; holder: string | null; risk_score: number; risk_flags: Flag[] }[];
};
type Policy = { risk_block_at: number; risk_warn_at: number; normal_hours: Schedule | null; max_travel_speed: number; alerts: Record<string, boolean>; widget_url: string | null };

const TABS = [
  { id: "live", label: "Trực tiếp", icon: Activity },
  { id: "zones", label: "Khu vực & cổng", icon: LayoutGrid },
  { id: "shield", label: "Chống gian lận & cảnh báo", icon: Shield },
  { id: "widget", label: "Widget nhúng", icon: Users }
] as const;
const FLAG_LABEL: Record<string, string> = {
  impossible_travel: "Di chuyển bất khả thi", rapid_multi_gate: "Quét liên tiếp 2 cổng", rapid_rescan: "Quét lại quá nhanh",
  repeated_attempts: "Thử nhiều lần bị từ chối", gate_reject_burst: "Cổng bị từ chối dồn dập", off_hours: "Ngoài giờ hoạt động"
};
const ALERT_LABEL: Record<string, string> = {
  "access.duplicate_scan": "Quét trùng (đã ở trong / đã dùng)", "access.risk_warning": "Lượt quét rủi ro (cho qua nhưng cảnh báo)",
  "access.risk_blocked": "Bị chặn bởi chống gian lận", "gate.repeated_rejects": "Một cổng bị từ chối liên tục",
  "zone.near_full": "Khu vực sắp đầy", "zone.full": "Khu vực đã đầy"
};
const DAYS = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
const time = (iso: string) => new Date(iso).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function scheduleText(s: Schedule | null) {
  if (!s?.windows?.length) return "Mở cả ngày";
  return s.windows.map((w) => `${w.days ? w.days.map((d) => DAYS[d - 1]).join(",") : "Hằng ngày"} ${w.from}–${w.to}`).join("; ");
}
function scheduleFromForm(days: number[], from: string, to: string): Schedule | null {
  if (!from || !to) return null;
  return { tz: "Asia/Ho_Chi_Minh", windows: [{ ...(days.length && days.length < 7 ? { days } : {}), from, to }] };
}

export default function LiveOpsPage() {
  const [apiKey, setApiKey] = useState("");
  const [draftKey, setDraftKey] = useState("");
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("live");
  const [live, setLive] = useState<Live | null>(null);
  const [gates, setGates] = useState<Gate[]>([]);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => { try { const k = sessionStorage.getItem("smartqr_ops_key"); if (k) { setApiKey(k); setDraftKey(k); } } catch { /* storage unavailable */ } }, []);

  const call = useCallback(async <T,>(path: string, method = "GET", body?: unknown): Promise<T> => {
    const res = await fetch(`${API_URL}/api/v1/access${path}`, {
      method, headers: { "Content-Type": "application/json", "x-api-key": apiKey }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), cache: "no-store"
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.message ?? `Lỗi ${res.status}`);
    return data as T;
  }, [apiKey]);

  const refresh = useCallback(async () => {
    if (!apiKey) return;
    try {
      const [l, g, p] = await Promise.all([call<Live>("/live?minutes=60"), call<{ gates: Gate[] }>("/gates"), call<Policy>("/policy")]);
      setLive(l); setGates(g.gates); setPolicy(p); setError("");
    } catch (e) { setError((e as Error).message); }
  }, [apiKey, call]);

  useEffect(() => {
    if (!apiKey) return;
    void refresh();
    const id = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 5000);
    return () => clearInterval(id);
  }, [apiKey, refresh]);

  const act = async (work: () => Promise<unknown>, ok: string) => {
    try { await work(); setNotice(ok); setError(""); await refresh(); } catch (e) { setError((e as Error).message); }
    setTimeout(() => setNotice(""), 3000);
  };

  if (!apiKey) {
    return (
      <div className="mx-auto max-w-xl p-4 md:p-8">
        <div className="panel p-6">
          <div className="flex items-center gap-2"><KeyRound size={18} /><h1 className="text-lg font-semibold">Vận hành trực tiếp</h1></div>
          <p className="mt-2 text-sm text-zinc-600">Nhập API key của gói thuê (quyền <code>qr:read</code>, thêm <code>qr:create</code> để chỉnh khu vực/cổng). Key chỉ lưu trong tab này.</p>
          <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); const k = draftKey.trim(); if (!k) return; try { sessionStorage.setItem("smartqr_ops_key", k); } catch { /* ignore */ } setApiKey(k); }}>
            <input className="field flex-1 font-mono text-sm" type="password" value={draftKey} onChange={(e) => setDraftKey(e.target.value)} placeholder="sk_live_..." />
            <button className="btn btn-primary">Mở</button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-4 p-4 md:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Vận hành trực tiếp</h1>
          <p className="text-sm text-zinc-500">Cập nhật mỗi 5 giây{live ? ` · ${time(live.generated_at)}` : ""}</p>
        </div>
        <div className="flex gap-2">
          <button className="btn btn-secondary text-sm" onClick={() => void refresh()}><RefreshCw size={15} />Làm mới</button>
          <button className="btn btn-secondary text-sm" onClick={() => { try { sessionStorage.removeItem("smartqr_ops_key"); } catch { /* ignore */ } setApiKey(""); setLive(null); }}>Đổi key</button>
        </div>
      </header>

      <nav className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={`btn text-sm ${tab === t.id ? "btn-primary" : "btn-secondary"}`}><t.icon size={15} />{t.label}</button>
        ))}
      </nav>
      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</div>}

      {tab === "live" && live && <LiveView live={live} />}
      {tab === "zones" && live && <ZonesView zones={live.zones} gates={gates} act={act} call={call} />}
      {tab === "shield" && policy && <ShieldView policy={policy} act={act} call={call} />}
      {tab === "widget" && policy && <WidgetView policy={policy} act={act} call={call} />}
    </div>
  );
}

function Stat({ label, value, tone = "" }: { label: string; value: string | number; tone?: string }) {
  return <div className="panel p-4"><div className="text-xs text-zinc-500">{label}</div><div className={`mt-1 text-2xl font-semibold tabular-nums ${tone}`}>{value}</div></div>;
}

function ZoneBar({ zone }: { zone: Zone }) {
  const pct = zone.capacity ? Math.min(100, zone.percent ?? 0) : 0;
  const color = zone.status === "full" ? "bg-red-500" : zone.status === "near_full" ? "bg-amber-500" : "bg-emerald-500";
  return (
    <div className="panel p-4">
      <div className="flex items-center justify-between">
        <div className="font-medium">{zone.name} <span className="text-xs text-zinc-400">{zone.key}</span></div>
        <span className={`rounded-full px-2 py-0.5 text-xs ${zone.open ? "bg-emerald-50 text-emerald-700" : "bg-zinc-100 text-zinc-500"}`}>{zone.open ? "Đang mở" : "Đóng"}</span>
      </div>
      <div className="mt-2 text-2xl font-semibold tabular-nums">{zone.occupancy}{zone.capacity ? <span className="text-base font-normal text-zinc-400"> / {zone.capacity}</span> : null}</div>
      {zone.capacity ? <div className="mt-2 h-2 overflow-hidden rounded-full bg-zinc-100"><div className={`h-full ${color}`} style={{ width: `${pct}%` }} /></div> : <div className="mt-2 text-xs text-zinc-400">Không giới hạn sức chứa</div>}
      <div className="mt-2 text-xs text-zinc-500">{zone.anti_passback ? "Chống quay vòng · " : ""}{scheduleText(zone.schedule)}</div>
    </div>
  );
}

function FlowChart({ data }: { data: Live["per_minute"] }) {
  const max = Math.max(1, ...data.map((m) => m.in + m.out + m.denied));
  const w = 720, h = 160, bw = w / data.length;
  return (
    <div className="panel p-4">
      <div className="mb-2 flex flex-wrap items-center gap-4 text-xs text-zinc-500">
        <span className="font-medium text-zinc-700">Lượt mỗi phút (60 phút)</span>
        <span className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm bg-emerald-500" />Vào</span>
        <span className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm bg-sky-500" />Ra</span>
        <span className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm bg-red-500" />Từ chối</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h + 18}`} className="h-auto w-full" role="img" aria-label="Lượt vào ra mỗi phút">
        {data.map((m, i) => {
          const x = i * bw + 1, bar = Math.max(1, bw - 2);
          const hi = (m.in / max) * h, ho = (m.out / max) * h, hd = (m.denied / max) * h;
          return (
            <g key={m.t}>
              <title>{`${time(m.t)} · vào ${m.in} · ra ${m.out} · từ chối ${m.denied}`}</title>
              <rect x={x} y={h - hi} width={bar} height={hi} className="fill-emerald-500" />
              <rect x={x} y={h - hi - ho} width={bar} height={ho} className="fill-sky-500" />
              <rect x={x} y={h - hi - ho - hd} width={bar} height={hd} className="fill-red-500" />
            </g>
          );
        })}
        <line x1="0" x2={w} y1={h} y2={h} className="stroke-zinc-200" />
        {data.length > 0 && <><text x="0" y={h + 14} className="fill-zinc-400 text-[10px]">{time(data[0].t).slice(0, 5)}</text><text x={w} y={h + 14} textAnchor="end" className="fill-zinc-400 text-[10px]">{time(data[data.length - 1].t).slice(0, 5)}</text></>}
      </svg>
    </div>
  );
}

function LiveView({ live }: { live: Live }) {
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Đang ở bên trong" value={live.totals.inside} />
        <Stat label="Lượt vào / phút (5')" value={live.totals.entries_per_minute_5m} />
        <Stat label="Vào · Ra (60')" value={`${live.totals.entries} · ${live.totals.exits}`} />
        <Stat label="Bị từ chối (60')" value={live.totals.denied} tone={live.totals.denied ? "text-red-600" : ""} />
        <Stat label="Cảnh báo rủi ro (60')" value={live.totals.risk_alerts} tone={live.totals.risk_alerts ? "text-amber-600" : ""} />
      </div>
      {live.zones.length ? <div className="grid gap-3 md:grid-cols-3">{live.zones.map((z) => <ZoneBar key={z.key} zone={z} />)}</div>
        : <div className="panel p-4 text-sm text-zinc-500">Chưa có khu vực. Tạo ở tab “Khu vực & cổng” để đếm số người bên trong.</div>}
      <FlowChart data={live.per_minute} />
      <div className="grid gap-4 lg:grid-cols-[1fr_2fr]">
        <div className="panel p-4">
          <div className="mb-2 text-sm font-medium">Cổng bận nhất (15 phút)</div>
          {live.busiest_gates.length ? live.busiest_gates.map((g) => (
            <div key={g.gate_id} className="flex items-center justify-between border-t border-zinc-100 py-2 text-sm first:border-0">
              <span>{g.name ?? g.gate_id}</span><span className="tabular-nums text-zinc-600">{g.allowed} ✓ {g.denied ? <span className="text-red-600">· {g.denied} ✕</span> : null}</span>
            </div>
          )) : <p className="text-sm text-zinc-500">Chưa có lượt quét.</p>}
        </div>
        <div className="panel p-4">
          <div className="mb-2 text-sm font-medium">Lượt quét gần nhất</div>
          <div className="grid gap-1">
            {live.recent.length ? live.recent.map((e, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 border-t border-zinc-100 py-1.5 text-sm first:border-0">
                <span className="w-16 font-mono text-xs text-zinc-400">{time(e.at)}</span>
                {e.decision === "deny" ? <ShieldAlert size={15} className="text-red-600" /> : e.direction === "out" ? <DoorOpen size={15} className="text-sky-600" /> : <DoorClosed size={15} className="text-emerald-600" />}
                <span className="font-medium">{e.holder ?? "—"}</span>
                <span className="text-zinc-500">{e.direction === "out" ? "ra" : "vào"} {e.gate_id}{e.zone ? ` (${e.zone})` : ""}</span>
                {e.decision === "deny" && <span className="text-red-600">{e.reason}</span>}
                {e.risk_score > 0 && <span className={`rounded px-1.5 text-xs ${e.risk_score >= 50 ? "bg-amber-100 text-amber-800" : "bg-zinc-100 text-zinc-600"}`} title={e.risk_flags.map((f) => `${FLAG_LABEL[f.code] ?? f.code}${f.detail ? `: ${f.detail}` : ""}`).join("\n")}>
                  <AlertTriangle size={11} className="mr-1 inline" />rủi ro {e.risk_score}
                </span>}
              </div>
            )) : <p className="text-sm text-zinc-500">Chưa có lượt quét trong 60 phút.</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

type Act = (work: () => Promise<unknown>, ok: string) => Promise<void>;
type Call = <T>(path: string, method?: string, body?: unknown) => Promise<T>;

function DayPicker({ days, setDays }: { days: number[]; setDays: (d: number[]) => void }) {
  return <div className="flex flex-wrap gap-1">{DAYS.map((d, i) => {
    const on = days.includes(i + 1);
    return <button type="button" key={d} onClick={() => setDays(on ? days.filter((x) => x !== i + 1) : [...days, i + 1].sort())} className={`rounded px-2 py-1 text-xs ${on ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-600"}`}>{d}</button>;
  })}</div>;
}

function ZonesView({ zones, gates, act, call }: { zones: Zone[]; gates: Gate[]; act: Act; call: Call }) {
  const [z, setZ] = useState({ key: "", name: "", capacity: "", near: "90", anti: true, from: "", to: "" });
  const [zDays, setZDays] = useState<number[]>([]);
  const [g, setG] = useState({ id: "", name: "", zone: "", direction: "both", lat: "", lng: "" });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="panel grid gap-3 p-4">
        <h2 className="font-semibold">Khu vực (zone)</h2>
        <p className="text-sm text-zinc-500">Nhóm các cổng: sảnh, VIP, phòng gym… Sức chứa để đếm người; chống quay vòng: phải quét ra mới được vào lại.</p>
        <form className="grid gap-2 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void act(() => call(`/zones/${encodeURIComponent(z.key.trim())}`, "PUT", {
          name: z.name || z.key, capacity: z.capacity ? Number(z.capacity) : null, near_full_percent: Number(z.near) || 90, anti_passback: z.anti, schedule: scheduleFromForm(zDays, z.from, z.to)
        }), `Đã lưu khu vực ${z.key}`); }}>
          <input className="field" required placeholder="Mã (vd: gym)" value={z.key} onChange={(e) => setZ({ ...z, key: e.target.value.toLowerCase() })} />
          <input className="field" placeholder="Tên hiển thị" value={z.name} onChange={(e) => setZ({ ...z, name: e.target.value })} />
          <input className="field" type="number" min={1} placeholder="Sức chứa (trống = không giới hạn)" value={z.capacity} onChange={(e) => setZ({ ...z, capacity: e.target.value })} />
          <input className="field" type="number" min={1} max={100} placeholder="Cảnh báo sắp đầy (%)" value={z.near} onChange={(e) => setZ({ ...z, near: e.target.value })} />
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={z.anti} onChange={(e) => setZ({ ...z, anti: e.target.checked })} />Chống quay vòng (anti-passback)</label>
          <div className="grid gap-2 sm:col-span-2">
            <span className="text-xs text-zinc-500">Giờ mở cửa (để trống = cả ngày)</span>
            <DayPicker days={zDays} setDays={setZDays} />
            <div className="flex gap-2"><input className="field" type="time" value={z.from} onChange={(e) => setZ({ ...z, from: e.target.value })} /><input className="field" type="time" value={z.to} onChange={(e) => setZ({ ...z, to: e.target.value })} /></div>
          </div>
          <button className="btn btn-primary sm:col-span-2">Lưu khu vực</button>
        </form>
        {zones.map((zone) => (
          <div key={zone.key} className="flex items-center justify-between gap-2 border-t border-zinc-100 pt-2 text-sm">
            <div><b>{zone.name}</b> <span className="text-zinc-400">{zone.key}</span><div className="text-xs text-zinc-500">{zone.occupancy}{zone.capacity ? `/${zone.capacity}` : ""} người · {scheduleText(zone.schedule)}{zone.anti_passback ? " · chống quay vòng" : ""}</div></div>
            <div className="flex gap-1">
              <button className="btn btn-secondary text-xs" onClick={() => { if (confirm(`Đặt số người trong ${zone.name} về 0?`)) void act(() => call(`/zones/${zone.key}/reset`, "POST"), "Đã đặt lại"); }}>Đặt lại 0</button>
              <button className="btn btn-secondary text-xs" aria-label="Xoá" onClick={() => { if (confirm(`Xoá khu vực ${zone.name}?`)) void act(() => call(`/zones/${zone.key}`, "DELETE"), "Đã xoá"); }}><Trash2 size={14} /></button>
            </div>
          </div>
        ))}
      </div>

      <div className="panel grid gap-3 p-4">
        <h2 className="font-semibold">Cổng</h2>
        <p className="text-sm text-zinc-500">Gắn cổng vào khu vực và chiều đi. Toạ độ giúp phát hiện “di chuyển bất khả thi” (một mã quét ở 2 nơi quá xa trong thời gian ngắn).</p>
        <form className="grid gap-2 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void act(() => call(`/gates/${encodeURIComponent(g.id.trim())}`, "PUT", {
          name: g.name || null, zone: g.zone || null, direction: g.direction, lat: g.lat ? Number(g.lat) : null, lng: g.lng ? Number(g.lng) : null
        }), `Đã lưu cổng ${g.id}`); }}>
          <input className="field" required placeholder="gate_id (như khi gọi verify)" value={g.id} onChange={(e) => setG({ ...g, id: e.target.value })} />
          <input className="field" placeholder="Tên cổng" value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} />
          <select className="field" value={g.zone} onChange={(e) => setG({ ...g, zone: e.target.value })}><option value="">— Không thuộc khu vực —</option>{zones.map((zone) => <option key={zone.key} value={zone.key}>{zone.name}</option>)}</select>
          <select className="field" value={g.direction} onChange={(e) => setG({ ...g, direction: e.target.value })}><option value="in">Chỉ vào</option><option value="out">Chỉ ra</option><option value="both">Hai chiều (gửi direction khi verify)</option></select>
          <input className="field" placeholder="Vĩ độ (lat)" value={g.lat} onChange={(e) => setG({ ...g, lat: e.target.value })} />
          <input className="field" placeholder="Kinh độ (lng)" value={g.lng} onChange={(e) => setG({ ...g, lng: e.target.value })} />
          <button className="btn btn-primary sm:col-span-2">Lưu cổng</button>
        </form>
        {gates.map((gate) => (
          <div key={gate.gate_id} className="flex items-center justify-between gap-2 border-t border-zinc-100 pt-2 text-sm">
            <div><b>{gate.name ?? gate.gate_id}</b> <span className="text-zinc-400">{gate.gate_id}</span><div className="text-xs text-zinc-500">{gate.zone ?? "không khu vực"} · {gate.direction === "in" ? "chỉ vào" : gate.direction === "out" ? "chỉ ra" : "hai chiều"}{gate.lat != null ? ` · ${gate.lat}, ${gate.lng}` : ""}</div></div>
            <button className="btn btn-secondary text-xs" aria-label="Xoá" onClick={() => { if (confirm(`Xoá cổng ${gate.gate_id}?`)) void act(() => call(`/gates/${encodeURIComponent(gate.gate_id)}`, "DELETE"), "Đã xoá"); }}><Trash2 size={14} /></button>
          </div>
        ))}
      </div>
    </div>
  );
}

function ShieldView({ policy, act, call }: { policy: Policy; act: Act; call: Call }) {
  const [warn, setWarn] = useState(String(policy.risk_warn_at));
  const [block, setBlock] = useState(String(policy.risk_block_at));
  const [speed, setSpeed] = useState(String(policy.max_travel_speed));
  const w0 = policy.normal_hours?.windows?.[0];
  const [days, setDays] = useState<number[]>(w0?.days ?? []);
  const [from, setFrom] = useState(w0?.from ?? "");
  const [to, setTo] = useState(w0?.to ?? "");
  const [alerts, setAlerts] = useState(policy.alerts);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <form className="panel grid gap-3 p-4" onSubmit={(e) => { e.preventDefault(); void act(() => call("/policy", "PUT", {
        risk_warn_at: Number(warn), risk_block_at: Number(block), max_travel_speed: Number(speed), normal_hours: scheduleFromForm(days, from, to), alerts
      }), "Đã lưu chính sách"); }}>
        <h2 className="font-semibold">Điểm rủi ro mỗi lượt quét</h2>
        <div className="grid gap-1 text-sm text-zinc-600">
          {Object.entries({ impossible_travel: 60, rapid_multi_gate: 35, repeated_attempts: 25, off_hours: 20, rapid_rescan: 15, gate_reject_burst: 15 }).map(([k, v]) => (
            <div key={k} className="flex justify-between"><span>{FLAG_LABEL[k]}</span><span className="tabular-nums">+{v}</span></div>
          ))}
        </div>
        <label className="grid gap-1 text-sm">Cảnh báo khi điểm ≥ <input className="field" type="number" min={1} max={101} value={warn} onChange={(e) => setWarn(e.target.value)} /></label>
        <label className="grid gap-1 text-sm">Tự chặn khi điểm ≥ (101 = không bao giờ chặn) <input className="field" type="number" min={1} max={101} value={block} onChange={(e) => setBlock(e.target.value)} /></label>
        <label className="grid gap-1 text-sm">Tốc độ di chuyển tối đa hợp lý (m/giây) <input className="field" type="number" min={1} step="0.5" value={speed} onChange={(e) => setSpeed(e.target.value)} /></label>
        <div className="grid gap-2 text-sm">Giờ hoạt động bình thường (quét ngoài giờ +20 điểm)
          <DayPicker days={days} setDays={setDays} />
          <div className="flex gap-2"><input className="field" type="time" value={from} onChange={(e) => setFrom(e.target.value)} /><input className="field" type="time" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        </div>
        <h2 className="mt-2 font-semibold">Cảnh báo qua webhook</h2>
        <p className="text-xs text-zinc-500">Gửi tới callback URL của gói thuê (ký HMAC như các webhook khác). Webhook chỉ gửi ở gói Business / Gate Kit.</p>
        {Object.keys(ALERT_LABEL).map((name) => (
          <label key={name} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={alerts[name] !== false} onChange={(e) => setAlerts({ ...alerts, [name]: e.target.checked })} />{ALERT_LABEL[name]} <code className="text-xs text-zinc-400">{name}</code></label>
        ))}
        <button className="btn btn-primary">Lưu chính sách</button>
      </form>
      <div className="panel grid content-start gap-2 p-4 text-sm text-zinc-600">
        <h2 className="font-semibold text-zinc-900">Cách hoạt động</h2>
        <p>Mỗi lượt quét vào được chấm điểm từ lịch sử của chính mã đó và của cổng. Dưới ngưỡng cảnh báo: cho qua bình thường. Từ ngưỡng cảnh báo: vẫn cho qua, kết quả verify có <code>risk.level = &quot;warn&quot;</code> để bảo vệ kiểm tra kỹ, và gửi webhook <code>access.risk_warning</code>. Từ ngưỡng chặn: từ chối và gửi <code>access.risk_blocked</code>.</p>
        <p>Lượt quét ra không bao giờ bị chặn, để không ai bị kẹt bên trong.</p>
      </div>
    </div>
  );
}

function WidgetView({ policy, act, call }: { policy: Policy; act: Act; call: Call }) {
  const snippet = useMemo(() => policy.widget_url ? `<iframe src="${policy.widget_url}" width="360" height="420" style="border:0;border-radius:16px" title="Số người hiện tại"></iframe>` : "", [policy.widget_url]);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="panel grid content-start gap-3 p-4">
        <h2 className="font-semibold">Widget số người trực tiếp</h2>
        <p className="text-sm text-zinc-500">Nhúng vào website/app của bạn để khách biết phòng gym, bể bơi… đang đông hay vắng. Chỉ hiện số liệu, không có tên người.</p>
        {policy.widget_url ? <>
          <a className="break-all text-sm text-sky-700 underline" href={policy.widget_url} target="_blank" rel="noreferrer">{policy.widget_url}</a>
          <textarea readOnly className="field min-h-24 font-mono text-xs" value={snippet} onFocus={(e) => e.currentTarget.select()} />
          <div className="flex gap-2">
            <button className="btn btn-secondary text-sm" onClick={() => void navigator.clipboard?.writeText(snippet)}>Copy mã nhúng</button>
            <button className="btn btn-secondary text-sm" onClick={() => { if (confirm("Tạo link mới? Link cũ sẽ ngừng hoạt động.")) void act(() => call("/policy/widget", "POST"), "Đã tạo link mới"); }}>Tạo link mới</button>
          </div>
        </> : <button className="btn btn-primary w-fit" onClick={() => void act(() => call("/policy/widget", "POST"), "Đã tạo widget")}>Tạo widget</button>}
      </div>
      {policy.widget_url && <div className="panel p-2"><iframe src={policy.widget_url} title="Xem trước widget" className="h-[440px] w-full rounded-xl border-0" /></div>}
    </div>
  );
}
