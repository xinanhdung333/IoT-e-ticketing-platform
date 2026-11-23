"use client";

import { useEffect, useRef, useState } from "react";
import { Html5Qrcode } from "html5-qrcode";
import { CheckCircle2, ScanLine, XCircle } from "lucide-react";
import { API_URL } from "../lib/api";

type ShowChoice = { id: string; name: string; status: string; location?: string };
type ScanResult = { valid?: boolean; mode?: string; reason?: string; code?: string; tier?: string; zone?: string | null; format?: string };

export function ShowScanClient() {
  const [shows, setShows] = useState<ShowChoice[]>([]);
  const [showId, setShowId] = useState("");
  const [scanToken, setScanToken] = useState("");
  const [qr, setQr] = useState("");
  const [mode, setMode] = useState<"consume" | "check">("consume");
  const [result, setResult] = useState<ScanResult | null>(null);
  const [message, setMessage] = useState("");
  const [workerShow, setWorkerShow] = useState<{ id: string; name: string; location: string; start_at: string; end_at: string } | null>(null);
  const [workerZone, setWorkerZone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const scanner = useRef<Html5Qrcode | null>(null);

  useEffect(() => {
    const token = window.localStorage.getItem("smartqr_token");
    if (!token) { setMessage("Vui lòng đăng nhập trước khi quét vé."); return; }
    const queryShow = new URLSearchParams(window.location.search).get("show");
    void fetch(`${API_URL}/dashboard?view=shows`, { headers: { Authorization: `Bearer ${token}` }, credentials: "include" })
      .then(async response => {
        if (!response.ok) throw new Error("Không tải được danh sách sự kiện của tài khoản này.");
        const data = await response.json() as { shows?: Array<{ id: string; name: string; status?: string; location?: string }> };
        const items = (data.shows ?? []).map(show => ({ id: show.id, name: show.name, status: show.status ?? "ACTIVE", location: show.location }));
        setShows(items);
        if (queryShow) setShowId(queryShow);
        else if (items.length === 1) setShowId(items[0].id);
        if (!items.length) setMessage("Tài khoản chưa được cấp sự kiện để quét.");
      }).catch(error => setMessage(error instanceof Error ? error.message : "Không kết nối được máy chủ."));
    return () => { void scanner.current?.stop().catch(() => undefined); };
  }, []);

  useEffect(() => {
    if (!showId) return;
    const token = window.localStorage.getItem("smartqr_token");
    if (!token) return;
    void fetch(`${API_URL}/shows/${encodeURIComponent(showId)}/scanner/session`, { method: "POST", headers: { Authorization: `Bearer ${token}`, ...(scanToken ? { "X-Scan-Token": scanToken } : {}) }, credentials: "include" })
      .then(async response => {
        const body = await response.json() as { show?: typeof workerShow; zone?: string | null; message?: string };
        if (!response.ok) { setWorkerShow(null); if (scanToken) setMessage(body.message ?? "Mã quét không có quyền trên sự kiện này."); return; }
        setWorkerShow(body.show ?? null); setWorkerZone(body.zone ?? null); setMessage("");
      }).catch(() => setWorkerShow(null));
  }, [showId, scanToken]);

  async function scan(value = qr) {
    if (!showId || !value.trim()) return;
    const token = window.localStorage.getItem("smartqr_token");
    if (!token) { setMessage("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại."); return; }
    setBusy(true); setResult(null); setMessage("");
    try {
      const response = await fetch(`${API_URL}/shows/${encodeURIComponent(showId)}/scanner/${mode}`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(scanToken ? { "X-Scan-Token": scanToken } : {}) },
        credentials: "include", body: JSON.stringify({ qr_jwt: value.trim(), gate_id: "online" }), signal: AbortSignal.timeout(8000)
      });
      const body = await response.json().catch(() => ({})) as ScanResult & { message?: string };
      if (!response.ok) throw new Error(body.message ?? "Không xác minh được vé.");
      setResult(body);
      setQr("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Mất kết nối. Chưa thể xác nhận vé.");
    } finally { setBusy(false); }
  }

  async function toggleCamera() {
    if (scanner.current) {
      await scanner.current.stop().catch(() => undefined); scanner.current.clear(); scanner.current = null; return;
    }
    const instance = new Html5Qrcode("show-qr-reader"); scanner.current = instance;
    try {
      await instance.start({ facingMode: "environment" }, { fps: 10, qrbox: { width: 250, height: 250 } }, decoded => { void instance.stop().catch(() => undefined); scanner.current = null; setQr(decoded); void scan(decoded); }, () => undefined);
    } catch (error) {
      scanner.current = null;
      setMessage(error instanceof Error ? error.message : "Không mở được camera. Kiểm tra quyền camera của trình duyệt.");
    }
  }

  return <main className="mx-auto min-h-screen w-full max-w-xl px-4 py-6 md:py-10">
    <header className="mb-6"><p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">SmartQR · Quét vé online</p><h1 className="mt-2 text-3xl font-semibold tracking-tight text-zinc-950">Cổng soát vé</h1><p className="mt-2 text-sm text-zinc-600">Quét QR bằng camera. Mất mạng sẽ không được ghi nhận vé vào cổng.</p>{workerShow && <div className="mt-4 rounded-lg border border-zinc-200 bg-white p-4 text-sm"><b>{workerShow.name}</b><p className="text-zinc-600">{workerShow.location}{workerZone ? ` · ${workerZone}` : ""}</p><p className="mt-1 text-xs text-zinc-500">{new Date(workerShow.start_at).toLocaleString("vi-VN")} – {new Date(workerShow.end_at).toLocaleString("vi-VN")}</p></div>}</header>
    <section className="grid gap-4 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm">
      <label className="grid gap-2 text-sm font-medium">Sự kiện<select className="h-11 rounded-lg border border-zinc-200 bg-white px-3" value={showId} onChange={event => setShowId(event.target.value)}><option value="">Chọn sự kiện được cấp quyền</option>{shows.map(show => <option value={show.id} key={show.id}>{show.name}</option>)}</select></label>
      <label className="grid gap-2 text-sm font-medium">Mã nhân viên quét (nếu được chủ sự kiện cấp)<input className="h-11 rounded-lg border border-zinc-200 px-3" type="password" autoComplete="off" value={scanToken} onChange={event => setScanToken(event.target.value)} placeholder="Dán mã quét" /></label>
      <div className="grid grid-cols-2 gap-2 rounded-lg bg-zinc-100 p-1"><button className={`rounded-md py-2 text-sm font-medium ${mode === "consume" ? "bg-white text-zinc-950 shadow-sm" : "text-zinc-600"}`} onClick={() => setMode("consume")}>Quét vào cổng</button><button className={`rounded-md py-2 text-sm font-medium ${mode === "check" ? "bg-white text-zinc-950 shadow-sm" : "text-zinc-600"}`} onClick={() => setMode("check")}>Chỉ kiểm tra</button></div>
      <div id="show-qr-reader" className="overflow-hidden rounded-lg" />
      <button className="inline-flex h-12 items-center justify-center gap-2 rounded-lg bg-zinc-950 px-4 font-medium text-white disabled:opacity-50" onClick={() => void toggleCamera()} disabled={!showId || Boolean(scanToken && !workerShow) || busy}><ScanLine size={18} />Mở camera</button>
      <label className="grid gap-2 text-sm font-medium">Hoặc nhập mã QR<textarea className="min-h-24 rounded-lg border border-zinc-200 p-3 font-mono text-xs" value={qr} onChange={event => setQr(event.target.value)} placeholder="Dán nội dung QR" /></label>
      <button className="h-11 rounded-lg border border-zinc-300 font-medium text-zinc-900 disabled:opacity-50" onClick={() => void scan()} disabled={!showId || !qr.trim() || Boolean(scanToken && !workerShow) || busy}>{busy ? "Đang kiểm tra…" : mode === "check" ? "Kiểm tra vé" : "Xác nhận cho vào"}</button>
    </section>
    {message && <p role="alert" className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">{message}</p>}
    {result && <section role="status" aria-live="assertive" className={`mt-4 rounded-xl border p-5 ${result.valid ? "border-emerald-300 bg-emerald-50 text-emerald-950" : "border-red-300 bg-red-50 text-red-950"}`}><div className="flex items-center gap-3">{result.valid ? <CheckCircle2 size={32} /> : <XCircle size={32} />}<div><h2 className="text-2xl font-bold">{result.valid ? (mode === "check" ? "VÉ HỢP LỆ" : "MỜI VÀO") : "KHÔNG HỢP LỆ"}</h2><p className="mt-1 text-sm">{result.valid ? [result.tier && `Hạng ${result.tier}`, result.zone].filter(Boolean).join(" · ") : result.reason ?? result.code ?? "Vé không hợp lệ"}</p>{result.valid && result.format === "legacy" && <p className="mt-2 text-xs">Vé định dạng cũ · đã quét online</p>}</div></div></section>}
  </main>;
}
