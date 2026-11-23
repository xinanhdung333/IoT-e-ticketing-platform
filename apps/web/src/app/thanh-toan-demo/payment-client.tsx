"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import { Building2, CalendarDays, Check, CheckCircle2, Copy, Download, Eye, EyeOff, FileText, Loader2, ShieldCheck, Ticket, UserRound } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { API_URL, api, money } from "@/lib/api";
import { PaymentMethod, PaymentMethodSelect } from "@/components/payment-method-select";

type PaidTicket = { id: string; qrJwt: string; qrOfflineJwt?: string | null; isUsed: boolean };
type PaidTicketOrder = {
  id: string;
  status: string;
  quantity: number;
  totalAmount?: number;
  ticketTier?: string;
  buyerName?: string;
  createdAt?: string;
  show?: { name?: string; location?: string; startAt?: string };
  tickets?: PaidTicket[];
};
type PaidApiRental = {
  id: string;
  status: string;
  api_key_once?: string;
  apiKeyPrefix?: string;
};
type RentalCheckout = { id: string; type: "RENT" | "BUY"; total: number; depositAmount: number; remainingAmount: number; remainingPaidAmount: number; remainingPaymentStatus: string; product?: { name: string }; quantity: number; duration: number };
type PaymentInfo = { bank_name: string; account_number: string; account_name: string; amount: number };

// Vé: viền răng cưa hai bên + khuyết tròn ở đường đứt nét (chỉ từ md trở lên).
const ticketCss = `
.sq-ticket-wrap{filter:drop-shadow(0 14px 22px rgba(60,30,150,.22))}
.sq-ticket{border-radius:18px;background:#fff;
-webkit-mask-image:radial-gradient(circle 6px at 0 11px,#0000 97%,#000),radial-gradient(circle 6px at 100% 11px,#0000 97%,#000);
mask-image:radial-gradient(circle 6px at 0 11px,#0000 97%,#000),radial-gradient(circle 6px at 100% 11px,#0000 97%,#000);
-webkit-mask-size:100% 22px,100% 22px;mask-size:100% 22px,100% 22px;
-webkit-mask-repeat:repeat-y,repeat-y;mask-repeat:repeat-y,repeat-y;
-webkit-mask-composite:source-in;mask-composite:intersect}
@media (min-width:768px){.sq-ticket{
-webkit-mask-image:radial-gradient(circle 6px at 0 11px,#0000 97%,#000),radial-gradient(circle 6px at 100% 11px,#0000 97%,#000),radial-gradient(circle 11px at 58.7% 0,#0000 97%,#000),radial-gradient(circle 11px at 58.7% 100%,#0000 97%,#000);
mask-image:radial-gradient(circle 6px at 0 11px,#0000 97%,#000),radial-gradient(circle 6px at 100% 11px,#0000 97%,#000),radial-gradient(circle 11px at 58.7% 0,#0000 97%,#000),radial-gradient(circle 11px at 58.7% 100%,#0000 97%,#000);
-webkit-mask-size:100% 22px,100% 22px,100% 100%,100% 100%;mask-size:100% 22px,100% 22px,100% 100%,100% 100%;
-webkit-mask-repeat:repeat-y,repeat-y,no-repeat,no-repeat;mask-repeat:repeat-y,repeat-y,no-repeat,no-repeat}}
`;

// One request per MoMo return URL: the first successful call is the only one that receives the one-time API key,
// so React's double-run of effects in development must not send (and drop) a second one.
const momoReturns = new Map<string, Promise<{ paid: boolean; result_code?: unknown; order?: unknown }>>();

