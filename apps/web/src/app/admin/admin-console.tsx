"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { BarChart3, ChevronDown, ChevronUp, Copy, Database, FileText, History, KeyRound, Loader2, Package, Radio, Save, ShieldCheck, ShoppingBag, Ticket, Truck, Users } from "lucide-react";
import { API_URL, money, StaticPage } from "@/lib/api";
import { AdminShell } from "./admin-resource-page";

type AdminData = {
  summary?: { counts: Record<string, number>; revenue: { total: number; payout: number; fee: number } };
  users: Array<{ id: string; email: string; role: string; createdAt: string }>;
  products: Array<{ id: string; slug: string; name: string; type: string; priceSell: number; priceRentMonth: number; stock: number; images?: string[] }>;
  orders: Array<{
    id: string; type: string; status: string; quantity: number; duration: number;
    rentFee: number; depositFee: number; installFee: number; total: number;
    startDate: string | null; paymentDueAt: string | null; depositAmount: number;
    depositPercent: number; remainingAmount: number; remainingPaidAmount: number;
    remainingPaymentStatus: string; remainingPaidAt: string | null; depositRefundedAt: string | null;
    shippingAddress: unknown; gateIds: unknown; damageNotes: string | null; createdAt: string; updatedAt: string;
    user?: { id: string; email: string; fullName: string | null; phone: string | null; addressLine: string | null };
    product?: { id: string; name: string; slug: string; type: string; productType: string | null };
  }>;
  shows: Array<{ id: string; slug: string; name: string; status: string; soldTickets: number; totalTickets: number; ticketPrice: number; installationStatus: string; scannerCount: number; offlineKeyStatus: "PENDING" | "READY" | "FAILED"; installationNote?: string | null; apiKeys?: Array<{ prefix: string; status: string; revokeAt?: string | null }>; gateDevices?: Array<{ gateId: string; status: string; maxOfflineMinutes: number; lastSyncAt: string | null; revokedAt: string | null }>; owner?: { email: string } }>;
  tickets: Array<{ id: string; status: string; quantity: number; totalAmount: number; payoutAmount: number; show: { id: string; name: string }; tickets: Array<{ id: string; jti: string; isUsed: boolean }> }>;
  scanAnomalies: { since: string; failed_attempts: number; repeated_tids: Array<{ tid: string; count: number }>; events: Array<{ tid: string | null; showId: string | null; gateId: string; scannedAt: string; result: string; reason: string | null }> } | null;
  apiKeys: Array<{ id: string; prefix: string; quota: number; userId: string; rentalId: string | null; scopes: string[]; rateLimit: number; createdAt: string; user?: { email: string }; rental?: { appName: string; plan: string } | null }>;
  vouchers?: Array<{ id: string; name: string; description: string; status: string; discountType: string; discountValue: number | null; startsAt: string; endsAt: string; stores: Array<{ name: string; address: string }>; owner: { email: string; fullName: string | null } }>;
  staticPages: StaticPage[];
  activityLogs: Array<{
    id: string;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    method?: string | null;
    path?: string | null;
    ip?: string | null;
    metadata?: Record<string, unknown> | null;
    createdAt: string;
    user?: { email: string; role: string };
  }>;
};
type ActivityPage = { items: AdminData["activityLogs"]; total?: number; page?: number; pageSize?: number; totalPages?: number };

