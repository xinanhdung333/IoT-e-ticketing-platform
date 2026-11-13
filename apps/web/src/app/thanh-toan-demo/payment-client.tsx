"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import { CheckCircle2, Copy, Download, Eye, EyeOff, Loader2, ShieldCheck } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { API_URL, api, money } from "@/lib/api";
import { PaymentMethod, PaymentMethodSelect } from "@/components/payment-method-select";

type PaidTicket = { id: string; qrJwt: string; qrOfflineJwt?: string | null; isUsed: boolean };
type PaidTicketOrder = {
  id: string;
  status: string;
  quantity: number;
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

// One request per MoMo return URL: the first successful call is the only one that receives the one-time API key,
// so React's double-run of effects in development must not send (and drop) a second one.
const momoReturns = new Map<string, Promise<{ paid: boolean; result_code?: unknown; order?: unknown }>>();

export function PaymentClient() {
  const search = useSearchParams();
  const orderId = search.get("order_id") || "";
  const kind = search.get("kind") || "ticket";
  const paymentExpires = search.get("expires") || "";
  const paymentSignature = search.get("signature") || "";
  const gateway = search.get("gateway") || "";
  const paymentStage = search.get("payment_stage") || "initial";
  const isRemainingRentalCheckout = kind === "rental" && paymentStage === "remaining";
  const enableOfflineRsa = search.get("enable_offline_rsa") === "1";
  const [status, setStatus] = useState<"waiting" | "paid" | "error" | "momo_returned">("waiting");
  const [tickets, setTickets] = useState<PaidTicket[]>([]);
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
  const qrImageUrl = useMemo(() => {
    if (!orderId || !paymentExpires || !paymentSignature || gateway || (isRemainingRentalCheckout && paymentMethod !== "payos_demo")) return "";
    const query = new URLSearchParams({
      order_id: orderId,
      kind,
      payment_stage: paymentStage,
      expires: paymentExpires,
      signature: paymentSignature
    });
    if (qrRetry) query.set("retry", String(qrRetry));
    return `/api/payment-qr?${query.toString()}`;
  }, [gateway, isRemainingRentalCheckout, kind, orderId, paymentExpires, paymentMethod, paymentSignature, paymentStage, qrRetry]);
  const backHref = useMemo(() => kind === "rental" ? "/dashboard/rentals" : kind === "api" ? "/thue-api" : "/dashboard/tickets", [kind]);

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
    if (!orderId || !paymentExpires || !paymentSignature || gateway) return;
    const query = new URLSearchParams({ order_id: orderId, kind, payment_stage: paymentStage, expires: paymentExpires, signature: paymentSignature });
    void fetch(`${API_URL}/webhooks/payos-demo/info?${query}`, { cache: "no-store" }).then(r => r.ok ? r.json() : null).then(setPaymentInfo).catch(() => undefined);
  }, [gateway, kind, orderId, paymentExpires, paymentSignature, paymentStage]);

  useEffect(() => {
    if (kind !== "rental" || !orderId) return;
    void api<RentalCheckout>(`/rentals/${orderId}`, { cache: "no-store" }).then(setRental).catch(() => undefined);
  }, [kind, orderId]);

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
        setTickets(((result as PaidTicketOrder).tickets ?? []).filter((ticket) => ticket.qrJwt));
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
          setTickets(((order as PaidTicketOrder).tickets ?? []).filter((ticket) => ticket.qrJwt));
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
      <section className="panel mx-auto max-w-3xl p-8 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-xl bg-zinc-100">
          {status === "waiting" ? <Loader2 className="animate-spin text-zinc-900" /> : <CheckCircle2 className={status === "paid" || status === "momo_returned" ? "text-emerald-600" : "text-red-600"} />}
        </div>
        <h1 className="mt-6 text-3xl font-semibold tracking-tight">{status === "paid" ? "Da thanh toan demo" : status === "error" ? "Thanh toan demo loi" : status === "momo_returned" ? "MoMo da quay ve" : "PayOS DEMO MOCK"}</h1>
        <p className="mt-3 text-zinc-600">Đơn {orderId}. Số tiền được xác nhận từ dữ liệu đơn hàng.</p>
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
        {status === "momo_returned" && <Link href={backHref} className="btn btn-primary mt-5">Ve don hang</Link>}
      </section>

      {status === "paid" && kind === "ticket" && (
        <section className="mx-auto mt-8 max-w-5xl">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-zinc-500">Vé đã phát hành</p>
              <h2 className="mt-1 text-2xl font-semibold tracking-tight">{tickets.length} mã QR check-in</h2>
            </div>
            <Link href="/dashboard/scan" className="btn btn-secondary text-sm">Mở trang quét</Link>
          </div>

          <div className="mt-4 rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm leading-6 text-zinc-600">
            <ShieldCheck className="mr-2 inline text-zinc-900" size={16} />
            QR và chuỗi code đều là JWT ký số, có jti riêng cho từng vé. Mã bị che mặc định, chỉ mở trong thời gian ngắn và sẽ hết hiệu lực ngay sau khi quét thành công.
          </div>

          <div className="mt-6 grid gap-4 md:grid-cols-2">
            {tickets.map((ticket, index) => (
              <TicketCard key={ticket.id} ticket={ticket} index={index + 1} />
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

function TicketCard({ ticket, index }: { ticket: PaidTicket; index: number }) {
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

  function downloadQr() {
    const svg = document.getElementById(qrId);
    if (!svg) return;
    const serialized = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 512;
      canvas.height = 512;
      const context = canvas.getContext("2d");
      if (!context) return;
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const anchor = document.createElement("a");
      anchor.href = canvas.toDataURL("image/png");
      anchor.download = `smartqr-ticket-${index}.png`;
      anchor.click();
      URL.revokeObjectURL(url);
    };
    image.src = url;
  }

  return (
    <article className="panel p-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <b>Vé #{index}</b>
          <p className="mt-1 text-sm text-zinc-500">JWT dùng một lần</p>
        </div>
        <button className="btn btn-secondary text-sm" onClick={() => setRevealed((value) => !value)}>
          {revealed ? <EyeOff size={16} /> : <Eye size={16} />}
          {revealed ? `Ẩn (${left}s)` : "Mở mã"}
        </button>
      </div>

      <div className="mt-5 grid gap-4 sm:grid-cols-[160px_1fr]">
        <div className="relative flex aspect-square items-center justify-center rounded-lg border border-zinc-200 bg-white p-4">
          <div className={revealed ? "" : "blur-md"}>
            <QRCodeSVG id={qrId} value={ticket.qrJwt} size={128} level="H" includeMargin />
          </div>
          {!revealed && <span className="absolute rounded-lg bg-white/90 px-3 py-1 text-xs font-medium text-zinc-700">Đang che</span>}
        </div>
        <div className="grid gap-3">
          <label className="grid gap-2 text-sm font-medium">
            Chuỗi code check vé
            <textarea className="field min-h-24 text-xs" value={revealed ? ticket.qrJwt : "Bấm Mở mã để xem chuỗi JWT"} readOnly />
          </label>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-secondary text-sm" disabled={!revealed} onClick={copyCode}>
              <Copy size={16} />
              Copy code
            </button>
            <button className="btn btn-secondary text-sm" disabled={!revealed} onClick={downloadQr}>
              <Download size={16} />
              Tải QR PNG
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}
