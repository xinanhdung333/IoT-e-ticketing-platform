"use client";

import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Ticket } from "lucide-react";
import { API_URL, api, money } from "@/lib/api";
import { PaymentMethod, PaymentMethodSelect } from "@/components/payment-method-select";
import { getEffectivePrice } from "@smartqr/event-time-validation";

type Tier = { id: string; name: string; price: number; originalPrice?: number; effectivePrice?: number; badge?: string; benefits?: string[] };

export function BuyForm({ slug, price, tiers = [], ctaLabel = "Mua vÃ© ngay", preview = false, promotionMode = false, saleStartsAt, saleEndsAt, saleState: initialSaleState }: { slug: string; price: number; tiers?: Tier[]; ctaLabel?: string; preview?: boolean; promotionMode?: boolean; saleStartsAt?: string | null; saleEndsAt?: string | null; saleState?: "upcoming" | "open" | "closed" }) {
  const availableTiers = tiers.length ? tiers : [{ id: "general", name: "TiÃªu chuáº©n", price }];
  const [selectedTier, setSelectedTier] = useState(availableTiers[0]);
  const [quantity, setQuantity] = useState(2);
  const [buyerEmail, setBuyerEmail] = useState("buyer@smartqr.vn");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("payos_demo");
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

  async function submit(formData: FormData) {
    setMessage("");
    if (saleState !== "open") return;
    const buyerName = String(formData.get("buyer_name") ?? "").trim();
    const buyerPhone = String(formData.get("buyer_phone") ?? "").trim();
    const buyerNote = String(formData.get("buyer_note") ?? "").trim();
    const email = buyerEmail.trim();
    if (!buyerName || !email || !buyerPhone) { setMessage("Vui lÃ²ng nháº­p Ä‘áº§y Ä‘á»§ há» tÃªn, email vÃ  sá»‘ Ä‘iá»‡n thoáº¡i."); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setMessage("Email nháº­n vÃ© chÆ°a Ä‘Ãºng Ä‘á»‹nh dáº¡ng."); return; }
    if (buyerPhone.replace(/\D/g, "").length < 9) { setMessage("Sá»‘ Ä‘iá»‡n thoáº¡i cáº§n cÃ³ Ã­t nháº¥t 9 chá»¯ sá»‘."); return; }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) { setMessage("Sá»‘ vÃ© má»—i láº§n mua pháº£i tá»« 1 Ä‘áº¿n 10."); return; }
    setLoading(true);
    try {
      const result = await api<{ payment_url: string }>(`/e/${slug}/buy`, { method: "POST", body: JSON.stringify({ buyer_name: buyerName, buyer_email: email, buyer_phone: buyerPhone, buyer_note: buyerNote, quantity, ticket_tier: selectedTier.id, payment_method: selectedPrice === 0 ? undefined : paymentMethod }) });
      window.location.href = result.payment_url;
    } catch (error) { setMessage(error instanceof Error ? error.message : "KhÃ´ng táº¡o Ä‘Æ°á»£c link thanh toÃ¡n. Vui lÃ²ng thá»­ láº¡i."); }
    finally { setLoading(false); }
  }

  return (
    <form action={preview ? undefined : submit} onSubmit={event => { if (preview) event.preventDefault(); }} className="grid gap-2.5 rounded-xl border border-zinc-200 bg-white p-3 text-zinc-950 shadow-sm sm:p-4">
      <div className="-mx-3 -mt-3 rounded-t-xl bg-zinc-950 px-3 py-2.5 text-white sm:-mx-4 sm:-mt-4 sm:px-4">
        <div className="flex items-center justify-between gap-3"><div><p className="text-[10px] font-semibold uppercase tracking-[.16em] text-fuchsia-400">VÃ© Ä‘iá»‡n tá»­ Â· QR check-in</p><h2 className="mt-1 text-sm font-semibold tracking-tight">{promotionMode ? "Nháº­n mÃ£ QR Æ°u Ä‘Ã£i" : "GiÃ¡ vÃ© tá»«"}</h2></div>{!promotionMode && <p className="text-right text-xl font-bold tracking-tight">{money(Math.min(...availableTiers.map(tier => tier.effectivePrice ?? tier.price)))} <span className="text-xs font-normal text-zinc-400">/ vÃ©</span></p>}</div>
      </div>

      {message && <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"><AlertCircle size={16} className="mt-0.5 shrink-0" />{message}</div>}
      <div id="chon-ve"><p className="text-xs font-semibold uppercase tracking-wide text-zinc-600">Chá»n háº¡ng vÃ©</p><div className="mt-1 grid grid-cols-3 gap-1.5">{availableTiers.map(tier => <button id={`ve-${tier.id}`} key={tier.id} type="button" aria-pressed={selectedTier.id === tier.id} onClick={() => setSelectedTier(tier)} className={`rounded-lg border p-1.5 text-left transition ${selectedTier.id === tier.id ? "border-fuchsia-600 bg-fuchsia-50 text-fuchsia-700" : "border-zinc-200 hover:border-zinc-400"}`}><span className="block truncate text-xs font-semibold">{tier.name}</span>{!promotionMode && <span className="mt-0.5 block text-[10px] text-zinc-500">{money(tier.effectivePrice ?? tier.price)}</span>}</button>)}</div>{selectedTier.badge && <p className="mt-1 text-[10px] text-zinc-500">{selectedTier.badge}</p>}</div>
      <label className="grid gap-1 text-sm font-medium">Há» tÃªn *<input required name="buyer_name" className="field" defaultValue="KhÃ¡ch demo" placeholder="Nháº­p há» tÃªn ngÆ°á»i mua" /></label>
      <div className="grid gap-2 sm:grid-cols-2"><label className="grid gap-1 text-sm font-medium">Email nháº­n vÃ© *<input required name="buyer_email" type="email" className="field" value={buyerEmail} onChange={event => setBuyerEmail(event.target.value)} /></label><label className="grid gap-1 text-sm font-medium">Sá»‘ Ä‘iá»‡n thoáº¡i *<input required name="buyer_phone" className="field" defaultValue="0900000000" inputMode="tel" minLength={9} /></label></div>
      <label className="grid gap-1 text-sm font-medium">Ghi chÃº<textarea name="buyer_note" className="field min-h-10" placeholder="YÃªu cáº§u há»— trá»£ Ä‘áº·c biá»‡t (náº¿u cÃ³)" /></label>
      <div className="flex items-center justify-between rounded-lg bg-fuchsia-50 px-3 py-2"><span className="text-sm font-medium">Sá»‘ vÃ©</span><div className="flex items-center gap-3"><button type="button" className="grid size-7 place-items-center rounded-full bg-white shadow-sm" onClick={() => setQuantity(value => Math.max(1, value - 1))} aria-label="Giáº£m sá»‘ vÃ©">âˆ’</button><b>{quantity}</b><button type="button" className="grid size-7 place-items-center rounded-full bg-zinc-950 text-white shadow-sm" onClick={() => setQuantity(value => Math.min(10, value + 1))} aria-label="TÄƒng sá»‘ vÃ©">+</button></div></div>
      {selectedTier.price > 0 && <PaymentMethodSelect value={paymentMethod} onChange={setPaymentMethod} />}
      {!promotionMode && <div className="flex justify-between border-t border-dashed border-zinc-200 pt-2.5 text-sm"><span>{selectedPrice === 0 ? "VÃ© miá»…n phÃ­" : "Tá»•ng thanh toÃ¡n"}</span><b className="text-fuchsia-700">{selectedTier.originalPrice && selectedPrice < selectedTier.originalPrice && <span className="mr-2 text-xs font-normal text-zinc-400 line-through">{money(selectedTier.originalPrice * quantity)}</span>}{money(selectedPrice * quantity)}</b></div>}
      <button type={preview ? "button" : "submit"} disabled={loading || saleState !== "open"} className="btn btn-primary w-full">{loading ? "Äang xá»­ lÃ½â€¦" : saleState === "upcoming" ? "ChÆ°a má»Ÿ bÃ¡n" : saleState === "closed" ? "ÄÃ£ Ä‘Ã³ng bÃ¡n" : promotionMode ? "Nháº­n QR Æ°u Ä‘Ã£i" : selectedPrice === 0 ? "Nháº­n vÃ© miá»…n phÃ­" : ctaLabel}</button>
    </form>
  );
}

