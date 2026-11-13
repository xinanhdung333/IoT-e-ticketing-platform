"use client";

import { QRCodeSVG } from "qrcode.react";
import { useCallback, useEffect, useRef, useState } from "react";
import { API_URL } from "@/lib/api";

type Pass = {
  holder: { name: string | null; photo_url: string | null };
  title: string;
  resource: { type: string; id: string };
  dynamic: boolean;
  is_test: boolean;
  status: "active" | "scheduled" | "used" | "expired" | "revoked" | "paused";
  use_count: number;
  max_uses: number;
  remaining_uses: number;
  not_before: string | null;
  expires_at: string;
  valid_for_seconds: number | null;
  first_used_at: string | null;
  code: { value: string; step: number; period: number; expires_in: number } | null;
  server_time: string;
};

const STATUS: Record<Pass["status"], { label: string; tone: string }> = {
  active: { label: "Đang hiệu lực", tone: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30" },
  scheduled: { label: "Chưa đến giờ dùng", tone: "bg-amber-500/15 text-amber-300 ring-amber-500/30" },
  used: { label: "Đã hết lượt", tone: "bg-zinc-500/15 text-zinc-300 ring-zinc-500/30" },
  expired: { label: "Đã hết hạn", tone: "bg-zinc-500/15 text-zinc-300 ring-zinc-500/30" },
  revoked: { label: "Đã bị thu hồi", tone: "bg-red-500/15 text-red-300 ring-red-500/30" },
  paused: { label: "Tạm ngưng - đơn vị phát hành chưa gia hạn", tone: "bg-amber-500/15 text-amber-300 ring-amber-500/30" }
};

const duration = (s: number) => s % 86400 === 0 ? `${s / 86400} ngày` : s % 3600 === 0 ? `${s / 3600} giờ` : `${Math.round(s / 60)} phút`;
const fmt = (iso: string) => new Date(iso).toLocaleString("vi-VN", { dateStyle: "medium", timeStyle: "short" });

export function PassClient({ token }: { token: string }) {
  const [pass, setPass] = useState<Pass | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deadline, setDeadline] = useState(0); // local ms when the current dynamic code rotates
  const [now, setNow] = useState(() => Date.now());
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const load = useCallback(async () => {
    clearTimeout(timer.current);
    try {
      const res = await fetch(`${API_URL}/api/v1/passes/${encodeURIComponent(token)}`, { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(res.status === 404 ? "Không tìm thấy thẻ. Kiểm tra lại đường link." : body?.message ?? "Không tải được thẻ.");
        timer.current = setTimeout(load, 15000);
        return;
      }
      setError(null);
      setPass(body);
      if (body.dynamic && body.code) {
        const ms = body.code.expires_in * 1000;
        setDeadline(Date.now() + ms);
        // Fetch the next code just after the step rolls over; the gate also accepts the previous step for a few seconds.
        timer.current = setTimeout(load, Math.max(1000, ms + 300));
      } else {
        timer.current = setTimeout(load, 60000);
      }
    } catch {
      setError("Mất kết nối. Đang thử lại…");
      timer.current = setTimeout(load, 5000);
    }
  }, [token]);

  useEffect(() => {
    void load();
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    const tick = setInterval(() => setNow(Date.now()), 250);
    return () => { clearTimeout(timer.current); clearInterval(tick); document.removeEventListener("visibilitychange", onVisible); };
  }, [load]);

  const left = pass?.dynamic && pass.code ? Math.max(0, Math.ceil((deadline - now) / 1000)) : 0;
  const period = pass?.code?.period || 30;
  const status = pass ? STATUS[pass.status] : null;
  const initials = (pass?.holder.name ?? "?").split(/\s+/).filter(Boolean).slice(-2).map((w) => w[0]).join("").toUpperCase();

  return (
    <main className="min-h-screen bg-[#0b0b0f] px-4 py-6 text-zinc-100">
      <div className="mx-auto flex max-w-sm flex-col gap-4">
        <header className="flex items-center justify-between text-xs text-zinc-400">
          <span className="font-semibold tracking-wide text-zinc-200">SmartQR Pass</span>
          {pass?.is_test && <span className="rounded bg-amber-500/20 px-2 py-0.5 text-amber-300">TEST</span>}
        </header>

        {error && !pass && <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-6 text-center text-sm text-zinc-300">{error}</div>}
        {!pass && !error && <div className="h-[520px] animate-pulse rounded-3xl bg-zinc-900" />}

        {pass && (
          <section className="overflow-hidden rounded-3xl border border-zinc-800 bg-zinc-900 shadow-2xl">
            {/* Moving band + live clock: a guard can tell a live screen from a screenshot at a glance. */}
            <div className="pass-band h-2 w-full" />
            <div className="flex items-center gap-4 p-5">
              {pass.holder.photo_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={pass.holder.photo_url} alt="" className="h-16 w-16 rounded-2xl object-cover ring-1 ring-zinc-700" referrerPolicy="no-referrer" />
              ) : (
                <div className="grid h-16 w-16 place-items-center rounded-2xl bg-zinc-800 text-lg font-semibold text-zinc-300">{initials}</div>
              )}
              <div className="min-w-0">
                <div className="truncate text-lg font-semibold">{pass.holder.name ?? "Khách"}</div>
                <div className="truncate text-sm text-zinc-400">{pass.title}</div>
                {status && <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-[11px] ring-1 ${status.tone}`}>{status.label}</span>}
              </div>
            </div>

            <div className="mx-5 rounded-2xl bg-white p-4">
              {pass.code ? (
                <QRCodeSVG value={pass.code.value} size={512} level="M" marginSize={1} className="h-auto w-full" />
              ) : (
                <div className="grid aspect-square place-items-center text-center text-sm text-zinc-500">Thẻ không còn dùng được</div>
              )}
            </div>

            <div className="space-y-3 p-5">
              {pass.dynamic && pass.code && (
                <div>
                  <div className="mb-1 flex justify-between text-xs text-zinc-400">
                    <span>Mã tự đổi sau</span>
                    <span className="tabular-nums text-zinc-200">{left}s</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
                    <div className="h-full rounded-full bg-emerald-400 transition-[width] duration-300" style={{ width: `${Math.min(100, (left / period) * 100)}%` }} />
                  </div>
                </div>
              )}
              <div className="flex items-center justify-between text-sm">
                <span className="text-zinc-400">Giờ hiện tại</span>
                <span className="font-mono tabular-nums">{new Date(now).toLocaleTimeString("vi-VN")}</span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-zinc-400">Lượt còn lại</span>
                <span className="tabular-nums">{pass.remaining_uses}/{pass.max_uses}</span>
              </div>
              {pass.valid_for_seconds && !pass.first_used_at ? (
                <div className="flex items-center justify-between text-sm">
                  <span className="text-zinc-400">Thời lượng</span>
                  <span>{duration(pass.valid_for_seconds)} từ lần vào đầu</span>
                </div>
              ) : null}
              <div className="flex items-center justify-between text-sm">
                <span className="text-zinc-400">{pass.valid_for_seconds && !pass.first_used_at ? "Dùng trước" : "Hết hạn"}</span>
                <span>{fmt(pass.expires_at)}</span>
              </div>
              {pass.not_before && pass.status === "scheduled" && (
                <div className="flex items-center justify-between text-sm">
                  <span className="text-zinc-400">Bắt đầu dùng</span>
                  <span>{fmt(pass.not_before)}</span>
                </div>
              )}
              {error && <p className="text-xs text-amber-300">{error}</p>}
            </div>
          </section>
        )}

        <p className="px-2 text-center text-xs leading-relaxed text-zinc-500">
          {pass?.dynamic ? "Mã đổi mỗi 30 giây, ảnh chụp màn hình sẽ không mở được cổng. " : ""}
          Tăng độ sáng màn hình khi quét. Thêm trang này vào màn hình chính để mở nhanh.
        </p>
      </div>
      <style>{`
        .pass-band { background: linear-gradient(90deg,#10b981,#6366f1,#ec4899,#10b981); background-size: 300% 100%; animation: pass-move 3s linear infinite; }
        @keyframes pass-move { from { background-position: 0 0 } to { background-position: 300% 0 } }
      `}</style>
    </main>
  );
}
