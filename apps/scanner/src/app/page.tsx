"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { ScannerClient } from "./scanner-client";
import { ShowScanClient } from "./show-scan-client";

function ScannerContent() {
  const search = useSearchParams();
  if (search.has("show")) return <ShowScanClient />;
  return <ScannerClient />;
}

export default function ScannerPage() {
  return <Suspense fallback={<main className="min-h-screen p-6 text-sm text-zinc-600">Đang mở máy quét…</main>}><ScannerContent /></Suspense>;
}