export function PaymentClient() {
  const search = useSearchParams();
  const orderId = search.get("order_id") || "";
  const kind = search.get("kind") || "ticket";
  const paymentExpires = search.get("expires") || "";
  const paymentSignature = search.get("signature") || "";
  const freeTicketExpires = search.get("expires") || "";
  const freeTicketSignature = search.get("signature") || "";
  const gateway = search.get("gateway") || "";
  const isFreeOrder = search.get("free") === "1";
  const paymentStage = search.get("payment_stage") || "initial";
  const isRemainingRentalCheckout = kind === "rental" && paymentStage === "remaining";
  const enableOfflineRsa = search.get("enable_offline_rsa") === "1";
  const [status, setStatus] = useState<"waiting" | "paid" | "error" | "momo_returned">("waiting");
  const [tickets, setTickets] = useState<PaidTicket[]>([]);
  const [ticketOrder, setTicketOrder] = useState<PaidTicketOrder | null>(null);
  const [apiKeyOnce, setApiKeyOnce] = useState("");
  const [message, setMessage] = useState("");
  const [rental, setRental] = useState<RentalCheckout | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | null>(null);
  const [switchingMethod, setSwitchingMethod] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [qrImageSrc, setQrImageSrc] = useState("");
  const [qrError, setQrError] = useState("");
  const [qrRetry, setQrRetry] = useState(0);
  const [paymentInfo, setPaymentInfo] = useState<PaymentInfo | null>(null);
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [recoveryMessage, setRecoveryMessage] = useState("");
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const qrImageUrl = useMemo(() => {
    if (!orderId || !paymentExpires || !paymentSignature || gateway || isFreeOrder || (kind === "ticket" && status === "paid") || (isRemainingRentalCheckout && paymentMethod !== "payos_demo")) return "";
    const query = new URLSearchParams({
      order_id: orderId,
      kind,
      payment_stage: paymentStage,
      expires: paymentExpires,
      signature: paymentSignature
    });
    if (qrRetry) query.set("retry", String(qrRetry));
    return `/api/payment-qr?${query.toString()}`;
  }, [gateway, isFreeOrder, isRemainingRentalCheckout, kind, orderId, paymentExpires, paymentMethod, paymentSignature, paymentStage, qrRetry, status]);
  const backHref = useMemo(() => kind === "rental" ? "/dashboard/rentals" : kind === "api" ? "/thue-api" : "/dashboard/tickets", [kind]);
  const paidTicketView = status === "paid" && kind === "ticket";

  async function requestTicketRecovery() {
    setRecoveryLoading(true);
    setRecoveryMessage("");
    try {
      const response = await fetch(`${API_URL}/e/orders/${encodeURIComponent(orderId)}/recover`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: recoveryEmail }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof result.message === "string" ? result.message : "Không gửi được link lấy vé.");
      setRecoveryMessage(result.message ?? "Nếu email khớp đơn vé, link lấy vé sẽ được gửi đến hộp thư.");
    } catch (cause) {
      setRecoveryMessage(cause instanceof Error ? cause.message : "Không gửi được link lấy vé.");
    } finally {
      setRecoveryLoading(false);
    }
  }

  useEffect(() => {
    if (!qrImageUrl) {
      setQrImageSrc("");
      setQrError("");
      return;
    }

    const controller = new AbortController();
    let objectUrl = "";
    setQrImageSrc("");
    setQrError("");

    void fetch(qrImageUrl, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          let message = `Không tải được mã VietQR (HTTP ${response.status}).`;
          try {
            const payload = await response.json() as { message?: unknown };
            if (typeof payload.message === "string") message = payload.message;
          } catch {
            // Keep the HTTP status message when the server did not return JSON.
          }
          throw new Error(message);
        }

        if (!response.headers.get("content-type")?.toLowerCase().includes("image/png")) {
          throw new Error("Máy chủ không trả về ảnh PNG VietQR hợp lệ.");
        }

        const image = await response.blob();
        if (!image.size) throw new Error("Máy chủ trả về ảnh VietQR rỗng.");
        objectUrl = URL.createObjectURL(image);
        setQrImageSrc(objectUrl);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setQrError(error instanceof Error ? error.message : "Không thể tải mã VietQR.");
      });

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [qrImageUrl]);

  useEffect(() => {
    if (!orderId || !paymentExpires || !paymentSignature || gateway || isFreeOrder) return;
    const query = new URLSearchParams({ order_id: orderId, kind, payment_stage: paymentStage, expires: paymentExpires, signature: paymentSignature });
    void fetch(`${API_URL}/webhooks/payos-demo/info?${query}`, { cache: "no-store" }).then(r => r.ok ? r.json() : null).then(setPaymentInfo).catch(() => undefined);
  }, [gateway, isFreeOrder, kind, orderId, paymentExpires, paymentSignature, paymentStage]);

  useEffect(() => {
    if (kind !== "rental" || !orderId) return;
    void api<RentalCheckout>(`/rentals/${orderId}`, { cache: "no-store" }).then(setRental).catch(() => undefined);
  }, [kind, orderId]);

  useEffect(() => {
    if (!isFreeOrder || kind !== "ticket" || !orderId) return;
    let active = true;
    const query = new URLSearchParams({ expires: freeTicketExpires, signature: freeTicketSignature });
    void api<PaidTicketOrder>(`/webhooks/payos-demo/info?order_id=${encodeURIComponent(orderId)}&kind=ticket&payment_stage=initial&${query}`, { cache: "no-store" }).then(order => {
      if (!active) return;
      const paidOrder = (order as PaidTicketOrder & { order?: PaidTicketOrder }).order ?? order as PaidTicketOrder;
      if (paidOrder.status !== "PAID") throw new Error("??n v? ch?a ???c thanh to?n.");
      setTicketOrder(paidOrder);
      setTickets((paidOrder.tickets ?? []).filter(ticket => ticket.qrJwt));
      setStatus(paidOrder.status === "PAID" ? "paid" : "error");
    }).catch(error => { if (active) { setStatus("error"); setMessage(error instanceof Error ? error.message : "Kh?ng t?i ???c v?."); } });
    return () => { active = false; };
  }, [freeTicketExpires, freeTicketSignature, isFreeOrder, kind, orderId]);

  async function switchPaymentMethod(method: PaymentMethod) {
    setPaymentMethod(method);
  }

  async function continuePayment() {
    if (!paymentMethod) return;
    if (paymentMethod === "payos_demo") {
      await confirmDemoPayment();
      return;
    }
    setSwitchingMethod(true);
    try {
      const result = await api<{ payment_demo_url: string }>(`/rentals/${orderId}/pay-remaining`, { method: "POST", body: JSON.stringify({ payment_method: paymentMethod }) });
      window.location.assign(result.payment_demo_url);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Không thể đổi phương thức thanh toán."); } finally { setSwitchingMethod(false); }
  }

  async function confirmDemoPayment() {
    setConfirming(true);
    try {
      if (kind === "rental" && paymentStage === "remaining") {
        await api(`/rentals/${orderId}/pay-remaining/confirm-demo`, { method: "POST", body: "{}" });
        setStatus("paid");
        setMessage("Thanh toán phần còn lại đã được ghi nhận trong chế độ demo.");
        return;
      }
      const result = await api<PaidTicketOrder | unknown>("/webhooks/payos-demo", {
        method: "POST",
        headers: { "X-Payment-Expires": paymentExpires, "X-Payment-Signature": paymentSignature },
        body: JSON.stringify({ order_id: orderId, kind, payment_stage: paymentStage })
      });
      if (kind === "ticket" && result && typeof result === "object" && "tickets" in result) {
        const order = result as PaidTicketOrder;
        setTicketOrder(order);
        setTickets((order.tickets ?? []).filter((ticket) => ticket.qrJwt));
      }
      if (kind === "api" && result && typeof result === "object" && "api_key_once" in result) {
        const rawKey = String((result as PaidApiRental).api_key_once ?? "");
        setApiKeyOnce(rawKey);
        if (enableOfflineRsa && rawKey) {
          try {
            const enableResponse = await fetch(`${API_URL}/api/v1/gates/tenant-settings/enable-offline`, {
              method: "POST",
              headers: { "x-api-key": rawKey }
            });
            if (!enableResponse.ok) {
              setMessage("Da tao API key thanh cong, nhung bat che do RSA that bai. Ban co the tu bat lai sau trong Developer Console tai dashboard/api-keys.");
            }
          } catch {
            setMessage("Da tao API key thanh cong, nhung bat che do RSA that bai. Ban co the tu bat lai sau trong Developer Console tai dashboard/api-keys.");
          }
        }
      }
      setStatus("paid");
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "Không thể xác nhận thanh toán demo.");
    } finally {
      setConfirming(false);
    }
  }

  useEffect(() => {
    if (gateway !== "momo") return;
    // MoMo appends its signed result to this URL. Forward it so the backend can verify and mark the order paid
    // (on localhost MoMo's server-to-server IPN cannot reach us).
    const fields = ["partnerCode", "orderId", "requestId", "amount", "orderInfo", "orderType", "transId", "resultCode", "message", "payType", "responseTime", "extraData", "signature"];
    const result = Object.fromEntries(fields.map((name) => [name, search.get(name) ?? ""]));
    if (!result.signature) {
      setStatus("momo_returned");
      setMessage("Đã quay lại từ MoMo nhưng không có kết quả giao dịch. Kiểm tra trạng thái đơn trong dashboard.");
      return;
    }
    let active = true;
    let pending = momoReturns.get(result.signature);
    if (!pending) {
      pending = api<{ paid: boolean; result_code?: unknown; order?: unknown }>("/webhooks/momo/return", { method: "POST", body: JSON.stringify(result) });
      momoReturns.set(result.signature, pending);
    }
    pending
      .then((response) => {
        if (!active) return;
        if (!response.paid) {
          setStatus("error");
          setMessage(`MoMo báo giao dịch chưa thành công: ${result.message || `mã ${result.resultCode}`}. Bạn có thể thanh toán lại trong mục Đơn thuê API.`);
          return;
        }
        const order = response.order;
        if (kind === "ticket" && order && typeof order === "object" && "tickets" in order) {
          const ticketOrder = order as PaidTicketOrder;
          setTicketOrder(ticketOrder);
          setTickets((ticketOrder.tickets ?? []).filter((ticket) => ticket.qrJwt));
        }
        if (kind === "api" && order && typeof order === "object" && "api_key_once" in order) {
          setApiKeyOnce(String((order as PaidApiRental).api_key_once ?? ""));
        }
        setStatus("paid");
        setMessage("Thanh toán MoMo thành công, đơn hàng đã được cập nhật.");
      })
      .catch((error) => {
        if (!active) return;
        setStatus("error");
        setMessage(error instanceof Error ? error.message : "Không xác nhận được kết quả MoMo.");
      });
    return () => { active = false; };
  }, [gateway, kind, search]);

  return (
    <main className="shell py-16">
      {paidTicketView && <div aria-hidden="true" className="fixed inset-0 -z-10 bg-gradient-to-b from-white to-[#f4f1fd]" />}
      <section className={paidTicketView ? "mx-auto max-w-3xl text-center" : "panel mx-auto max-w-3xl p-8 text-center"}>
        <div className={paidTicketView ? "mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[#e6e0fa] shadow-[0_4px_14px_rgba(91,45,224,.18)]" : "mx-auto flex h-14 w-14 items-center justify-center rounded-xl bg-zinc-100"}>
          {status === "waiting" ? <Loader2 className="animate-spin text-zinc-900" /> : <CheckCircle2 size={paidTicketView ? 22 : 24} className={status === "paid" || status === "momo_returned" ? (paidTicketView ? "text-[#2f7d6b]" : "text-emerald-600") : "text-red-600"} />}
        </div>
        <h1 className={`${paidTicketView ? "mt-3.5 text-[26px] font-bold" : "mt-6 text-3xl font-semibold"} tracking-tight`}>{status === "paid" ? "Đã thanh toán demo" : status === "error" ? "Thanh toán demo lỗi" : status === "momo_returned" ? "MoMo đã quay về" : "PayOS DEMO MOCK"}</h1>
        <p className={`${paidTicketView ? "mt-2 text-[13px] text-zinc-800" : "mt-3 text-zinc-600"}`}>Đơn {orderId}. Số tiền được xác nhận từ dữ liệu đơn hàng.</p>
        {paidTicketView && (
          <span className="mt-3.5 inline-flex items-center gap-2 rounded-full bg-[#e5f6ee] py-1.5 pl-2 pr-3 text-[11.5px] font-semibold text-zinc-800">
            <span className="grid size-5 place-items-center rounded-full bg-gradient-to-br from-violet-600 to-emerald-400 text-white"><Check size={11} strokeWidth={3.5} /></span>
            Thanh toán thành công <b className="text-zinc-500">•</b> Vé đã được phát hành
          </span>
        )}
        {kind === "rental" && rental && (rental.type === "BUY" ? <div className="mx-auto mt-6 max-w-xl rounded-xl border border-zinc-200 bg-zinc-50 p-5 text-left"><p className="font-semibold">{rental.product?.name} · {rental.quantity} sản phẩm</p><div className="mt-4 flex justify-between border-t border-zinc-200 pt-3 text-sm"><span className="font-medium">Tổng tiền đơn mua</span><b className="text-xl text-amber-700">{money(rental.total)}</b></div></div> : <div className="mx-auto mt-6 max-w-xl rounded-xl border border-zinc-200 bg-zinc-50 p-5 text-left"><p className="font-semibold">{rental.product?.name} · {rental.quantity} thiết bị · {rental.duration} tháng</p>{isRemainingRentalCheckout ? <div className="mt-4 grid gap-3 text-sm"><div className="flex justify-between"><span className="text-zinc-500">Giá trị đơn thuê</span><b>{money(rental.total)}</b></div><div className="flex justify-between"><span className="text-zinc-500">Tiền cọc đã trả</span><b className="text-emerald-700">− {money(rental.depositAmount)}</b></div><div className="flex justify-between border-t border-zinc-200 pt-3"><span className="font-medium">Phần còn phải trả</span><b className="text-xl text-amber-700">{money(rental.remainingAmount)}</b></div></div> : <div className="mt-4 grid gap-3 text-sm"><div className="flex justify-between"><span className="text-zinc-500">Tổng giá trị đơn thuê</span><b>{money(rental.total)}</b></div><div className="flex justify-between border-t border-zinc-200 pt-3"><span className="font-medium">Tiền cọc cần thanh toán</span><b className="text-xl text-amber-700">{money(rental.depositAmount)}</b></div></div>}</div>)}
        {isRemainingRentalCheckout && <div className="mx-auto mt-4 max-w-xl text-left"><PaymentMethodSelect value={paymentMethod} onChange={(value) => void switchPaymentMethod(value)} /><button type="button" disabled={!paymentMethod || switchingMethod || confirming} aria-busy={switchingMethod || confirming} onClick={() => void continuePayment()} className="btn btn-primary mt-4 w-full">{switchingMethod || confirming ? <Loader2 aria-hidden="true" className="animate-spin" size={16} /> : null}{switchingMethod ? "Đang chuyển sang cổng thanh toán..." : confirming ? "Đang xác nhận demo..." : paymentMethod === "payos_demo" ? "Xác nhận thanh toán demo" : "Thanh toán phần còn lại"}</button>{!paymentMethod && <p className="mt-2 text-sm font-medium text-amber-700">Vui lòng chọn phương thức thanh toán để tiếp tục.</p>}</div>}
        {qrImageUrl && status === "waiting" && (
          <div className="mx-auto mt-6 max-w-xl rounded-xl border border-zinc-200 bg-white p-5 text-left">
            <h2 className="text-lg font-semibold tracking-tight">Quét mã VietQR</h2>
            {qrError ? (
              <div className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                <p>{qrError}</p>
                <button type="button" className="btn btn-secondary mt-3 text-sm" onClick={() => setQrRetry((value) => value + 1)}>
                  Thử tải lại mã QR
                </button>
              </div>
            ) : qrImageSrc ? (
              <img src={qrImageSrc} alt="Mã VietQR thanh toán" className="mx-auto mt-4 aspect-square w-64 max-w-full rounded-lg border border-zinc-200 object-contain" />
            ) : (
              <div role="status" className="mx-auto mt-4 flex aspect-square w-64 max-w-full items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-sm text-zinc-500">
                Đang tải mã VietQR...
              </div>
            )}
            {paymentInfo && <div className="mt-4 grid gap-2 rounded-lg bg-zinc-50 p-4 text-sm"><div className="flex justify-between gap-4"><span className="text-zinc-500">Ngân hàng</span><b>{paymentInfo.bank_name}</b></div><div className="flex justify-between gap-4"><span className="text-zinc-500">Chủ tài khoản</span><b>{paymentInfo.account_name || "Tài khoản nhận thanh toán"}</b></div><div className="flex justify-between gap-4"><span className="text-zinc-500">Số tài khoản</span><b className="font-mono">{paymentInfo.account_number}</b></div><div className="flex justify-between gap-4 border-t border-zinc-200 pt-2"><span className="font-medium">Số tiền</span><b className="text-lg text-amber-700">{money(paymentInfo.amount)}</b></div></div>}
            <p className="mt-4 text-sm leading-6 text-zinc-600">Mã được tạo theo số tiền đơn hàng và tài khoản nhận chung của admin cấu hình trong env. Đây là luồng PayOS demo: chuyển khoản không được đối soát tự động, trạng thái đơn vẫn được mô phỏng.</p>
            {!isRemainingRentalCheckout && <button type="button" disabled={confirming} aria-busy={confirming} onClick={() => void confirmDemoPayment()} className="btn btn-primary mt-4 w-full">{confirming && <Loader2 aria-hidden="true" className="animate-spin" size={16} />}{confirming ? "Đang xác nhận demo..." : "Xác nhận thanh toán demo"}</button>}
          </div>
        )}
        {message && <p className="mt-4 rounded-lg bg-zinc-50 p-3 text-sm text-zinc-600">{message}</p>}
        {status === "momo_returned" && <Link href={backHref} className="btn btn-primary mt-5">Về đơn hàng</Link>}
        {kind === "ticket" && orderId && status !== "paid" && (
          <div className="mx-auto mt-6 max-w-md rounded-lg border border-zinc-200 bg-white p-4 text-left">
            <p className="text-sm font-semibold">Không còn link hoặc email vé?</p>
            <p className="mt-1 text-xs leading-5 text-zinc-500">Nhập email đã dùng khi đặt vé để gửi lại link truy cập.</p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input type="email" autoComplete="email" value={recoveryEmail} onChange={event => setRecoveryEmail(event.target.value)} className="field min-w-0 flex-1" placeholder="email@example.com" />
              <button type="button" disabled={recoveryLoading || !recoveryEmail.includes("@")} onClick={() => void requestTicketRecovery()} className="btn btn-secondary justify-center">{recoveryLoading ? <Loader2 size={15} className="animate-spin" /> : null}Gửi lại link</button>
            </div>
            {recoveryMessage && <p role="status" className="mt-2 text-xs text-zinc-600">{recoveryMessage}</p>}
          </div>
        )}
      </section>

      {status === "paid" && kind === "ticket" && (
        <section className="mx-auto mt-7 max-w-3xl">
          <style>{ticketCss}</style>
          <div className="grid gap-5">
            {tickets.map((ticket, index) => (
              <TicketCard key={ticket.id} ticket={ticket} order={ticketOrder} orderId={orderId} index={index + 1} />
            ))}
          </div>
        </section>
      )}

      {status === "paid" && kind === "api" && apiKeyOnce && (
        <section className="panel mx-auto mt-8 max-w-3xl p-6">
          <p className="text-sm font-medium text-zinc-500">API key đã cấp</p>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight">Lưu raw key ngay bây giờ</h2>
          <div className="mt-4 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            <ShieldCheck className="mt-0.5 shrink-0" size={18} />
            <p>Đây là lần duy nhất bạn nhìn thấy key này. SmartQR không lưu key đầy đủ, kể cả admin cũng không thể xem lại. Nếu rời trang trước khi lưu, bạn sẽ phải cấp lại (rotate) key mới trong Developer Console.</p>
          </div>
          <p className="mt-3 text-sm leading-6 text-zinc-600">
            SmartQR chỉ hiển thị raw API key một lần. Sau đó dashboard chỉ còn prefix để theo dõi.
          </p>
          <div className="mt-4 grid gap-3 rounded-lg border border-zinc-200 bg-zinc-50 p-4">
            <code className="break-all text-sm font-semibold text-zinc-900">{apiKeyOnce}</code>
            <button className="btn btn-secondary w-fit text-sm" onClick={() => void navigator.clipboard.writeText(apiKeyOnce)}>
              <Copy size={16} />
              Copy API key
            </button>
          </div>
          <Link href="/thue-api" className="btn btn-primary mt-5 w-fit">Về Thuê API</Link>
        </section>
      )}

      {status === "paid" && kind === "api" && !apiKeyOnce && paymentStage === "renewal" && (
        <section className="panel mx-auto mt-8 max-w-3xl p-6 text-center">
          <h2 className="text-2xl font-semibold tracking-tight">Đã gia hạn gói API</h2>
          <p className="mt-3 text-sm leading-6 text-zinc-600">API key và cấu hình giữ nguyên; ngày hết hạn mới hiện trong mục Đơn thuê API.</p>
          <Link href="/dashboard/api-rental" className="btn btn-primary mt-5">Xem Đơn thuê API</Link>
        </section>
      )}

      {status === "paid" && kind === "api" && !apiKeyOnce && paymentStage !== "renewal" && (
        <section className="panel mx-auto mt-8 max-w-3xl p-6 text-center">
          <h2 className="text-2xl font-semibold tracking-tight">Đơn thuê API đã active</h2>
          <p className="mt-3 text-sm leading-6 text-zinc-600">
            Raw API key chỉ hiển thị một lần lúc vừa paid. Dashboard vẫn lưu prefix để theo dõi quota và trạng thái.
          </p>
          <Link href="/thue-api" className="btn btn-primary mt-5">Về Thuê API</Link>
        </section>
      )}

      {status === "paid" && kind !== "api" && (kind !== "ticket" || !tickets.length) && (
        <div className="mt-8 text-center">
          <Link href={backHref} className="btn btn-primary">Về dashboard</Link>
        </div>
      )}
    </main>
  );
}

