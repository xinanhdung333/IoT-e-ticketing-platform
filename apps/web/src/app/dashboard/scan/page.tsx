"use client";

import { useEffect } from "react";
import { SCANNER_URL } from "@/lib/api";

export default function ScanPage() {
  useEffect(() => {
    window.location.replace(SCANNER_URL);
  }, []);
  return <main className="shell py-8"><div className="panel p-6 text-sm text-zinc-600">Đang mở ứng dụng quét riêng… <a className="underline" href={SCANNER_URL}>Mở máy quét</a></div></main>;
}
