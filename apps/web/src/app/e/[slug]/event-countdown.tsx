"use client";

import { useEffect, useState } from "react";

export function EventCountdown({ date }: { date: string }) {
  const [remaining, setRemaining] = useState(0);
  useEffect(() => {
    const update = () => setRemaining(Math.max(0, new Date(date).getTime() - Date.now()));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [date]);
  const seconds = Math.floor(remaining / 1000);
  const items = [[Math.floor(seconds / 86400), "Ngày"], [Math.floor(seconds / 3600) % 24, "Giờ"], [Math.floor(seconds / 60) % 60, "Phút"], [seconds % 60, "Giây"]] as const;
  return <div className="grid max-w-[580px] grid-cols-4 gap-2 sm:gap-3">{items.map(([value, label]) => <div key={label} className="rounded-xl border border-white/15 bg-white/10 px-2 py-3 text-center backdrop-blur sm:px-4 sm:py-4"><b className="block text-2xl font-bold tabular-nums sm:text-4xl">{String(value).padStart(2, "0")}</b><span className="mt-1 block text-[9px] font-semibold uppercase tracking-[.16em] text-zinc-300 sm:text-[10px]">{label}</span></div>)}</div>;
}
