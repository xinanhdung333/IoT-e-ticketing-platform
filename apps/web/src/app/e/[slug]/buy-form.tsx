"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Ticket } from "lucide-react";
import { API_URL, api, money } from "@/lib/api";
import { PaymentMethod, PaymentMethodSelect } from "@/components/payment-method-select";
import { getEffectivePrice } from "@smartqr/event-time-validation";

type Tier = { id: string; name: string; price: number; originalPrice?: number; effectivePrice?: number; badge?: string; benefits?: string[] };

export function BuyForm({ slug, price, tiers = [], ctaLabel = "Mua vé ngay", preview = false, promotionMode = false, saleStartsAt, saleEndsAt, saleState: initialSaleState }: { slug: string; price: number; tiers?: Tier[]; ctaLabel?: string; preview?: boolean; promotionMode?: boolean; saleStartsAt?: string | null; saleEndsAt?: string | null; saleState?: "upcoming" | "open" | "closed" }) {
  const availableTiers = tiers.length ? tiers : [{ id: "general", name: "Tiêu chuẩn", price }];
  const [selectedTier, setSelectedTier] = useState(availableTiers[0]);
  const [quantity, setQuantity] = useState(2);
  const [buyerEmail, setBuyerEmail] = useState("buyer@smartqr.vn");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("payos_demo");
  const formRef = useRef<HTMLFormElement>(null);
  const demoPurchaseEnabled = process.env.NEXT_PUBLIC_DEMO_TICKET_PURCHASE_ENABLED === "true";
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (preview) return;
    const timer = window.setInterval(() => setClock(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [preview]);
  const saleState = preview ? "open" : initialSaleState ?? (saleStartsAt && clock < new Date(saleStartsAt).getTime() ? "upcoming" : clock >= new Date(saleEndsAt ?? "").getTime() ? "closed" : "open");
  const selectedPrice = selectedTier.effectivePrice ?? getEffectivePrice(selectedTier, clock);

  useEffect(() => {
    if (preview) return;
    const token = window.localStorage.getItem("smartqr_token");
    if (token) void fetch(`${API_URL}/auth/me`, { headers: { Authorization: `Bearer ${token}` } }).then(res => res.ok ? res.json() : null).then(result => { if (result?.user?.email) setBuyerEmail(result.user.email); }).catch(() => undefined);
  }, [preview]);

  useEffect(() => {
    const syncHash = () => {
      const id = window.location.hash.replace("#ve-", "");
      const tier = availableTiers.find(item => item.id === id);
      if (tier) setSelectedTier(tier);
    };
    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, [tiers]);

  async function submit(formData: FormData, paymentOverride?: "demo_no_gateway") {
    setMessage("");
    if (saleState !== "open") return;
    const buyerName = String(formData.get("buyer_name") ?? "").trim();
    const buyerPhone = String(formData.get("buyer_phone") ?? "").trim();
    const buyerNote = String(formData.get("buyer_note") ?? "").trim();
    const email = buyerEmail.trim();
    if (!buyerName || !email || !buyerPhone) { setMessage("Vui lòng nhập đầy đủ họ tên, email và số điện thoại."); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setMessage("Email nhận vé chưa đúng định dạng."); return; }
    if (buyerPhone.replace(/\D/g, "").length < 9) { setMessage("Số điện thoại cần có ít nhất 9 chữ số."); return; }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) { setMessage("Số vé mỗi lần mua phải từ 1 đến 10."); return; }
    setLoading(true);
    try {
      const result = await api<{ payment_url: string }>(`/e/${slug}/buy`, { method: "POST", body: JSON.stringify({ buyer_name: buyerName, buyer_email: email, buyer_phone: buyerPhone, buyer_note: buyerNote, quantity, ticket_tier: selectedTier.id, payment_method: selectedPrice === 0 ? undefined : paymentOverride ?? paymentMethod }) });
      window.location.href = result.payment_url;
    } catch (error) { setMessage(error instanceof Error ? error.message : "Không tạo được link thanh toán. Vui lòng thử lại."); }
    finally { setLoading(false); }
  }

  return (
    <form ref={formRef} action={preview ? undefined : submit} onSubmit={event => { if (preview) event.preventDefault(); }} className="grid gap-2.5 rounded-xl border border-zinc-200 bg-white p-3 text-zinc-950 shadow-sm sm:p-4">
      <div className="-mx-3 -mt-3 rounded-t-xl bg-zinc-950 px-3 py-2.5 text-white sm:-mx-4 sm:-mt-4 sm:px-4">
        <div className="flex items-center justify-between gap-3"><div><p className="text-[10px] font-semibold uppercase tracking-[.16em] text-fuchsia-400">Vé điện tử · QR check-in</p><h2 className="mt-1 text-sm font-semibold tracking-tight">{promotionMode ? "Nhận mã QR ưu đãi" : "Giá vé từ"}</h2></div>{!promotionMode && <p className="text-right text-xl font-bold tracking-tight">{money(Math.min(...availableTiers.map(tier => tier.effectivePrice ?? tier.price)))} <span className="text-xs font-normal text-zinc-400">/ vé</span></p>}</div>
      </div>

      {message && <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"><AlertCircle size={16} className="mt-0.5 shrink-0" />{message}</div>}
      <div id="chon-ve"><p className="text-xs font-semibold uppercase tracking-wide text-zinc-600">Chọn hạng vé</p><div className="mt-1 grid grid-cols-3 gap-1.5">{availableTiers.map(tier => <button id={`ve-${tier.id}`} key={tier.id} type="button" aria-pressed={selectedTier.id === tier.id} onClick={() => setSelectedTier(tier)} className={`rounded-lg border p-1.5 text-left transition ${selectedTier.id === tier.id ? "border-fuchsia-600 bg-fuchsia-50 text-fuchsia-700" : "border-zinc-200 hover:border-zinc-400"}`}><span className="block truncate text-xs font-semibold">{tier.name}</span>{!promotionMode && <span className="mt-0.5 block text-[10px] text-zinc-500">{money(tier.effectivePrice ?? tier.price)}</span>}</button>)}</div>{selectedTier.badge && <p className="mt-1 text-[10px] text-zinc-500">{selectedTier.badge}</p>}</div>
      <label className="grid gap-1 text-sm font-medium">Họ tên *<input required name="buyer_name" className="field" defaultValue="Khách demo" placeholder="Nhập họ tên người mua" /></label>
      <div className="grid gap-2 sm:grid-cols-2"><label className="grid gap-1 text-sm font-medium">Email nhận vé *<input required name="buyer_email" type="email" className="field" value={buyerEmail} onChange={event => setBuyerEmail(event.target.value)} /></label><label className="grid gap-1 text-sm font-medium">Số điện thoại *<input required name="buyer_phone" className="field" defaultValue="0900000000" inputMode="tel" minLength={9} /></label></div>
      <label className="grid gap-1 text-sm font-medium">Ghi chú<textarea name="buyer_note" className="field min-h-10" placeholder="Yêu cầu hỗ trợ đặc biệt (nếu có)" /></label>
      <div className="flex items-center justify-between rounded-lg bg-fuchsia-50 px-3 py-2"><span className="text-sm font-medium">Số vé</span><div className="flex items-center gap-3"><button type="button" className="grid size-7 place-items-center rounded-full bg-white shadow-sm" onClick={() => setQuantity(value => Math.max(1, value - 1))} aria-label="Giảm số vé">−</button><b>{quantity}</b><button type="button" className="grid size-7 place-items-center rounded-full bg-zinc-950 text-white shadow-sm" onClick={() => setQuantity(value => Math.min(10, value + 1))} aria-label="Tăng số vé">+</button></div></div>
      {selectedTier.price > 0 && <PaymentMethodSelect value={paymentMethod} onChange={setPaymentMethod} />}
      {!promotionMode && <div className="flex justify-between border-t border-dashed border-zinc-200 pt-2.5 text-sm"><span>{selectedPrice === 0 ? "Vé miễn phí" : "Tổng thanh toán"}</span><b className="text-fuchsia-700">{selectedTier.originalPrice && selectedPrice < selectedTier.originalPrice && <span className="mr-2 text-xs font-normal text-zinc-400 line-through">{money(selectedTier.originalPrice * quantity)}</span>}{money(selectedPrice * quantity)}</b></div>}
      <button type={preview ? "button" : "submit"} disabled={loading || saleState !== "open"} className="btn btn-primary w-full">{loading ? "Đang xử lý…" : saleState === "upcoming" ? "Chưa mở bán" : saleState === "closed" ? "Đã đóng bán" : promotionMode ? "Nhận QR ưu đãi" : selectedPrice === 0 ? "Nhận vé miễn phí" : ctaLabel}</button>
      {!preview && demoPurchaseEnabled && selectedPrice > 0 && <button type="button" disabled={loading || saleState !== "open"} onClick={() => { if (formRef.current?.reportValidity()) void submit(new FormData(formRef.current), "demo_no_gateway"); }} className="btn w-full border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100">{loading ? "Đang tạo vé demo…" : "Mua demo không qua cổng thanh toán"}</button>}
    </form>
  );
}

