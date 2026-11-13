"use client";

import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";

type Data = {
  generated_at: string; inside: number; entries_per_minute_5m: number; is_test: boolean;
  zones: { key: string; name: string; occupancy: number; capacity: number | null; percent: number | null; status: "ok" | "near_full" | "full"; open: boolean }[];
  per_minute: { t: string; in: number; out: number }[];
};

const label = (z: Data["zones"][number]) => !z.open ? "Đang đóng" : z.status === "full" ? "Đã đầy" : z.status === "near_full" ? "Sắp đầy" : z.capacity && (z.percent ?? 0) < 40 ? "Vắng" : "Bình thường";

/** Embeddable (iframe) live occupancy: numbers only, no personal data. */
export function WidgetClient({ token }: { token: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`${API_URL}/api/v1/access/widget/${encodeURIComponent(token)}`, { cache: "no-store" });
        const body = await res.json();
        if (!alive) return;
        if (!res.ok) { setError(res.status === 404 ? "Widget không tồn tại" : body?.message ?? "Lỗi tải dữ liệu"); return; }
        setData(body); setError("");
      } catch { if (alive) setError("Mất kết nối"); }
    };
    void load();
    const id = setInterval(load, 10000);
    return () => { alive = false; clearInterval(id); };
  }, [token]);

  const spark = data?.per_minute.slice(-30) ?? [];
  const max = Math.max(1, ...spark.map((m) => m.in));
  return (
    <main className="min-h-screen bg-white p-4 text-zinc-900">
      <div className="mx-auto max-w-sm">
        <div className="flex items-baseline justify-between">
          <h1 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">Đang có mặt</h1>
          {data && <span className="text-xs text-zinc-400">{new Date(data.generated_at).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}</span>}
        </div>
        {error && !data && <p className="mt-4 text-sm text-zinc-500">{error}</p>}
        {data && <>
          <div className="mt-1 text-5xl font-semibold tabular-nums">{data.inside}<span className="ml-2 text-base font-normal text-zinc-400">người</span></div>
          <div className="mt-3 grid gap-3">
            {data.zones.map((z) => {
              const pct = z.capacity ? Math.min(100, z.percent ?? 0) : 0;
              const color = !z.open ? "bg-zinc-300" : z.status === "full" ? "bg-red-500" : z.status === "near_full" ? "bg-amber-500" : "bg-emerald-500";
              return (
                <div key={z.key}>
                  <div className="flex justify-between text-sm"><span className="font-medium">{z.name}</span><span className="tabular-nums text-zinc-500">{z.occupancy}{z.capacity ? `/${z.capacity}` : ""} · {label(z)}</span></div>
                  {z.capacity ? <div className="mt-1 h-2 overflow-hidden rounded-full bg-zinc-100"><div className={`h-full ${color}`} style={{ width: `${pct}%` }} /></div> : null}
                </div>
              );
            })}
          </div>
          <div className="mt-4 text-xs text-zinc-500">Lượt vào 30 phút qua · {data.entries_per_minute_5m}/phút</div>
          <svg viewBox="0 0 300 40" className="mt-1 h-10 w-full" aria-hidden="true">
            {spark.map((m, i) => { const h = (m.in / max) * 38; return <rect key={m.t} x={i * 10 + 1} y={40 - h} width="8" height={Math.max(h, 0.5)} rx="1" className="fill-emerald-500/70" />; })}
          </svg>
          <p className="mt-3 text-[10px] text-zinc-400">SmartQR{data.is_test ? " · dữ liệu test" : ""}</p>
        </>}
      </div>
    </main>
  );
}
