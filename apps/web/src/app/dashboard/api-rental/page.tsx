"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Clock3, Code2, Cpu, CreditCard, ExternalLink, KeyRound, Loader2, PackageOpen, Pencil, RefreshCw, ShieldCheck } from "lucide-react";
import { PaymentMethod, PaymentMethodSelect } from "@/components/payment-method-select";
import { api, money } from "@/lib/api";
import { DashboardData } from "@/lib/dashboard";

type Rental = DashboardData["apiRentals"][number];
const emptyData: DashboardData = { rentals: [], apiRentals: [], shows: [], apiKeys: [], ticketOrders: [], purchasedTicketOrders: [], payouts: [], tickets: [], externalQrCodes: [] };

export default function ApiRentalDashboardPage() {
  const [data, setData] = useState<DashboardData>(emptyData);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const updateRental = (next: Rental) => setData((current) => ({ ...current, apiRentals: current.apiRentals.map((item) => item.id === next.id ? { ...item, ...next } : item) }));

  useEffect(() => {
    let active = true;
    api<DashboardData>("/dashboard?view=api-rentals", { cache: "no-store" })
      .then((result) => { if (active) setData(result); })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : "Không tải được đơn thuê API."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const activeCount = data.apiRentals.filter((item) => item.status === "ACTIVE").length;
  const pendingCount = data.apiRentals.filter((item) => item.status === "PENDING").length;
  const totalQuota = data.apiRentals.reduce((sum, item) => sum + item.quota, 0);

  return <main className="mx-auto min-w-0 max-w-[1200px] py-3 md:py-5">
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between"><div><p className="text-sm font-medium text-zinc-500">Developer subscriptions</p><h1 className="mt-1 text-2xl font-semibold tracking-tight md:text-3xl">Đơn thuê API</h1><p className="mt-2 text-sm text-zinc-600">Theo dõi gói dịch vụ, quota và API key đã được cấp.</p></div><Link href="/dashboard/pages/thue-api" className="btn btn-primary text-sm"><Code2 size={16} />Mua gói mới</Link></div>

    <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4"><Stat icon={Code2} label="Tổng đơn" value={String(data.apiRentals.length)} tone="violet" /><Stat icon={CheckCircle2} label="Đang hoạt động" value={String(activeCount)} tone="emerald" /><Stat icon={Clock3} label="Chờ thanh toán" value={String(pendingCount)} tone="amber" /><Stat icon={ShieldCheck} label="Tổng quota" value={totalQuota.toLocaleString("vi-VN")} tone="blue" /></div>

    {loading && <div className="panel mt-6 flex items-center gap-3 p-5 text-sm text-zinc-600"><Loader2 size={17} className="animate-spin" />Đang tải đơn thuê API...</div>}
    {error && <div className="panel mt-6 border-red-200 bg-red-50 p-5 text-sm text-red-700">{error}</div>}

    {!loading && !error && <section className="mt-6 grid gap-4">
      {data.apiRentals.map((rental) => <RentalCard key={rental.id} rental={rental} onSaved={updateRental} />)}
      {!data.apiRentals.length && <div className="panel grid min-h-80 place-items-center p-8 text-center"><div><div className="mx-auto grid size-12 place-items-center rounded-xl bg-violet-50 text-violet-700"><PackageOpen size={22} /></div><h2 className="mt-4 font-semibold">Chưa có đơn thuê API</h2><p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-zinc-500">Chọn gói Starter hoặc Business để nhận API key và bắt đầu tích hợp.</p><Link href="/dashboard/pages/thue-api" className="btn btn-primary mt-5 text-sm">Xem gói API</Link></div></div>}
    </section>}
  </main>;
}

function Stat({ icon: Icon, label, value, tone }: { icon: typeof Code2; label: string; value: string; tone: "violet" | "emerald" | "amber" | "blue" }) { const color = tone === "violet" ? "bg-violet-50 text-violet-700" : tone === "emerald" ? "bg-emerald-50 text-emerald-700" : tone === "amber" ? "bg-amber-50 text-amber-700" : "bg-blue-50 text-blue-700"; return <div className="panel min-w-0 p-4"><span className={`grid size-8 place-items-center rounded-lg ${color}`}><Icon size={16} /></span><span className="mt-3 block truncate text-xs text-zinc-500">{label}</span><b className="mt-1 block truncate text-xl tracking-tight">{value}</b></div>; }
function Detail({ label, value }: { label: string; value: string }) { return <div><span className="text-xs font-medium uppercase tracking-wide text-zinc-400">{label}</span><p className="mt-1 font-semibold text-zinc-800">{value}</p></div>; }
function Status({ value }: { value: string }) { const style = value === "ACTIVE" ? "bg-emerald-50 text-emerald-700" : value === "PENDING" ? "bg-amber-50 text-amber-700" : "bg-zinc-100 text-zinc-600"; const label = value === "ACTIVE" ? "Đang hoạt động" : value === "PENDING" ? "Chờ thanh toán" : value; return <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${style}`}>{label}</span>; }

function urlProblem(value: string, label: string) {
  if (!value.trim()) return "";
  try { return ["http:", "https:"].includes(new URL(value.trim()).protocol) ? "" : `${label} phải bắt đầu bằng http(s)://`; } catch { return `${label} phải là địa chỉ đầy đủ (https://...)`; }
}

/** One rental: details, inline setup editor and, while unpaid, a payment button. */
function RentalCard({ rental, onSaved }: { rental: Rental; onSaved: (rental: Rental) => void }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ app_name: rental.appName, website: rental.website ?? "", callback_url: rental.callbackUrl ?? "" });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [paying, setPaying] = useState(false);
  const [method, setMethod] = useState<PaymentMethod>("payos_demo");
  const [renewing, setRenewing] = useState(false);
  const [renewMonths, setRenewMonths] = useState(1);
  const monthly = rental.plan === "business" ? 499000 : 199000;
  const until = rental.activeUntil ? new Date(rental.activeUntil) : null;
  const daysLeft = until ? Math.ceil((until.getTime() - Date.now()) / 86400000) : null;
  const expired = rental.status === "ACTIVE" && daysLeft !== null && daysLeft <= 0;

  async function save() {
    const problem = !form.app_name.trim() ? "Tên không được để trống" : urlProblem(form.website, "Website") || urlProblem(form.callback_url, "Webhook URL");
    if (problem) return setNote({ ok: false, text: problem });
    setBusy(true);
    try {
      const saved = await api<Rental>(`/api-rentals/${encodeURIComponent(rental.id)}`, { method: "PATCH", body: JSON.stringify({ app_name: form.app_name.trim(), website: form.website.trim(), callback_url: form.callback_url.trim() }) });
      onSaved(saved);
      setEditing(false);
      setNote({ ok: true, text: "Đã lưu cấu hình." });
    } catch (reason) {
      setNote({ ok: false, text: reason instanceof Error ? reason.message : "Không lưu được." });
    } finally { setBusy(false); }
  }

  async function renew() {
    setBusy(true);
    try {
      const result = await api<{ payment_url: string }>(`/api-rentals/${encodeURIComponent(rental.id)}/renew`, { method: "POST", body: JSON.stringify({ duration: renewMonths, payment_method: method }) });
      window.location.href = new URL(result.payment_url, window.location.origin).toString();
    } catch (reason) {
      setNote({ ok: false, text: reason instanceof Error ? reason.message : "Không tạo được link gia hạn." });
      setBusy(false);
    }
  }

  async function pay() {
    setBusy(true);
    try {
      const result = await api<{ payment_url: string }>(`/api-rentals/${encodeURIComponent(rental.id)}/pay`, { method: "POST", body: JSON.stringify({ payment_method: method }) });
      window.location.href = new URL(result.payment_url, window.location.origin).toString();
    } catch (reason) {
      setNote({ ok: false, text: reason instanceof Error ? reason.message : "Không tạo được link thanh toán." });
      setBusy(false);
    }
  }

  return <article className="panel overflow-hidden">
    <div className="flex flex-col gap-4 border-b border-zinc-200 p-5 md:flex-row md:items-center md:justify-between">
      <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="truncate font-semibold">{rental.appName}</h2>{expired ? <span className="rounded-full bg-red-50 px-2.5 py-1 text-[10px] font-semibold text-red-700">Hết hạn</span> : <Status value={rental.status} />}{!expired && daysLeft !== null && daysLeft <= 7 && rental.status === "ACTIVE" && <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[10px] font-semibold text-amber-700">Còn {daysLeft} ngày</span>}{(rental.hardwareGates ?? 0) > 0 && <span className="inline-flex items-center gap-1 rounded-full bg-zinc-900 px-2.5 py-1 text-[10px] font-semibold text-white"><Cpu size={11} />Gate Kit</span>}</div><p className="mt-1 truncate text-sm text-zinc-500">{rental.website || "Chưa khai báo website"}</p></div>
      <div className="flex flex-wrap gap-2">
        {rental.status === "PENDING" && <button className="btn btn-primary h-9 text-xs" onClick={() => setPaying((v) => !v)}><CreditCard size={14} />Thanh toán</button>}
        {rental.status === "ACTIVE" && <button className={`btn h-9 text-xs ${expired || (daysLeft !== null && daysLeft <= 7) ? "btn-primary" : "btn-secondary bg-white"}`} onClick={() => { setRenewing((v) => !v); setNote(null); }}><RefreshCw size={14} />Gia hạn</button>}
        <button className="btn btn-secondary h-9 bg-white text-xs" onClick={() => { setEditing((v) => !v); setNote(null); }}><Pencil size={14} />Sửa cấu hình</button>
        {rental.status === "ACTIVE" && <Link href="/dashboard/api-keys" className="btn btn-secondary h-9 bg-white text-xs"><KeyRound size={14} />Quản lý key</Link>}
        {rental.status === "ACTIVE" && <Link href="/dashboard/van-hanh" className="btn btn-secondary h-9 bg-white text-xs"><ShieldCheck size={14} />Vận hành</Link>}
        {rental.website && <a href={rental.website} target="_blank" rel="noreferrer" className="btn btn-secondary h-9 bg-white text-xs"><ExternalLink size={14} />Website</a>}
      </div>
    </div>
    {note && <p className={`mx-5 mt-4 rounded-lg border p-3 text-sm ${note.ok ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-red-200 bg-red-50 text-red-700"}`}>{note.text}</p>}
    {paying && rental.status === "PENDING" && <div className="grid gap-3 border-b border-zinc-200 p-5">
      <PaymentMethodSelect value={method} onChange={setMethod} />
      <button className="btn btn-primary w-fit" onClick={() => void pay()} disabled={busy}>{busy ? <Loader2 size={15} className="animate-spin" /> : <CreditCard size={15} />}Thanh toán {money(rental.total)}</button>
    </div>}
    {renewing && rental.status === "ACTIVE" && <div className="grid gap-3 border-b border-zinc-200 p-5">
      <p className="text-sm text-zinc-600">Gia hạn giữ nguyên API key và cấu hình. Thời gian được cộng tiếp từ {until && !expired ? `ngày hết hạn (${until.toLocaleDateString("vi-VN")})` : "hôm nay"}.{rental.pendingRenewalMonths ? ` Đang có yêu cầu gia hạn ${rental.pendingRenewalMonths} tháng chờ thanh toán; tạo mới sẽ thay thế.` : ""}</p>
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Thời hạn gia hạn">
        {[1, 3, 12].map((m) => <button key={m} type="button" role="radio" aria-checked={renewMonths === m} onClick={() => setRenewMonths(m)} className={`rounded-lg border p-3 text-sm ${renewMonths === m ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-200 bg-white"}`}><b className="block">{m} tháng</b><span className={`text-xs ${renewMonths === m ? "text-zinc-300" : "text-zinc-500"}`}>{money(monthly * m)}</span></button>)}
      </div>
      <PaymentMethodSelect value={method} onChange={setMethod} />
      <button className="btn btn-primary w-fit" onClick={() => void renew()} disabled={busy}>{busy ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}Gia hạn {renewMonths} tháng · {money(monthly * renewMonths)}</button>
    </div>}
    {editing && <form className="grid gap-3 border-b border-zinc-200 p-5 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="grid gap-1.5 text-sm font-medium">Tên tổ chức / ứng dụng<input className="field" value={form.app_name} maxLength={120} onChange={(e) => setForm({ ...form, app_name: e.target.value })} /></label>
      <label className="grid gap-1.5 text-sm font-medium">Website<input className="field" value={form.website} placeholder="https://..." onChange={(e) => setForm({ ...form, website: e.target.value })} /></label>
      <label className="grid gap-1.5 text-sm font-medium">Webhook URL<input className="field" value={form.callback_url} placeholder="https://.../webhooks/smartqr" onChange={(e) => setForm({ ...form, callback_url: e.target.value })} /></label>
      <div className="flex gap-2 md:col-span-3">
        <button className="btn btn-primary" disabled={busy}>{busy ? <Loader2 size={15} className="animate-spin" /> : null}Lưu</button>
        <button type="button" className="btn btn-secondary" onClick={() => { setEditing(false); setForm({ app_name: rental.appName, website: rental.website ?? "", callback_url: rental.callbackUrl ?? "" }); }}>Huỷ</button>
      </div>
    </form>}
    <div className="grid gap-5 p-5 sm:grid-cols-2 lg:grid-cols-4"><Detail label="Gói dịch vụ" value={rental.plan.toUpperCase()} /><Detail label="Hết hạn" value={until ? until.toLocaleDateString("vi-VN") : rental.status === "PENDING" ? "Sau khi thanh toán" : `${rental.duration} tháng`} /><Detail label="Quota" value={`${rental.quota.toLocaleString("vi-VN")} lượt`} /><Detail label="Tổng phí" value={money(rental.total)} /></div>
    {(rental.hardwareGates ?? 0) > 0 && <div className="flex flex-col gap-1 border-t border-zinc-200 px-5 py-4 text-sm sm:flex-row sm:items-center sm:justify-between">
      <span className="flex items-center gap-2"><Cpu size={15} /><b>Gate Kit: {rental.hardwareGates} cổng</b><span className="text-zinc-500">({money((rental.hardwareUnitPrice ?? 0) * (rental.hardwareGates ?? 0))})</span></span>
      <span className="text-zinc-600">{rental.status === "PENDING" ? "Giao sau khi thanh toán" : "Đã thanh toán · chờ giao hàng"}{rental.shipping ? ` · ${rental.shipping.name} · ${rental.shipping.phone} · ${rental.shipping.address}` : ""}</span>
    </div>}
    <div className="flex flex-col gap-2 bg-zinc-50 px-5 py-4 text-xs text-zinc-600 sm:flex-row sm:items-center sm:justify-between">
      <span>Webhook: {rental.callbackUrl || "chưa cấu hình"}</span>
      <span>Scopes: {rental.scopes?.length ? rental.scopes.join(" · ") : "Chưa cấp"}</span>
      <span>API key: {rental.apiKeyPrefix ? `${rental.apiKeyPrefix}••••••••` : rental.status === "ACTIVE" ? "Chờ cấp key" : "Cấp sau thanh toán"}</span>
    </div>
  </article>;
}
