"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, Cpu, KeyRound, Loader2, Minus, Plus } from "lucide-react";
import { api, money } from "@/lib/api";
import { PaymentMethod, PaymentMethodSelect } from "@/components/payment-method-select";
import { durations, hardwarePlan, isPlan, PlanKey, plans, scopeOptions } from "../plans";

const STEPS = ["Gói & thời hạn", "Cấu hình tích hợp", "Thanh toán"] as const;

function urlError(value: string, label: string) {
  if (!value.trim()) return "";
  try {
    const url = new URL(value.trim());
    return ["http:", "https:"].includes(url.protocol) ? "" : `${label} phải bắt đầu bằng http:// hoặc https://`;
  } catch {
    return `${label} phải là địa chỉ đầy đủ, ví dụ https://...`;
  }
}

/** SePay-style checkout: plan → setup → payment, one step at a time. */
export function PurchaseWizard() {
  const params = useSearchParams();
  const initial = params.get("plan");
  const [step, setStep] = useState(0);
  // Gate Kit = Business plan + hardware gates shipped to the customer.
  const [kit, setKit] = useState(initial === "gatekit");
  const [plan, setPlan] = useState<PlanKey>(initial === "gatekit" ? "business" : isPlan(initial) ? initial : "starter");
  const [gates, setGates] = useState(1);
  const [ship, setShip] = useState({ name: "", phone: "", address: "", note: "" });
  const [months, setMonths] = useState(1);
  const [appName, setAppName] = useState("");
  const [website, setWebsite] = useState("");
  const [callbackUrl, setCallbackUrl] = useState("");
  const [scopes, setScopes] = useState<string[]>(scopeOptions.map((s) => s.value));
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("payos_demo");
  const [error, setError] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Red border + message under the field; the message clears as soon as the field is edited.
  const field = (key: string) => ({ id: `f-${key}`, "aria-invalid": Boolean(errors[key]), className: `field ${errors[key] ? "border-red-400 ring-1 ring-red-200" : ""}` });
  const clear = (key: string) => errors[key] && setErrors(({ [key]: _gone, ...rest }) => rest);
  const hint = (key: string) => errors[key] ? <span className="text-xs font-normal text-red-600">{errors[key]}</span> : null;
  const [submitting, setSubmitting] = useState(false);

  const selected = plans[plan];
  const hardwareTotal = kit ? gates * hardwarePlan.unitPrice : 0;
  const total = selected.price * months + hardwareTotal;
  const choose = (key: PlanKey, withKit: boolean) => { setPlan(key); setKit(withKit); };

  function next() {
    setError("");
    if (step === 1) {
      const found: Record<string, string> = {};
      if (!appName.trim()) found.appName = "Nhập tên tổ chức / ứng dụng.";
      if (urlError(website, "Website")) found.website = urlError(website, "Website");
      if (urlError(callbackUrl, "Webhook URL")) found.callbackUrl = urlError(callbackUrl, "Webhook URL");
      if (!scopes.length) found.scopes = "Chọn ít nhất một quyền cho API key.";
      if (kit) {
        if (!ship.name.trim()) found.shipName = "Nhập tên người nhận.";
        if (!/^(\+84|0)\d{9,10}$/.test(ship.phone.replace(/[\s.]/g, ""))) found.shipPhone = "Số điện thoại 10 số, bắt đầu bằng 0 (hoặc +84).";
        if (ship.address.trim().length < 10) found.shipAddress = "Ghi đủ số nhà, đường, phường, quận, tỉnh (ít nhất 10 ký tự).";
      }
      setErrors(found);
      const first = Object.keys(found)[0];
      if (first) {
        setError(`Còn ${Object.keys(found).length} mục cần sửa (đánh dấu đỏ bên dưới).`);
        document.getElementById(`f-${first}`)?.focus();
        return;
      }
    }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  async function pay() {
    setError("");
    setSubmitting(true);
    try {
      const result = await api<{ payment_url: string }>("/api-rentals", {
        method: "POST",
        body: JSON.stringify({
          app_name: appName.trim(), website: website.trim(), callback_url: callbackUrl.trim(), plan, duration: months, scopes, payment_method: paymentMethod,
          ...(kit ? { hardware_gates: gates, shipping: { name: ship.name.trim(), phone: ship.phone.replace(/[\s.]/g, ""), address: ship.address.trim(), note: ship.note.trim() } } : {})
        })
      });
      window.location.href = new URL(result.payment_url, window.location.origin).toString();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không tạo được đơn thuê API.");
      setSubmitting(false);
    }
  }

  return (
    <main className="shell !w-[calc(100%-32px)] !max-w-[960px] min-w-0 py-8 md:py-10">
      <Link href="/dashboard/pages/thue-api" className="inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-900"><ArrowLeft size={15} />Bảng giá</Link>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight md:text-3xl">Mua gói API</h1>

      <div className="mt-6 grid grid-cols-3 gap-2" role="list" aria-label="Các bước">
        {STEPS.map((label, i) => (
          <div key={label} role="listitem" className="grid gap-2">
            <div className={`h-1.5 rounded-full ${i <= step ? "bg-zinc-900" : "bg-zinc-200"}`} />
            <span className={`flex items-center gap-1.5 text-xs font-medium ${i === step ? "text-zinc-900" : i < step ? "text-zinc-600" : "text-zinc-400"}`}>
              {i < step ? <Check size={13} /> : <span className="tabular-nums">{i + 1}.</span>}{label}
            </span>
          </div>
        ))}
      </div>

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[1fr_300px]">
        <section className="panel grid gap-5 p-5 md:p-6">
          {error && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}

          {step === 0 && <>
            <h2 className="font-semibold">Chọn gói</h2>
            <div className="grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label="Gói">
              {(Object.keys(plans) as PlanKey[]).map((key) => {
                const item = plans[key];
                const active = plan === key && !kit;
                return (
                  <button key={key} type="button" role="radio" aria-checked={active} onClick={() => choose(key, false)}
                    className={`rounded-xl border p-4 text-left transition ${active ? "border-zinc-900 ring-2 ring-zinc-900" : "border-zinc-200 hover:border-zinc-400"}`}>
                    <div className="flex items-center justify-between"><b>{item.label}</b>{active && <Check size={16} />}</div>
                    <p className="mt-1 text-xl font-bold">{money(item.price)}<span className="text-sm font-normal text-zinc-500">/tháng</span></p>
                    <p className="mt-1 text-xs text-zinc-500">{item.quota.toLocaleString("vi-VN")} QR/tháng · {item.rate}</p>
                  </button>
                );
              })}
              <button type="button" role="radio" aria-checked={kit} onClick={() => choose("business", true)}
                className={`rounded-xl border p-4 text-left transition ${kit ? "border-zinc-900 ring-2 ring-zinc-900" : "border-dashed border-zinc-300 hover:border-zinc-400"}`}>
                <div className="flex items-center justify-between"><b className="flex items-center gap-1.5"><Cpu size={15} />{hardwarePlan.label}</b>{kit && <Check size={16} />}</div>
                <p className="mt-1 text-xl font-bold">{money(hardwarePlan.unitPrice)}<span className="text-sm font-normal text-zinc-500">/cổng</span></p>
                <p className="mt-1 text-xs text-zinc-500">Business + bộ cổng ESP32, Laptop Gateway</p>
              </button>
            </div>
            {kit && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-zinc-50 p-4">
                <div><b className="text-sm">Số cổng</b><p className="text-xs text-zinc-500">Mỗi cổng: ESP32 + đầu đọc QR + OLED + relay. Trả 1 lần, giao tận nơi.</p></div>
                <div className="flex items-center gap-2">
                  <button type="button" className="btn btn-secondary h-9 w-9 justify-center p-0" aria-label="Bớt 1 cổng" onClick={() => setGates((g) => Math.max(1, g - 1))} disabled={gates <= 1}><Minus size={15} /></button>
                  <span className="w-8 text-center text-lg font-semibold tabular-nums" aria-live="polite">{gates}</span>
                  <button type="button" className="btn btn-secondary h-9 w-9 justify-center p-0" aria-label="Thêm 1 cổng" onClick={() => setGates((g) => Math.min(hardwarePlan.maxGates, g + 1))} disabled={gates >= hardwarePlan.maxGates}><Plus size={15} /></button>
                </div>
              </div>
            )}
            <h2 className="font-semibold">Thời hạn gói API{kit ? " (Business)" : ""}</h2>
            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Thời hạn">
              {durations.map((d) => (
                <button key={d.months} type="button" role="radio" aria-checked={months === d.months} onClick={() => setMonths(d.months)}
                  className={`rounded-lg border p-3 text-sm transition ${months === d.months ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-200 hover:border-zinc-400"}`}>
                  <b className="block">{d.label}</b><span className={`text-xs ${months === d.months ? "text-zinc-300" : "text-zinc-500"}`}>{money(selected.price * d.months)}{kit ? " + phần cứng" : ""}</span>
                </button>
              ))}
            </div>
          </>}

          {step === 1 && <>
            <h2 className="font-semibold">Cấu hình tích hợp</h2>
            <p className="-mt-3 text-sm text-zinc-500">Có thể sửa lại sau trong mục Đơn thuê API.</p>
            <label className="grid gap-1.5 text-sm font-medium">Tên tổ chức / ứng dụng *
              <input {...field("appName")} value={appName} onChange={(e) => { setAppName(e.target.value); clear("appName"); }} placeholder="Công ty TNHH Sự kiện Hà Nội" maxLength={120} autoFocus />{hint("appName")}
            </label>
            <label className="grid gap-1.5 text-sm font-medium">Website
              <input {...field("website")} value={website} onChange={(e) => { setWebsite(e.target.value); clear("website"); }} placeholder="https://checkin.hanoievent.vn" />{hint("website")}
            </label>
            <label className="grid gap-1.5 text-sm font-medium">Webhook URL {plan === "starter" && <span className="text-xs font-normal text-amber-700">(webhook chỉ gửi ở gói Business)</span>}
              <input {...field("callbackUrl")} value={callbackUrl} onChange={(e) => { setCallbackUrl(e.target.value); clear("callbackUrl"); }} placeholder="https://api.hanoievent.vn/webhooks/smartqr" />{hint("callbackUrl")}
              <span className="text-xs font-normal text-zinc-500">SmartQR gửi sự kiện tới đây: lượt quét, cảnh báo, gia hạn…</span>
            </label>
            <fieldset className="grid gap-2">
              <legend className="text-sm font-medium">Quyền của API key</legend>
              {scopeOptions.map((scope) => {
                const on = scopes.includes(scope.value);
                return (
                  <label key={scope.value} className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm ${on ? "border-zinc-900" : "border-zinc-200"}`}>
                    <input type="checkbox" className="mt-0.5" checked={on} onChange={() => { setScopes((cur) => on ? cur.filter((x) => x !== scope.value) : [...cur, scope.value]); clear("scopes"); }} />
                    <span><b>{scope.label}</b> <code className="text-xs text-zinc-400">{scope.value}</code><span className="block text-xs text-zinc-500">{scope.hint}</span></span>
                  </label>
                );
              })}
              {hint("scopes")}
            </fieldset>
            {kit && (
              <fieldset className="grid gap-3 rounded-lg border border-zinc-200 p-4">
                <legend className="px-1 text-sm font-medium">Giao phần cứng ({gates} cổng)</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1.5 text-sm font-medium">Người nhận *<input {...field("shipName")} value={ship.name} maxLength={120} onChange={(e) => { setShip({ ...ship, name: e.target.value }); clear("shipName"); }} placeholder="Nguyễn Văn A" />{hint("shipName")}</label>
                  <label className="grid gap-1.5 text-sm font-medium">Số điện thoại *<input {...field("shipPhone")} inputMode="tel" value={ship.phone} onChange={(e) => { setShip({ ...ship, phone: e.target.value }); clear("shipPhone"); }} placeholder="0912 345 678" />{hint("shipPhone")}</label>
                </div>
                <label className="grid gap-1.5 text-sm font-medium">Địa chỉ giao *<input {...field("shipAddress")} value={ship.address} maxLength={300} onChange={(e) => { setShip({ ...ship, address: e.target.value }); clear("shipAddress"); }} placeholder="Số nhà, đường, phường, quận, tỉnh" />{hint("shipAddress")}</label>
                <label className="grid gap-1.5 text-sm font-medium">Ghi chú<input className="field" value={ship.note} maxLength={300} onChange={(e) => setShip({ ...ship, note: e.target.value })} placeholder="Giờ nhận hàng, cần lắp đặt…" /></label>
              </fieldset>
            )}
          </>}

          {step === 2 && <>
            <h2 className="font-semibold">Xác nhận & thanh toán</h2>
            <dl className="grid gap-2 rounded-lg border border-zinc-200 p-4 text-sm">
              {[["Tổ chức", appName], ["Website", website || "—"], ["Webhook", callbackUrl || "—"], ["Quyền", scopes.join(", ")],
                ...(kit ? [["Phần cứng", `${gates} cổng Gate Kit`], ["Giao tới", `${ship.name} · ${ship.phone} · ${ship.address}`]] : [])].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4"><dt className="text-zinc-500">{k}</dt><dd className="min-w-0 break-all text-right font-medium">{v}</dd></div>
              ))}
            </dl>
            <PaymentMethodSelect value={paymentMethod} onChange={setPaymentMethod} />
            <p className="text-xs text-zinc-500">Sau khi thanh toán, API key hiện ra <b>một lần duy nhất</b>; hãy lưu lại ngay.</p>
          </>}

          <div className="flex justify-between gap-2 border-t border-zinc-100 pt-4">
            {step > 0 ? <button type="button" className="btn btn-secondary" onClick={() => { setError(""); setStep(step - 1); }} disabled={submitting}><ArrowLeft size={15} />Quay lại</button> : <span />}
            {step < STEPS.length - 1
              ? <button type="button" className="btn btn-primary" onClick={next}>Tiếp tục<ArrowRight size={15} /></button>
              : <button type="button" className="btn btn-primary" onClick={() => void pay()} disabled={submitting}>{submitting ? <Loader2 size={15} className="animate-spin" /> : <KeyRound size={15} />}Thanh toán {money(total)}</button>}
          </div>
        </section>

        <aside className="panel grid gap-3 p-5 text-sm lg:sticky lg:top-24">
          <h2 className="font-semibold">Đơn hàng</h2>
          <div className="flex justify-between"><span className="text-zinc-500">Gói</span><b>{kit ? `${hardwarePlan.label} (Business)` : selected.label}</b></div>
          <div className="flex justify-between"><span className="text-zinc-500">Đơn giá</span><span>{money(selected.price)}/tháng</span></div>
          <div className="flex justify-between"><span className="text-zinc-500">Thời hạn</span><span>{months} tháng</span></div>
          <div className="flex justify-between"><span className="text-zinc-500">Hạn mức</span><span>{selected.quota.toLocaleString("vi-VN")} QR/tháng</span></div>
          {kit && <div className="flex justify-between"><span className="text-zinc-500">Phần cứng</span><span>{gates} × {money(hardwarePlan.unitPrice)}</span></div>}
          <div className="mt-1 flex justify-between border-t border-zinc-100 pt-3 text-base"><span>Tổng</span><b>{money(total)}</b></div>
        </aside>
      </div>
    </main>
  );
}
