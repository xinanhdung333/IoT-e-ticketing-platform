"use client";

import { useEffect } from "react";
import { SCANNER_URL } from "@/lib/api";

export default function ScanPage() {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const destination = params.has("show")
      ? `${SCANNER_URL}/?show=${encodeURIComponent(params.get("show") ?? "")}`
      : SCANNER_URL;
    window.location.replace(destination);
  }, []);
  const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const destination = params?.has("show") ? `${SCANNER_URL}/?show=${encodeURIComponent(params.get("show") ?? "")}` : SCANNER_URL;
  return <main className="shell py-8"><div className="panel p-6 text-sm text-zinc-600">Đang mở ứng dụng quét riêng… <a className="underline" href={destination}>Mở máy quét</a></div></main>;
}