function TicketCard({ ticket, order, orderId, index }: { ticket: PaidTicket; order: PaidTicketOrder | null; orderId: string; index: number }) {
  const [revealed, setRevealed] = useState(false);
  const [left, setLeft] = useState(0);
  const qrId = `paid-ticket-${ticket.id}`;

  useEffect(() => {
    if (!revealed) return;
    setLeft(20);
    const timer = window.setInterval(() => {
      setLeft((value) => {
        if (value <= 1) {
          setRevealed(false);
          window.clearInterval(timer);
          return 0;
        }
        return value - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [revealed]);

  async function copyCode() {
    await navigator.clipboard.writeText(ticket.qrJwt);
  }

  function downloadTicket() {
    if (!revealed) return;
    const svg = document.getElementById(qrId);
    if (!svg) return;
    const source = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml;charset=utf-8" }));
    const qr = new Image();
    qr.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 1600;
      canvas.height = 700;
      const ctx = canvas.getContext("2d");
      if (!ctx) { URL.revokeObjectURL(source); return; }
      ctx.fillStyle = "#f5f3ff";
      ctx.fillRect(0, 0, 1600, 700);
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.roundRect(40, 40, 1520, 620, 28);
      ctx.fill();
      ctx.fillStyle = "#7c3aed";
      ctx.fillRect(40, 40, 1520, 9);
      ctx.fillStyle = "#5b21b6";
      ctx.font = "800 58px Arial, sans-serif";
      ctx.fillText("omm", 100, 142);
      ctx.font = "600 19px Arial, sans-serif";
      ctx.fillText("by SmartQR", 255, 137);
      ctx.fillStyle = "#18181b";
      ctx.font = "700 34px Arial, sans-serif";
      ctx.fillText(order?.show?.name || "Vé sự kiện", 100, 210, 850);
      ctx.fillStyle = "#52525b";
      ctx.font = "600 23px Arial, sans-serif";
      ctx.fillText(`${timeLabel}${timeLabel ? "  •  " : ""}${dateLabel}`, 150, 280);
      ctx.font = "400 19px Arial, sans-serif";
      ctx.fillText(order?.show?.location || "Địa điểm sẽ được cập nhật", 150, 310, 820);
      ctx.fillText(`Hạng vé: ${order?.ticketTier || "Tiêu chuẩn"}`, 150, 375);
      ctx.fillText(`Họ tên: ${order?.buyerName || "Khách mời"}`, 150, 425, 820);
      ctx.fillText(`Mã đơn: ${order?.id || orderId}`, 150, 475, 820);
      ctx.fillStyle = "#ede9fe";
      ctx.beginPath();
      ctx.roundRect(100, 520, 290, 44, 22);
      ctx.fill();
      ctx.fillStyle = "#5b21b6";
      ctx.font = "700 16px Arial, sans-serif";
      ctx.fillText(`VÉ #${index}  •  ${shortCode}`, 120, 548);
      ctx.setLineDash([10, 10]);
      ctx.strokeStyle = "#a78bfa";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(1080, 70);
      ctx.lineTo(1080, 630);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#5b21b6";
      ctx.font = "700 21px Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("MÃ QR CHECK-IN", 1315, 115);
      ctx.fillStyle = "#fff";
      ctx.fillRect(1190, 140, 250, 250);
      ctx.drawImage(qr, 1190, 140, 250, 250);
      ctx.fillStyle = "#18181b";
      for (const bar of code39Bars(shortCode)) ctx.fillRect(1120 + bar.x * 1.2, 415, bar.width * 1.2, 38);
      ctx.fillStyle = "#52525b";
      ctx.font = "600 15px Arial, sans-serif";
      ctx.fillText(`MÃ VÉ ${shortCode}`, 1315, 495);
      ctx.font = "400 13px Arial, sans-serif";
      ctx.fillText("Quét mã này tại cổng check-in", 1315, 525);
      ctx.fillText("Mỗi vé chỉ sử dụng một lần", 1315, 550);
      ctx.fillText(`Phát hành: ${issuedDate}  ·  ${issuedTime}`, 1315, 575);
      ctx.textAlign = "start";
      const link = document.createElement("a");
      link.download = `smartqr-ticket-${shortCode}.png`;
      link.href = canvas.toDataURL("image/png");
      link.click();
      URL.revokeObjectURL(source);
    };
    qr.onerror = () => URL.revokeObjectURL(source);
    qr.src = source;
  }
  const eventDate = order?.show?.startAt ? new Date(order.show.startAt) : null;
  const dateLabel = eventDate && Number.isFinite(eventDate.getTime())
    ? new Intl.DateTimeFormat("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Asia/Ho_Chi_Minh" }).format(eventDate)
    : "Thông tin sự kiện";
  const timeLabel = eventDate && Number.isFinite(eventDate.getTime())
    ? new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Ho_Chi_Minh" }).format(eventDate)
    : "";
  const shortCode = ticket.id.replace(/-/g, "").slice(-12).toUpperCase();
  const issuedAt = order?.createdAt && Number.isFinite(new Date(order.createdAt).getTime()) ? new Date(order.createdAt) : new Date();
  const issuedDate = new Intl.DateTimeFormat("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Asia/Ho_Chi_Minh" }).format(issuedAt);
  const issuedTime = new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Ho_Chi_Minh" }).format(issuedAt);
  const orderCode = order?.id || orderId;
  const shortOrder = orderCode.length > 14 ? `${orderCode.slice(0, 14)}...` : orderCode;

  return (
    <article className="sq-ticket-wrap">
      <div className="sq-ticket grid md:grid-cols-[1.42fr_1fr]">
        <div className="relative px-7 py-6 md:pl-8 md:pr-7">
          <span aria-hidden="true" className="absolute inset-y-3.5 right-0 hidden border-r-2 border-dashed border-violet-600 md:block" />
          <div className="flex items-end gap-1.5"><span className="text-[34px] font-extrabold leading-none tracking-[-.06em] text-violet-700">omm</span><span className="pb-0.5 text-xs font-medium text-zinc-700">by SmartQR</span></div>
          <div className="mt-[18px] grid gap-3.5 text-[13.5px] text-zinc-800">
            <TicketRow icon={<CalendarDays size={18} />} className="text-[17px] font-bold text-zinc-900">{`${timeLabel}${timeLabel ? " • " : ""}${dateLabel}`}</TicketRow>
            <TicketRow icon={<Building2 size={18} />} className="font-semibold">{order?.show?.location || "Địa điểm sẽ được cập nhật"}</TicketRow>
            <TicketRow icon={<Ticket size={18} />} className="font-medium">{`Hạng vé: ${order?.ticketTier || "Tiêu chuẩn"}`}</TicketRow>
            <TicketRow icon={<UserRound size={18} />} className="font-medium">{`Họ tên: ${order?.buyerName || "Khách mời"}`}</TicketRow>
            <TicketRow icon={<FileText size={18} />} className="font-medium">{`Mã đơn: ${shortOrder}`}</TicketRow>
          </div>
          <span className="mt-4 inline-block rounded-full bg-violet-700 px-3 py-1 text-[11.5px] font-semibold text-white">Vé #{index} • JWT dùng một lần</span>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className="inline-flex items-center gap-1.5 rounded-lg border-[1.5px] border-violet-700 bg-white px-3.5 py-2 text-xs font-semibold text-violet-700 hover:bg-violet-50" onClick={() => setRevealed(value => !value)}>{revealed ? <EyeOff size={15} /> : <Eye size={15} />}{revealed ? `Ẩn mã (${left}s)` : "Mở mã"}</button>
            <button type="button" disabled={!revealed} className="inline-flex items-center gap-1.5 rounded-lg border-[1.5px] border-violet-700 bg-violet-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-50" onClick={downloadTicket}><Download size={15} />Tải vé PNG</button>
            <button type="button" disabled={!revealed} className="inline-flex items-center gap-1.5 rounded-lg border-[1.5px] border-[#ebe9f2] bg-[#ebe9f2] px-3.5 py-2 text-xs font-semibold text-zinc-800 hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-50" onClick={copyCode}><Copy size={15} />Copy code</button>
          </div>
        </div>
        <div className="flex flex-col items-center justify-center border-t-2 border-dashed border-violet-600 bg-[linear-gradient(180deg,#a893f0_0,#e7e2fb_6px,#e7e2fb_100%)] px-5 pb-5 pt-7 text-center md:border-t-0">
          <p className="text-xs font-bold tracking-[.08em] text-violet-800">MÃ QR CHECK-IN</p>
          <div className="relative mt-3 rounded-lg bg-white p-2">
            <div className={revealed ? "" : "pointer-events-none select-none opacity-20 blur-[7px]"}><QRCodeSVG id={qrId} value={ticket.qrJwt} size={136} level="H" /></div>
            {!revealed && <button type="button" onClick={() => setRevealed(true)} className="absolute inset-0 grid place-content-center gap-1 rounded-lg bg-white/75 text-xs font-semibold text-violet-800"><Eye size={18} className="mx-auto" />Mở mã</button>}
          </div>
          <Code39Barcode value={shortCode} />
          <p className="mt-2 text-[11.5px] font-bold text-zinc-900">Quét tại cổng để check-in</p>
          <p className="mt-1 max-w-[190px] text-[9.5px] leading-[1.35] text-zinc-600">Mã này chỉ có hiệu lực 1 lần • Sẽ hết hiệu lực sau khi quét.</p>
          <p className="mt-2.5 text-[9.5px] text-zinc-600">Phát hành: {issuedDate} • {issuedTime} • Không chuyển nhượng</p>
        </div>
      </div>
    </article>
  );
}

function TicketRow({ icon, className = "", children }: { icon: React.ReactNode; className?: string; children: React.ReactNode }) {
  return <div className={`flex items-center gap-3 ${className}`}><span className="shrink-0 text-zinc-600">{icon}</span><span className="min-w-0 truncate">{children}</span></div>;
}

const CODE39: Record<string, string> = {
  "0": "nnnwwnwnn", "1": "wnnwnnnnw", "2": "nnwwnnnnw", "3": "wnwwnnnnn", "4": "nnnwwnnnw",
  "5": "wnnwwnnnn", "6": "nnwwwnnnn", "7": "nnnwnnwnw", "8": "wnnwnnwnn", "9": "nnwwnnwnn",
  A: "wnnnnwnnw", B: "nnwnnwnnw", C: "wnwnnwnnn", D: "nnnnwwnnw", E: "wnnnwwnnn", F: "nnwnwwnnn",
  "*": "nwnnwnwnn"
};

function code39Bars(value: string) {
  const chars = `*${value.toUpperCase()}*`;
  const bars: Array<{ x: number; width: number }> = [];
  let x = 10;
  for (const [charIndex, char] of [...chars].entries()) {
    const pattern = CODE39[char];
    if (!pattern) continue;
    for (let i = 0; i < pattern.length; i += 1) {
      const width = pattern[i] === "w" ? 3 : 1;
      if (i % 2 === 0) bars.push({ x, width });
      x += width;
    }
    if (charIndex < chars.length - 1) x += 1;
  }
  return bars;
}

function Code39Barcode({ value }: { value: string }) {
  const bars = code39Bars(value);
  const width = bars.length ? Math.max(...bars.map(bar => bar.x + bar.width)) + 10 : 1;
  return <svg aria-label={`Barcode mã ${value}`} role="img" viewBox={`0 0 ${width} 40`} className="mt-2 h-9 w-44 max-w-full" preserveAspectRatio="xMidYMid meet">
    {bars.map((bar, index) => <rect key={index} x={bar.x} y="0" width={bar.width} height="27" fill="#18181b" />)}
    <text x={width / 2} y="38" textAnchor="middle" fontSize="8" fontFamily="monospace" letterSpacing="1">{value}</text>
  </svg>;
}