const emptyData: AdminData = { users: [], products: [], orders: [], shows: [], tickets: [], scanAnomalies: null, apiKeys: [], staticPages: [], activityLogs: [] };
const ADMIN_CACHE_TTL_MS = 30_000;
const adminDataCache = new Map<string, { expiresAt: number; data: Partial<AdminData> }>();
export function invalidateAdminDataCache() { adminDataCache.clear(); }
const tabs = [
  ["activityLogs", "Lịch sử", History, "Hoạt động của user"],
  ["staticPages", "Trang tĩnh", FileText, "Menu, ảnh, nội dung quảng cáo"],
  ["products", "Sản phẩm", Package, "Giá, tồn kho, thiết bị"],
  ["orders", "Đơn hàng", Database, "Thuê hộp và mua linh kiện"],
  ["shows", "Show", Radio, "White-label events"],
  ["tickets", "Vé", Ticket, "Đơn vé và lượt quét"],
  ["scanAnomalies", "An ninh quét", ShieldCheck, "Quét sai, lặp và cổng lệch sự kiện"],
  ["apiKeys", "API Keys", KeyRound, "Cấp key cho cổng quét"],
  ["users", "Users", Users, "Tài khoản hệ thống"],
  ["vouchers", "Voucher", Ticket, "Duyệt chiến dịch voucher"]
] as const;
type AdminSection = "overview" | (typeof tabs)[number][0];
const sectionTitles: Record<AdminSection, string> = {
  overview: "Tổng quan quản trị",
  activityLogs: "Lịch sử hoạt động",
  staticPages: "Trang tĩnh & menu",
  products: "Sản phẩm",
  orders: "Đơn hàng",
  shows: "Show",
  tickets: "Vé",
  scanAnomalies: "Theo dõi bất thường quét vé",
  apiKeys: "API keys",
  users: "Người dùng",
  vouchers: "Duyệt chiến dịch voucher"
};
function formatRemaining(value: string, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((new Date(value).getTime() - now) / 1000));
  if (seconds <= 0) return "đã hết hạn";
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${hours} giờ ${minutes % 60} phút`;
  return `${minutes} phút ${seconds % 60} giây`;
}

export function AdminConsole({ initialTab = "overview" }: { initialTab?: AdminSection }) {
  const [token, setToken] = useState("");
  const [data, setData] = useState<AdminData>(emptyData);
  const [tab] = useState<AdminSection>(initialTab);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [onceKey, setOnceKey] = useState("");
  const [onceKeyContext, setOnceKeyContext] = useState<{ showId: string; kind: "scan-key" | "device-token" } | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const saved = window.localStorage.getItem("smartqr_token") ?? "";
    setToken(saved);
    if (saved) void load(saved);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const adminUser = useMemo(() => data.users.find((user) => user.role === "ADMIN"), [data.users]);

  async function request<T>(path: string, init?: RequestInit, overrideToken = token): Promise<T> {
    const method = init?.method?.toUpperCase() ?? "GET";
    let csrfToken: string | undefined;
    if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
      const csrfResponse = await fetch(`${API_URL}/api/csrf-token`, {
        credentials: "include",
        signal: AbortSignal.timeout(10000)
      });
      if (!csrfResponse.ok) throw new Error("Không lấy được CSRF token.");
      csrfToken = (await csrfResponse.json() as { token?: string }).token;
      if (!csrfToken) throw new Error("CSRF token không hợp lệ.");
    }
    const res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
        ...(overrideToken ? { Authorization: `Bearer ${overrideToken}` } : {}),
        ...(init?.headers ?? {})
      },
      credentials: "include",
      signal: init?.signal ?? AbortSignal.timeout(10000)
    });
    if (res.status === 204) return undefined as T;
    if (res.status === 401) {
      // Session (6h JWT) expired: go back to login for every admin action, not only the initial load.
      // Returning a never-settling promise avoids an unhandled error overlay while the page navigates away.
      window.localStorage.removeItem("smartqr_token");
      window.location.href = "/dang-nhap?next=/admin";
      return new Promise<T>(() => undefined);
    }
    if (!res.ok) {
      const text = await res.text();
      let message = text;
      try {
        const body = JSON.parse(text) as { message?: string; error?: string };
        message = body.message ?? body.error ?? text;
      } catch { /* Keep the response text when it is not JSON. */ }
      if (message === "Ticket signing is not configured") {
        message = "Máy chủ chưa nạp khóa ký vé. Hãy khởi động lại API sau khi cấu hình TICKET_MASTER_KEY trong .env.";
      }
      throw new Error(message);
    }
    return res.json();
  }

  async function load(authToken = token, force = false) {
    const cacheKey = `${authToken}:${tab}`;
    const cached = adminDataCache.get(cacheKey);
    if (!force && cached && cached.expiresAt > Date.now()) {
      setData((current) => ({ ...current, ...cached.data }));
      setMessage("");
      setLoading(false);
      return;
    }
    setLoading(true);
    setMessage("");
    try {
      let patch: Partial<AdminData> = {};
      switch (tab) {
        case "overview":
          patch = { summary: await request<AdminData["summary"]>("/admin/summary", undefined, authToken) };
          break;
        case "activityLogs": {
          const logs = await request<ActivityPage | AdminData["activityLogs"]>("/admin/activity-logs?pageSize=50", undefined, authToken);
          patch = { activityLogs: Array.isArray(logs) ? logs : logs.items ?? [] };
          break;
        }
        case "staticPages": patch = { staticPages: await request<AdminData["staticPages"]>("/admin/static-pages", undefined, authToken) }; break;
        case "products": patch = { products: await request<AdminData["products"]>("/admin/products", undefined, authToken) }; break;
        case "orders": patch = { orders: await request<AdminData["orders"]>("/admin/orders", undefined, authToken) }; break;
        case "shows": patch = { shows: await request<AdminData["shows"]>("/admin/shows", undefined, authToken) }; break;
        case "tickets": patch = { tickets: await request<AdminData["tickets"]>("/admin/tickets", undefined, authToken) }; break;
        case "scanAnomalies": patch = { scanAnomalies: await request<NonNullable<AdminData["scanAnomalies"]>>("/admin/security/scan-anomalies", undefined, authToken) }; break;
        case "apiKeys": {
          const [apiKeys, users] = await Promise.all([
            request<AdminData["apiKeys"]>("/admin/api-keys", undefined, authToken),
            request<AdminData["users"]>("/admin/users", undefined, authToken)
          ]);
          patch = { apiKeys, users };
          break;
        }
        case "users": patch = { users: await request<AdminData["users"]>("/admin/users", undefined, authToken) }; break;
        case "vouchers": patch = { vouchers: await request<NonNullable<AdminData["vouchers"]>>("/admin/vouchers/pending", undefined, authToken) }; break;
      }
      setData((current) => ({ ...current, ...patch }));
      adminDataCache.set(cacheKey, { data: patch, expiresAt: Date.now() + ADMIN_CACHE_TTL_MS });
    } catch (error) {
      if (error instanceof Error && error.message === "ADMIN_SESSION_EXPIRED") {
        window.localStorage.removeItem("smartqr_token");
        window.location.href = "/dang-nhap?next=/admin";
        return;
      }
      setMessage(error instanceof Error ? error.message : "Không tải được admin");
    } finally {
      setLoading(false);
    }
  }

  async function updateProduct(product: AdminData["products"][number], formData: FormData) {
    setMessage("");
    await request(`/admin/products/${product.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        name: String(formData.get("name")),
        price_sell: Number(formData.get("priceSell")),
        price_rent_month: Number(formData.get("priceRentMonth")),
        stock: Number(formData.get("stock")),
        images: String(formData.get("imageUrl") || "").trim() ? [String(formData.get("imageUrl")).trim()] : []
      })
    });
    setMessage(`Đã lưu ${product.name}`);
    await load(token, true);
  }

  async function updateStaticPage(page: StaticPage, formData: FormData) {
    setMessage("");
    try {
      await request(`/admin/static-pages/${page.slug}`, {
        method: "PATCH",
        body: JSON.stringify({
          nav_label: String(formData.get("navLabel")),
          title: String(formData.get("title")),
          description: String(formData.get("description")),
          hero_image: String(formData.get("heroImage")),
          sort_order: Number(formData.get("sortOrder")),
          published: formData.get("published") === "on",
          cta_primary: JSON.parse(String(formData.get("ctaPrimary"))),
          cta_secondary: JSON.parse(String(formData.get("ctaSecondary")) || "null"),
          sections: JSON.parse(String(formData.get("sections")))
        })
      });
      setMessage(`Đã lưu trang ${page.navLabel}`);
      await load(token, true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "JSON trang tĩnh không hợp lệ");
    }
  }

  async function updateShowStatus(id: string, status: string) {
    setMessage("");
    try {
      await request(`/admin/shows/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
      setMessage("Đã cập nhật trạng thái show");
      await load(token, true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể cập nhật trạng thái show.");
    }
  }

  async function retryOfflineKey(id: string) {
    setMessage("");
    try {
      await request(`/admin/shows/${id}/offline-key/retry`, { method: "POST", body: "{}" });
      setMessage("Đã khởi tạo khóa offline.");
      await load(token, true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể khởi tạo khóa offline.");
    }
  }

  async function updateOrderStatus(id: string, status: string) {
    setMessage("");
    try {
      await request(`/admin/orders/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
      setMessage("Đã cập nhật trạng thái đơn hàng.");
      await load(token, true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể cập nhật trạng thái đơn hàng.");
    }
  }

  async function updateShowInstallation(id: string, formData: FormData) {
    await request(`/admin/shows/${id}/installation`, {
      method: "PATCH",
      body: JSON.stringify({
        status: String(formData.get("installationStatus")),
        scanner_count: Number(formData.get("scannerCount")),
        note: String(formData.get("installationNote") ?? "")
      })
    });
    setMessage("Đã cập nhật trạng thái lắp đặt");
    await load(token, true);
  }

  async function createShowScanKey(showId: string) {
    setMessage("");
    try {
      const created = await request<{ api_key_once: string }>('/admin/shows/' + showId + '/scan-key', { method: "POST", body: "{}" });
      setOnceKey(created.api_key_once);
      setOnceKeyContext({ showId, kind: "scan-key" });
      setMessage("Đã cấp key máy quét. Raw key chỉ hiển thị một lần.");
      await load(token, true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể cấp key máy quét.");
    }
  }

  async function rotateShowScanKey(showId: string) {
    setMessage("");
    try {
      const created = await request<{ api_key_once: string; old_revoke_at?: string }>(`/admin/shows/${showId}/scan-key/rotate`, { method: "POST", body: JSON.stringify({ grace_minutes: 60 }) });
      setOnceKey(created.api_key_once);
      setOnceKeyContext({ showId, kind: "scan-key" });
      setMessage(`Đã cấp key mới. Key cũ còn hiệu lực ${created.old_revoke_at ? formatRemaining(created.old_revoke_at, now) : "trong thời gian chuyển đổi"}. Raw key chỉ hiển thị một lần.`);
      await load(token, true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể cấp key mới.");
    }
  }

  async function assignGate(showId: string, formData: FormData) {
    setMessage("");
    try {
      const result = await request<{ device_token: string }>(`/admin/shows/${showId}/gates`, { method: "POST", body: JSON.stringify({ gate_id: String(formData.get("gateId")), max_offline_minutes: Number(formData.get("maxOfflineMinutes")) }) });
      setOnceKey(result.device_token);
      setOnceKeyContext({ showId, kind: "device-token" });
      setMessage("Đã gán cổng. Token thiết bị chỉ hiển thị một lần.");
      await load(token, true);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Không thể gán cổng."); }
  }

  async function revokeGate(showId: string, gateId: string) {
    if (!window.confirm(`Thu hồi thiết bị ${gateId}? Thiết bị cần đồng bộ để nhận thay đổi.`)) return;
    await request(`/admin/shows/${showId}/gates/${encodeURIComponent(gateId)}/revoke`, { method: "POST", body: "{}" });
    setMessage(`Đã thu hồi ${gateId}.`);
    await load(token, true);
  }

  async function rotateShowSigningKey(showId: string, compromised = false) {
    setMessage("");
    try {
      await request(`/admin/shows/${showId}/signing-key/${compromised ? "compromise" : "rotate"}`, { method: "POST", body: "{}" });
      if (compromised) {
        const reissued = await request<{ tickets_reissued: number }>(`/admin/shows/${showId}/tickets/reissue`, { method: "POST", body: "{}" });
        setMessage(`Khóa cũ bị thu hồi; đã phát hành lại ${reissued.tickets_reissued} vé chưa sử dụng.`);
      } else setMessage("Đã xoay khóa show. Khóa công khai cũ tiếp tục xác minh vé còn hạn.");
      await load(token, true);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Không thể xoay khóa show."); }
  }

  async function finalizeShowKeys(showId: string) {
    if (!window.confirm("Hủy private key đã mã hóa? Chỉ tiếp tục khi show kết thúc, vé đã hết hạn và mọi cổng đã đồng bộ.")) return;
    try {
      const result = await request<{ archived_keys: number }>(`/admin/shows/${showId}/signing-key/finalize`, { method: "POST", body: "{}" });
      setMessage(`Đã lưu trữ ${result.archived_keys} khóa công khai và xóa private key.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Chưa thể kết thúc vòng đời khóa."); }
  }

  async function revokeTicket(showId: string, ticketId: string) {
    if (!window.confirm("Thu hồi vé này? Cổng sẽ từ chối sau khi đồng bộ danh sách thu hồi.")) return;
    await request(`/admin/shows/${showId}/tickets/${ticketId}/revoke`, { method: "POST", body: "{}" });
    setMessage("Đã thu hồi vé.");
    await load(token, true);
  }

  async function copyOnceKey() {
    if (!onceKey) return;
    try {
      await navigator.clipboard.writeText(onceKey);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setMessage("Không thể tự động copy. Hãy bôi đen và copy key thủ công.");
    }
  }

  async function createApiKey(formData: FormData) {
    const created = await request<{ api_key_once: string }>("/admin/api-keys", {
      method: "POST",
      body: JSON.stringify({ user_id: String(formData.get("userId")), rental_id: String(formData.get("rentalId")) })
    });
    setOnceKey(created.api_key_once);
    setOnceKeyContext(null);
    await load(token, true);
  }

  if (!token || message.includes("Admin role required") || message.includes("Missing admin token") || message.includes("Unauthorized")) {
    return (
      <div className="grid min-h-screen place-items-center bg-zinc-50 px-4">
        <div className="panel p-6">
          <ShieldCheck className="text-zinc-900" />
          <h1 className="mt-5 text-3xl font-semibold tracking-tight">Admin SmartQR</h1>
          <p className="mt-2 max-w-sm text-sm leading-6 text-zinc-600">Đăng nhập bằng tài khoản admin để sửa menu, ảnh và nội dung quảng cáo của các trang tĩnh.</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/dang-nhap" className="btn btn-primary"><ShieldCheck size={16} />Đăng nhập</Link>
            <Link href="/" className="btn btn-secondary">Xem trang public</Link>
          </div>
          {message && <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{message}</p>}
        </div>
      </div>
    );
  }

  return (
    <AdminShell>
      <section className="min-w-0">
        <div className="mx-auto grid max-w-6xl gap-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-zinc-500">SmartQR Admin</p>
              <h1 className="mt-2 text-4xl font-semibold tracking-tight">{sectionTitles[tab]}</h1>
              <p className="mt-3 max-w-2xl text-sm text-zinc-600">{tab === "overview" ? "Theo dõi nhanh hoạt động và dữ liệu toàn hệ thống." : `Quản lý ${sectionTitles[tab].toLowerCase()} SmartQR.`}</p>
            </div>
            <button className="btn btn-secondary text-sm" onClick={() => load(token, true)} disabled={loading}>{loading ? <Loader2 size={16} className="animate-spin" /> : <BarChart3 size={16} />}Tải lại</button>
          </div>

          {data.summary && (
            <div className="grid gap-4 md:grid-cols-4">
              {[
                ["Lịch sử", data.summary.counts.activityLogs ?? data.activityLogs.length],
                ["Trang tĩnh", data.summary.counts.staticPages ?? data.staticPages.length],
                ["Users", data.summary.counts.users],
                ["Vé paid", money(data.summary.revenue.total)]
              ].map(([label, value]) => (
                <div key={label} className="panel p-5">
                  <span className="text-sm text-zinc-500">{label}</span>
                  <b className="mt-2 block text-2xl">{value}</b>
                </div>
              ))}
            </div>
          )}

          {message && <p className="rounded-lg bg-zinc-50 p-3 text-sm text-zinc-700">{message}</p>}
          {tab === "overview" && <div className="panel p-6"><h2 className="text-lg font-semibold">Chào mừng đến khu vực quản trị</h2><p className="mt-2 text-sm text-zinc-600">Chọn chức năng từ menu để quản lý từng phần riêng biệt.</p></div>}
          {tab === "activityLogs" && (
            <SimpleTable
              rows={(Array.isArray(data.activityLogs) ? data.activityLogs : []).map((log) => [
                new Date(log.createdAt).toLocaleString("vi-VN"),
                log.user?.email ?? "",
                log.action,
                [log.targetType, log.targetId].filter(Boolean).join(": "),
                [log.method, log.path].filter(Boolean).join(" "),
                log.ip ?? "",
                log.metadata ? JSON.stringify(log.metadata) : ""
              ])}
            />
          )}
          {tab === "staticPages" && <section className="grid gap-4">{data.staticPages.map((page) => <StaticPageEditor key={page.id} page={page} onSave={updateStaticPage} />)}</section>}
          {tab === "products" && <section className="grid gap-3">{data.products.map((product) => <ProductEditor key={product.id} product={product} onSave={updateProduct} />)}</section>}
          {tab === "orders" && <AdminOrders orders={data.orders} onUpdateStatus={updateOrderStatus} />}
          {tab === "shows" && (
            <section className="grid gap-3">
              {data.shows.map((show) => (
                <article key={show.id} className="panel grid gap-4 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div><b>{show.name}</b><p className="mt-1 text-sm text-zinc-600">{show.owner?.email} · {show.soldTickets}/{show.totalTickets} vé · {money(show.ticketPrice)}</p></div>
                    <label className="grid w-full gap-1 text-xs font-semibold text-zinc-600 sm:w-44">Trạng thái show
                      <select className="field" value={show.status} onChange={(event) => updateShowStatus(show.id, event.target.value)}>
                        <option value="DRAFT">DRAFT · chờ duyệt</option>
                        <option value="ACTIVE">ACTIVE · đang hoạt động</option>
                        <option value="ENDED">ENDED · đã kết thúc</option>
                      </select>
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-sm">
                    <span className="font-medium">Khóa offline:</span>
                    <span className={`rounded-md border px-2 py-1 text-xs font-semibold ${show.offlineKeyStatus === "READY" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : show.offlineKeyStatus === "FAILED" ? "border-red-200 bg-red-50 text-red-800" : "border-amber-200 bg-amber-50 text-amber-900"}`}>{show.offlineKeyStatus}</span>
                    {show.offlineKeyStatus !== "READY" && <button type="button" className="btn btn-secondary text-xs" onClick={() => void retryOfflineKey(show.id)}>Thử lại khởi tạo khóa</button>}
                    {show.offlineKeyStatus !== "READY" && <span className="text-xs text-zinc-600">Chưa thể duyệt show.</span>}
                  </div>
                  <form action={(formData) => updateShowInstallation(show.id, formData)} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[180px_160px_minmax(220px,1fr)_auto]">
                    <label className="grid gap-1 text-xs font-semibold text-zinc-600">Trạng thái lắp đặt
                      <select name="installationStatus" className="field" defaultValue={show.installationStatus}>
                        <option value="PENDING">Chưa xếp lịch</option>
                        <option value="SCHEDULED">Đã xếp lịch</option>
                        <option value="INSTALLING">Đang lắp đặt</option>
                        <option value="READY">Đã sẵn sàng</option>
                        <option value="BLOCKED">Bị chặn</option>
                      </select>
                    </label>
                    <label className="grid gap-1 text-xs font-semibold text-zinc-600">Số máy quét dự kiến
                      <input name="scannerCount" className="field" type="number" min="0" defaultValue={show.scannerCount} />
                    </label>
                    <label className="grid gap-1 text-xs font-semibold text-zinc-600 sm:col-span-2 xl:col-span-1">Ghi chú lắp đặt
                      <input name="installationNote" className="field" defaultValue={show.installationNote ?? ""} placeholder="Ví dụ: cổng A, tầng trệt" />
                    </label>
                    <button className="btn btn-secondary self-end text-sm">Lưu lắp đặt</button>
                  </form>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-600">
                    <span>Key máy quét: {show.apiKeys?.find((key) => key.status === "active")?.prefix ?? "chưa cấp"}</span>
                    {show.apiKeys?.find((key) => key.status === "deprecated" && key.revokeAt)?.revokeAt && (
                      <span className="text-amber-700">
                        Key cũ hết hạn sau {formatRemaining(show.apiKeys.find((key) => key.status === "deprecated")!.revokeAt!, now)}
                      </span>
                    )}
                    {show.apiKeys?.some((key) => ["active", "deprecated"].includes(key.status)) ? (
                      <button className="btn btn-secondary text-xs" onClick={() => void rotateShowScanKey(show.id)}>Cấp key mới</button>
                    ) : (
                      <button className="btn btn-primary text-xs" onClick={() => void createShowScanKey(show.id)}>Cấp key cho máy quét</button>
                    )}
                  </div>
                  {onceKey && onceKeyContext?.showId === show.id && onceKeyContext.kind === "scan-key" && (
                    <section className="grid gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3" aria-live="polite">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div><b className="text-sm text-amber-950">API key máy quét vừa cấp</b><p className="mt-1 text-xs text-amber-800">Lưu lại ngay, key chỉ hiển thị một lần.</p></div>
                        <button type="button" className="btn btn-primary text-xs" onClick={() => void copyOnceKey()}><Copy size={14} />{copied ? "Đã copy" : "Copy key"}</button>
                      </div>
                      <code className="block select-all break-all rounded-md border border-amber-200 bg-white p-2 text-xs text-zinc-900">{onceKey}</code>
                    </section>
                  )}
                  <div className="grid gap-3 rounded-lg border border-zinc-200 bg-zinc-50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2"><b className="text-sm">Cổng được gán</b><span className="text-xs text-zinc-500">Token thiết bị gắn với show và gate ID</span></div>
                    {(show.gateDevices ?? []).map((gate) => (
                      <div key={gate.gateId} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 bg-white p-3 text-sm">
                        <span><b>{gate.gateId}</b> · {gate.status} · offline tối đa {gate.maxOfflineMinutes} phút · sync: {gate.lastSyncAt ? new Date(gate.lastSyncAt).toLocaleString("vi-VN") : "chưa kết nối"}</span>
                        {gate.status === "ACTIVE" && <button type="button" className="btn btn-secondary text-xs" onClick={() => void revokeGate(show.id, gate.gateId)}>Thu hồi cổng</button>}
                      </div>
                    ))}
                    <form action={(formData) => assignGate(show.id, formData)} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(180px,1fr)_220px_auto]">
                      <label className="grid gap-1 text-xs font-semibold text-zinc-700">Gate ID · mã cổng
                        <input name="gateId" className="field" placeholder="Ví dụ: gate-east" minLength={2} maxLength={64} pattern="[A-Za-z0-9_-]+" required />
                        <span className="font-normal leading-4 text-zinc-500">Đặt trùng với Gate ID sẽ nhập trên máy quét.</span>
                      </label>
                      <label className="grid gap-1 text-xs font-semibold text-zinc-700">Thời gian offline tối đa
                        <span className="relative"><input name="maxOfflineMinutes" className="field pr-16" type="number" min={1} max={1440} defaultValue={30} required /><span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-normal text-zinc-500">phút</span></span>
                        <span className="font-normal leading-4 text-zinc-500">Tính từ lần cuối cổng đồng bộ với máy chủ.</span>
                      </label>
                      <button className="btn btn-primary self-end text-xs" disabled={show.status !== "ACTIVE"}>Gán cổng & cấp token</button>
                    </form>
                    {onceKey && onceKeyContext?.showId === show.id && onceKeyContext.kind === "device-token" && (
                      <section className="grid gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3" aria-live="polite">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div><b className="text-sm text-amber-950">Device token của cổng vừa gán</b><p className="mt-1 text-xs text-amber-800">Lưu lại ngay, token chỉ hiển thị một lần.</p></div>
                          <button type="button" className="btn btn-primary text-xs" onClick={() => void copyOnceKey()}><Copy size={14} />{copied ? "Đã copy" : "Copy token"}</button>
                        </div>
                        <code className="block select-all break-all rounded-md border border-amber-200 bg-white p-2 text-xs text-zinc-900">{onceKey}</code>
                      </section>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="btn btn-secondary text-xs" disabled={show.status !== "ACTIVE"} onClick={() => void rotateShowSigningKey(show.id)}>Xoay khóa show</button>
                    <button type="button" className="btn btn-secondary text-xs" disabled={show.status !== "ACTIVE"} onClick={() => void rotateShowSigningKey(show.id, true)}>Khóa nghi lộ · thu hồi và phát hành lại</button>
                    <button type="button" className="btn btn-secondary text-xs" disabled={show.status !== "ENDED"} onClick={() => void finalizeShowKeys(show.id)}>Hoàn tất vòng đời khóa</button>
                  </div>
                </article>
              ))}
            </section>
          )}
          {tab === "tickets" && <section className="grid gap-3">{data.tickets.map((order) => <article key={order.id} className="panel grid gap-3 p-4"><div className="flex flex-wrap justify-between gap-2"><b>{order.show.name}</b><span>{order.status} · {order.quantity} vé · {money(order.totalAmount)} · {order.tickets.filter((ticket) => ticket.isUsed).length} đã quét</span></div><div className="grid gap-2">{order.tickets.map((ticket) => <div key={ticket.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 p-3 text-xs"><code>{ticket.jti}</code><span>{ticket.isUsed ? "Đã quét" : "Chưa quét"}</span><button type="button" className="btn btn-secondary text-xs" onClick={() => void revokeTicket(order.show.id, ticket.id)}>Thu hồi vé</button></div>)}</div></article>)}</section>}
          {tab === "scanAnomalies" && <section className="grid gap-4"><div className="panel p-5"><p className="text-sm text-zinc-500">24 giờ qua · {data.scanAnomalies?.failed_attempts ?? 0} lần bị từ chối hoặc xung đột</p><h2 className="mt-2 font-semibold">TID xuất hiện nhiều lần</h2><SimpleTable rows={(data.scanAnomalies?.repeated_tids ?? []).map((item) => [item.tid, `${item.count} bản ghi`])} /></div><div className="panel p-5"><h2 className="font-semibold">Lượt quét cần xem</h2><SimpleTable rows={(data.scanAnomalies?.events ?? []).map((event) => [new Date(event.scannedAt).toLocaleString("vi-VN"), event.showId ?? "", event.gateId, event.tid ?? "QR không đọc được", event.result, event.reason ?? ""])}/></div></section>}
          {tab === "apiKeys" && (
            <section className="grid gap-4 lg:grid-cols-[320px_1fr]">
              <form action={createApiKey} className="panel grid h-fit gap-4 p-5">
                <h2 className="font-semibold">Tạo API key</h2>
                <select name="userId" className="field" defaultValue={adminUser?.id ?? data.users[0]?.id}>
                  {data.users.map((user) => <option key={user.id} value={user.id}>{user.email}</option>)}
                </select>
                <input name="rentalId" className="field" placeholder="API rental ID dang ACTIVE" required />
                <button className="btn btn-primary text-sm"><KeyRound size={16} />Tạo key</button>
              </form>
              <SimpleTable rows={data.apiKeys.map((key) => [key.prefix, key.user?.email ?? key.userId, key.rental?.appName ?? key.rentalId ?? "-", `${key.quota} / ${key.rateLimit}rpm`, new Date(key.createdAt).toLocaleString("vi-VN")])} />
            </section>
          )}
          {tab === "users" && <SimpleTable rows={data.users.map((user) => [user.email, user.role, new Date(user.createdAt).toLocaleString("vi-VN"), user.id])} />}
          {tab === "vouchers" && <section className="space-y-3">{(data.vouchers ?? []).map(campaign => <article key={campaign.id} className="rounded-lg border border-zinc-200 bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-4"><div><h2 className="font-semibold">{campaign.name}</h2><p className="text-sm text-zinc-600">{campaign.owner.fullName || campaign.owner.email} · {campaign.discountType} {campaign.discountValue ?? "quà tặng"}</p><p className="mt-2 text-sm">{campaign.description}</p><p className="mt-2 text-xs text-zinc-500">{campaign.stores.map(store => `${store.name}: ${store.address}`).join(" · ")} · {new Date(campaign.startsAt).toLocaleString("vi-VN")} – {new Date(campaign.endsAt).toLocaleString("vi-VN")}</p></div><div className="flex gap-2"><button onClick={async () => { try { await request(`/admin/vouchers/${campaign.id}/review`, { method: "POST", body: JSON.stringify({ approved: true }) }); await load(token, true); setMessage("Đã duyệt chiến dịch voucher."); } catch (error) { setMessage(error instanceof Error ? error.message : "Không duyệt được chiến dịch."); } }} className="rounded-lg bg-zinc-950 px-3 py-2 text-sm text-white">Duyệt</button><button onClick={async () => { try { await request(`/admin/vouchers/${campaign.id}/review`, { method: "POST", body: JSON.stringify({ approved: false }) }); await load(token, true); setMessage("Đã từ chối chiến dịch voucher."); } catch (error) { setMessage(error instanceof Error ? error.message : "Không từ chối được chiến dịch."); } }} className="rounded-lg border border-zinc-300 px-3 py-2 text-sm">Từ chối</button></div></div></article>)}{!data.vouchers?.length && <p className="rounded-lg border border-zinc-200 p-6 text-sm text-zinc-500">Không có chiến dịch chờ duyệt.</p>}</section>}
        </div>
      </section>
    </AdminShell>
  );
}

const orderStatusLabels: Record<string, string> = {
  PENDING: "Chờ thanh toán",
  DEPOSIT_PAID: "Đã trả cọc",
  DEPOSIT_FORFEITED: "Mất cọc",
  PAID: "Đã thanh toán",
  SHIPPED: "Đã giao hàng",
  ACTIVE: "Đang thuê",
  RETURNED: "Đã trả thiết bị",
  CANCELLED: "Đã hủy"
};

function AdminOrders({ orders, onUpdateStatus }: {
  orders: AdminData["orders"];
  onUpdateStatus: (id: string, status: string) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<"ALL" | "RENT" | "BUY">("ALL");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [statusEdits, setStatusEdits] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const filtered = orders.filter((order) =>
    (typeFilter === "ALL" || order.type === typeFilter) &&
    (!query || [
      order.id, order.user?.email, order.user?.fullName, order.user?.phone,
      order.product?.name, order.status, order.type
    ].some((value) => value?.toLocaleLowerCase("vi").includes(query.toLocaleLowerCase("vi"))))
  );

  async function saveStatus(order: AdminData["orders"][number]) {
    const status = statusEdits[order.id] ?? order.status;
    if (status === order.status) return;
    setSavingId(order.id);
    try {
      await onUpdateStatus(order.id, status);
    } finally {
      setSavingId(null);
    }
  }

  return <section className="space-y-4">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm text-zinc-500">{filtered.length} đơn hàng · tối đa 100 đơn mới nhất</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <select className="field bg-white sm:w-44" aria-label="Lọc theo loại đơn" value={typeFilter} onChange={(event) => setTypeFilter(event.target.value as "ALL" | "RENT" | "BUY")}>
          <option value="ALL">Tất cả loại đơn</option>
          <option value="RENT">Đơn thuê</option>
          <option value="BUY">Đơn mua</option>
        </select>
        <input className="field bg-white sm:w-80" aria-label="Tìm đơn hàng" placeholder="Tìm mã đơn, khách hàng, sản phẩm..." value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
    </div>
    <div className="grid gap-3">
      {filtered.map((order) => {
        const isExpanded = expandedId === order.id;
        const statuses = order.type === "RENT"
          ? ["PENDING", "DEPOSIT_PAID", "DEPOSIT_FORFEITED", "PAID", "SHIPPED", "ACTIVE", "RETURNED", "CANCELLED"]
          : ["PENDING", "PAID", "SHIPPED", "CANCELLED"];
        const address = displayOrderAddress(order.shippingAddress);
        const gateIds = Array.isArray(order.gateIds) ? order.gateIds.map(String) : [];
        return <article key={order.id} className="panel overflow-hidden">
          <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold tracking-tight">{order.product?.name ?? "Sản phẩm đã xóa"}</h2>
                <span className="rounded-md bg-zinc-100 px-2 py-1 text-xs font-medium text-zinc-600">{order.type === "RENT" ? "Thuê" : "Mua"}</span>
                <span className="text-xs text-zinc-500">#{order.id}</span>
              </div>
              <p className="mt-1 text-sm text-zinc-600">
                {[order.user?.fullName, order.user?.email, order.user?.phone].filter(Boolean).join(" · ") || "Chưa có thông tin khách hàng"}
              </p>
              <p className="mt-2 text-sm text-zinc-600">
                {order.quantity} sản phẩm{order.type === "RENT" ? ` · ${order.duration} tháng` : ""}
                {" · "}Tổng <b className="text-zinc-950">{money(order.total)}</b>
                {order.type === "RENT" && <> · Cọc <b className="text-amber-700">{money(order.depositAmount)}</b></>}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={`Trạng thái đơn ${order.id}`}
                className="field min-h-10 w-44 bg-white text-sm"
                value={statusEdits[order.id] ?? order.status}
                onChange={(event) => setStatusEdits((current) => ({ ...current, [order.id]: event.target.value }))}
              >
                {statuses.map((status) => <option key={status} value={status}>{orderStatusLabels[status] ?? status}</option>)}
              </select>
              <button type="button" className="btn btn-secondary min-h-10 text-sm" disabled={savingId === order.id || (statusEdits[order.id] ?? order.status) === order.status} onClick={() => void saveStatus(order)}>
                {savingId === order.id ? <Loader2 className="animate-spin" size={15} /> : <Save size={15} />}
                Lưu
              </button>
              <button type="button" aria-expanded={isExpanded} className="btn btn-secondary min-h-10 text-sm" onClick={() => setExpandedId(isExpanded ? null : order.id)}>
                {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                {isExpanded ? "Thu gọn" : "Chi tiết"}
              </button>
            </div>
          </div>
          {isExpanded && <div className="grid gap-x-8 gap-y-5 border-t border-zinc-200 bg-zinc-50/70 p-4 sm:grid-cols-2 lg:grid-cols-3">
            <OrderDetail label="Mã đơn" value={order.id} />
            <OrderDetail label="Ngày tạo" value={formatOrderDate(order.createdAt)} />
            <OrderDetail label="Ngày bắt đầu thuê" value={formatOrderDate(order.startDate)} />
            <OrderDetail label="Hạn thanh toán" value={formatOrderDate(order.paymentDueAt)} />
            <OrderDetail label="Khách hàng" value={order.user?.fullName || "—"} />
            <OrderDetail label="Email / SĐT" value={[order.user?.email, order.user?.phone].filter(Boolean).join(" · ") || "—"} />
            <OrderDetail label="Tiền thuê" value={money(order.rentFee)} />
            <OrderDetail label="Phí lắp đặt" value={money(order.installFee)} />
            <OrderDetail label={`Tiền cọc (${order.depositPercent}%)`} value={money(order.depositAmount)} />
            <OrderDetail label="Trạng thái cọc" value={order.status === "PENDING" ? "Chưa xác nhận thanh toán cọc" : order.depositRefundedAt ? "Đã hoàn cọc" : order.status === "DEPOSIT_FORFEITED" ? "Đã mất cọc" : order.type === "RENT" ? "Đã ghi nhận cọc theo trạng thái đơn" : "Không áp dụng"} />
            <OrderDetail label="Còn phải thanh toán" value={money(Math.max(0, order.remainingAmount - order.remainingPaidAmount))} />
            <OrderDetail label="Thanh toán phần còn lại" value={`${order.remainingPaymentStatus}${order.remainingPaidAt ? ` · ${formatOrderDate(order.remainingPaidAt)}` : ""}`} />
            <OrderDetail label="Địa chỉ giao / lắp đặt" value={address} />
            <OrderDetail label="Gate IDs" value={gateIds.join(", ") || "Chưa cấp"} />
            <OrderDetail label="Ghi chú tình trạng thiết bị" value={order.damageNotes || "—"} />
          </div>}
        </article>;
      })}
      {!filtered.length && <div className="panel p-8 text-center text-sm text-zinc-500">{orders.length ? "Không tìm thấy đơn phù hợp." : "Chưa có đơn hàng."}</div>}
    </div>
  </section>;
}

function OrderDetail({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0">
    <p className="text-xs font-medium text-zinc-500">{label}</p>
    <p className="mt-1 break-words text-sm text-zinc-900">{value}</p>
  </div>;
}

function formatOrderDate(value: string | null) {
  return value ? new Date(value).toLocaleString("vi-VN") : "—";
}

function displayOrderAddress(value: unknown): string {
  if (typeof value === "string") return value || "—";
  if (!value || typeof value !== "object" || Array.isArray(value)) return "—";
  const parts = Object.values(value as Record<string, unknown>)
    .filter((part): part is string | number => typeof part === "string" || typeof part === "number")
    .map(String)
    .filter(Boolean);
  return parts.join(", ") || "—";
}

function StaticPageEditor({ page, onSave }: { page: StaticPage; onSave: (page: StaticPage, formData: FormData) => Promise<void> }) {
  const [image, setImage] = useState(page.heroImage);

  return (
    <form action={(formData) => onSave(page, formData)} className="panel grid gap-5 p-5">
      <div className="grid gap-5 lg:grid-cols-[220px_1fr]">
        <div className="overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50">
          <img src={image} alt={page.title} className="aspect-[4/3] w-full object-cover" />
        </div>
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold tracking-tight">/{page.slug === "home" ? "" : page.slug}</h2>
              <p className="mt-1 text-sm text-zinc-500">Sửa nội dung quảng cáo, menu và trạng thái xuất bản.</p>
            </div>
            <label className="flex items-center gap-2 text-sm text-zinc-600">
              <input name="published" type="checkbox" defaultChecked={page.published} />
              Xuất bản
            </label>
          </div>
          <div className="grid gap-3 md:grid-cols-[1fr_100px]">
            <label className="grid gap-1 text-xs font-medium text-zinc-500">Tên menu<input name="navLabel" className="field" defaultValue={page.navLabel} /></label>
            <label className="grid gap-1 text-xs font-medium text-zinc-500">Thứ tự<input name="sortOrder" className="field" type="number" defaultValue={page.sortOrder} /></label>
          </div>
          <label className="grid gap-1 text-xs font-medium text-zinc-500">Tiêu đề hero<input name="title" className="field" defaultValue={page.title} /></label>
          <label className="grid gap-1 text-xs font-medium text-zinc-500">Mô tả<textarea name="description" className="field min-h-24" defaultValue={page.description} /></label>
          <label className="grid gap-1 text-xs font-medium text-zinc-500">Ảnh hero<input name="heroImage" className="field" value={image} onChange={(event) => setImage(event.target.value)} /></label>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <label className="grid gap-1 text-xs font-medium text-zinc-500">CTA chính<textarea name="ctaPrimary" className="field min-h-28 font-mono text-xs" defaultValue={JSON.stringify(page.ctaPrimary, null, 2)} /></label>
        <label className="grid gap-1 text-xs font-medium text-zinc-500">CTA phụ<textarea name="ctaSecondary" className="field min-h-28 font-mono text-xs" defaultValue={JSON.stringify(page.ctaSecondary, null, 2)} /></label>
        <label className="grid gap-1 text-xs font-medium text-zinc-500 lg:col-span-1">Sections JSON<textarea name="sections" className="field min-h-28 font-mono text-xs" defaultValue={JSON.stringify(page.sections, null, 2)} /></label>
      </div>
      <button className="btn btn-primary w-fit text-sm"><Save size={16} />Lưu trang tĩnh</button>
    </form>
  );
}

function ProductEditor({ product, onSave }: { product: AdminData["products"][number]; onSave: (product: AdminData["products"][number], formData: FormData) => Promise<void> }) {
  const [image, setImage] = useState(product.images?.[0] ?? "");

  return (
    <form action={(formData) => onSave(product, formData)} className="panel grid gap-4 p-4 xl:grid-cols-[160px_1fr_auto]">
      <div className="aspect-[4/3] overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50">
        {image ? <img src={image} alt={product.name} className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center text-zinc-400"><Package size={34} /></div>}
      </div>
      <div className="grid gap-3">
        <div className="grid gap-3 lg:grid-cols-[1.5fr_120px_120px_90px]">
          <label className="grid gap-1 text-xs font-medium text-zinc-500">Tên sản phẩm<input className="field" name="name" defaultValue={product.name} /></label>
          <label className="grid gap-1 text-xs font-medium text-zinc-500">Giá bán<input className="field" name="priceSell" type="number" defaultValue={product.priceSell} /></label>
          <label className="grid gap-1 text-xs font-medium text-zinc-500">Giá thuê<input className="field" name="priceRentMonth" type="number" defaultValue={product.priceRentMonth} /></label>
          <label className="grid gap-1 text-xs font-medium text-zinc-500">Tồn<input className="field" name="stock" type="number" defaultValue={product.stock} /></label>
        </div>
        <label className="grid gap-1 text-xs font-medium text-zinc-500">Ảnh sản phẩm<input className="field" name="imageUrl" value={image} onChange={(event) => setImage(event.target.value)} /></label>
      </div>
      <button className="btn btn-primary self-end text-sm"><Save size={16} />Lưu</button>
    </form>
  );
}

function SimpleTable({ rows }: { rows: Array<Array<string>> }) {
  return (
    <div className="panel overflow-hidden">
      <div className="overflow-auto">
        <table className="w-full min-w-[720px] text-left text-sm">
          <tbody className="divide-y divide-zinc-200">
            {rows.map((row, index) => (
              <tr key={index} className="align-top">
                {row.map((cell, cellIndex) => <td key={cellIndex} className="px-4 py-3 text-zinc-700">{cell}</td>)}
              </tr>
            ))}
            {!rows.length && <tr><td className="px-4 py-6 text-zinc-500">Chưa có dữ liệu.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
