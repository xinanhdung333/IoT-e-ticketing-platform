"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import {
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Copy,
  ImagePlus,
  Loader2,
  Power,
  Plus,
  Radio,
  Search,
  Ticket,
  type LucideIcon
} from "lucide-react";
import { api, money } from "@/lib/api";
import { DashboardData, DashboardTicketOrder } from "@/lib/dashboard";

const ORDER_PAGE_SIZE = 6;

const emptyData: DashboardData = {
  rentals: [],
  apiRentals: [],
  shows: [],
  apiKeys: [],
  ticketOrders: [],
  purchasedTicketOrders: [],
  payouts: [],
  tickets: [],
  externalQrCodes: []
};

export default function ShowsDashboardPage() {
  const [data, setData] = useState<DashboardData>(emptyData);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [endingId, setEndingId] = useState("");
  const [openShowId, setOpenShowId] = useState("");
  const [showQuery, setShowQuery] = useState("");
  const [showStatus, setShowStatus] = useState("ALL");
  const [bannerEditorId, setBannerEditorId] = useState("");
  const [bannerData, setBannerData] = useState("");
  const [bannerSaving, setBannerSaving] = useState(false);
  const [bannerMessage, setBannerMessage] = useState("");
  const [gates, setGates] = useState<Record<string, Array<{ gateId: string; status: string; mode: string; firmwareVersion: string | null; lastHeartbeatAt: string | null; pairedAt: string | null; maxOfflineMinutes: number }>>>({});

  async function load() {
    setLoading(true);
    setError("");
    try {
      setData(await api<DashboardData>("/dashboard?view=shows", { cache: "no-store" }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không tải được dữ liệu show.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function endShow(id: string) {
    setEndingId(id);
    try {
      await api(`/shows/${id}/end`, { method: "PATCH", body: "{}" });
      await load();
    } finally {
      setEndingId("");
    }
  }

  async function saveShowBanner(id: string) {
    if (!bannerData) return setBannerMessage("Chọn ảnh mới trước khi lưu.");
    setBannerSaving(true);
    setBannerMessage("");
    try {
      await api(`/shows/${id}/banner`, { method: "PATCH", body: JSON.stringify({ banner: bannerData }) });
      setBannerMessage("Đã cập nhật ảnh bìa. Tải lại trang public để xem ảnh mới.");
      setBannerData("");
    } catch (reason) {
      setBannerMessage(reason instanceof Error ? reason.message : "Không cập nhật được ảnh bìa.");
    } finally {
      setBannerSaving(false);
    }
  }

  async function loadGates(showId: string) {
    const result = await api<Array<{ gateId: string; status: string; mode: string; firmwareVersion: string | null; lastHeartbeatAt: string | null; pairedAt: string | null; maxOfflineMinutes: number }>>(`/shows/${showId}/gates`, { cache: "no-store" });
    setGates(current => ({ ...current, [showId]: result }));
  }

  useEffect(() => {
    data.shows.forEach(show => { void loadGates(show.id).catch(() => undefined); });
  }, [data.shows]);

  const ordersByShow = useMemo(() => {
    const map = new Map<string, DashboardTicketOrder[]>();
    for (const order of data.ticketOrders ?? []) {
      const current = map.get(order.show.id) ?? [];
      current.push(order);
      map.set(order.show.id, current);
    }
    return map;
  }, [data.ticketOrders]);

  const active = data.shows.filter((show) => (show.status ?? "ACTIVE") === "ACTIVE").length;
  const ended = data.shows.filter((show) => show.status === "ENDED").length;
  const soldTickets = data.shows.reduce((sum, show) => sum + show.soldTickets, 0);
  const totalRevenue = data.ticketOrders.reduce((sum, order) => sum + (order.status === "PAID" ? order.totalAmount : 0), 0);
  const visibleShows = useMemo(() => {
    const keyword = normalize(showQuery);
    return data.shows.filter((show) => {
      const matchesQuery = !keyword || normalize(`${show.name} ${show.location ?? ""} ${show.slug}`).includes(keyword);
      const matchesStatus = showStatus === "ALL" || (show.status ?? "ACTIVE") === showStatus;
      return matchesQuery && matchesStatus;
    });
  }, [data.shows, showQuery, showStatus]);

  return (
    <main className="mx-auto min-w-0 max-w-[1200px] py-3 md:py-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-zinc-500">SmartQR Events</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight md:text-3xl">Quản lý show</h1>
          <p className="mt-2 text-sm text-zinc-600">Theo dõi bán vé, check-in và thiết bị quét theo thời gian thực.</p>
        </div>
        <Link href="/dashboard/pages/tao-show" className="btn btn-primary text-sm"><Plus size={16} />Tạo show</Link>
      </div>

      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat icon={Radio} label="Tổng show" value={String(data.shows.length)} tone="violet" />
        <Stat icon={CheckCircle2} label="Đang chạy" value={String(active)} tone="emerald" />
        <Stat icon={Ticket} label="Vé đã bán" value={String(soldTickets)} tone="amber" />
        <Stat icon={CalendarDays} label="Doanh thu" value={money(totalRevenue)} tone="blue" compact />
      </div>

      {loading && <p className="panel mt-6 p-5 text-sm text-zinc-600">Đang tải show...</p>}
      {error && <p className="panel mt-6 border-red-200 bg-red-50 p-5 text-sm text-red-700">{error}</p>}

      {!error && (
        <div className="mt-6 grid gap-4">
          <div className="panel flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
            <SearchField value={showQuery} onChange={setShowQuery} placeholder="Tìm tên, địa điểm hoặc slug..." />
            <select className="field bg-white text-sm sm:w-48" value={showStatus} onChange={(event) => setShowStatus(event.target.value)}><option value="ALL">Tất cả trạng thái</option><option value="ACTIVE">Đang hoạt động</option><option value="ENDED">Đã kết thúc</option></select>
            <span className="ml-auto shrink-0 text-xs text-zinc-500">{visibleShows.length}/{data.shows.length} show</span>
          </div>
          {visibleShows.map((show) => {
            const orders = ordersByShow.get(show.id) ?? [];
            const usedTickets = orders.reduce((sum, order) => sum + order.tickets.filter((ticketItem) => ticketItem.isUsed).length, 0);
            const revenue = orders.reduce((sum, order) => sum + (order.status === "PAID" ? order.totalAmount : 0), 0);
            const isOpen = openShowId === show.id;

            return (
              <article key={show.id} className="panel overflow-hidden transition hover:border-zinc-300">
                <div className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                      <b className="block truncate text-lg">{show.name}</b>
                      <p className="mt-1 text-sm text-zinc-600">
                        {show.soldTickets}/{show.totalTickets} vé · còn {show.availableTickets ?? Math.max(0, show.totalTickets - show.soldTickets)} · từ {money(show.effectivePriceFrom ?? show.ticketPrice)}/vé
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <ShowStatus value={show.status ?? "ACTIVE"} />
                      <Link href={`/e/${show.slug}`} target="_blank" className="btn btn-secondary bg-white text-sm">Mở public</Link>
                      <button type="button" className="btn btn-secondary bg-white text-sm" onClick={() => { setBannerEditorId((current) => current === show.id ? "" : show.id); setBannerData(""); setBannerMessage(""); }}><ImagePlus size={15} />Thay ảnh bìa</button>
                      <Link href={`/dashboard/scan?show=${encodeURIComponent(show.id)}`} target="_blank" className="btn btn-secondary bg-white text-sm"><Radio size={15} />Quét vé online</Link>
                      <button className="btn btn-secondary text-sm" disabled={show.status === "ENDED" || endingId === show.id} onClick={() => void endShow(show.id)}>
                        {endingId === show.id ? <Loader2 size={16} className="animate-spin" /> : <Power size={16} />}
                        Kết thúc
                      </button>
                      <button className="btn btn-primary text-sm" onClick={() => setOpenShowId((current) => current === show.id ? "" : show.id)}>
                        <Ticket size={16} />
                        Quản lý vé
                        <ChevronDown size={16} className={`transition ${isOpen ? "rotate-180" : ""}`} />
                      </button>
                    </div>
                  </div>

                  {bannerEditorId === show.id && <div className="mt-4 grid gap-3 rounded-lg border border-zinc-200 bg-zinc-50 p-4 sm:grid-cols-[1fr_auto] sm:items-end"><label className="grid gap-2 text-sm font-medium">Chọn ảnh bìa mới (PNG, JPG hoặc WebP)<input type="file" accept="image/png,image/jpeg,image/webp" className="field bg-white" onChange={event => { const file = event.target.files?.[0]; if (!file) return; if (file.size > 1_500_000) { setBannerMessage("Ảnh cần nhỏ hơn 1.5 MB."); return; } const reader = new FileReader(); reader.onload = () => { setBannerData(String(reader.result)); setBannerMessage(""); }; reader.readAsDataURL(file); }} /></label><button type="button" className="btn btn-primary justify-center" disabled={bannerSaving || !bannerData} onClick={() => void saveShowBanner(show.id)}>{bannerSaving ? <Loader2 size={15} className="animate-spin" /> : <ImagePlus size={15} />}Lưu ảnh bìa</button>{bannerData && <img src={bannerData} alt="Ảnh bìa mới" className="h-24 w-full rounded-lg object-cover sm:col-span-2" />}{bannerMessage && <p role="status" className="text-sm text-zinc-600 sm:col-span-2">{bannerMessage}</p>}</div>}

                  <div className="mt-4 grid gap-3 text-sm text-zinc-600 md:grid-cols-2">
                    <p>Địa điểm: {show.location ?? "Đang cập nhật"}</p>
                    <p>Ngày diễn ra: {show.startAt ? new Date(show.startAt).toLocaleString("vi-VN") : "Đang cập nhật"}</p>
                  </div>
                  <div className="mt-4"><div className="flex justify-between text-xs text-zinc-500"><span>Tiến độ bán vé</span><b className="text-zinc-700">{show.totalTickets ? Math.round(show.soldTickets / show.totalTickets * 100) : 0}%</b></div><div className="mt-2 h-2 overflow-hidden rounded-full bg-zinc-100"><div className="h-full rounded-full bg-violet-500 transition-all" style={{ width: `${show.totalTickets ? Math.min(100, show.soldTickets / show.totalTickets * 100) : 0}%` }} /></div></div>
                  <div className="mt-4 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-medium text-zinc-900">Thiết bị quét</p>
                        <p className="mt-1 text-zinc-600">Trạng thái lắp đặt: {installationLabel(show.installationStatus)} · {show.scannerCount ?? 0} máy</p>
                      </div>
                      <button type="button" className="btn btn-secondary text-xs" onClick={() => void loadGates(show.id)}>Làm mới trạng thái</button>
                    </div>
                    {show.installationNote && <p className="mt-2 text-xs text-zinc-500">{show.installationNote}</p>}
                    <div className="mt-3 border-t border-zinc-200 pt-3" aria-live="polite">
                      {gates[show.id] === undefined ? <p className="text-xs text-zinc-500">Đang tải trạng thái cổng…</p> : gates[show.id].length === 0 ? <p className="text-xs text-zinc-500">Chưa có cổng nào được ghép với show này.</p> : gates[show.id].map(gate => <div key={gate.gateId} className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 py-2 text-xs last:border-0"><span><b>{gate.gateId}</b> · {gate.status === "ACTIVE" ? "Đang hoạt động" : "Đã thu hồi"} · {gate.mode}</span><span className="text-zinc-500">{gate.lastHeartbeatAt ? `Hoạt động lần cuối ${new Date(gate.lastHeartbeatAt).toLocaleString("vi-VN")}` : "Chưa gửi heartbeat"} · {gate.firmwareVersion ?? "Chưa có phiên bản firmware"}</span></div>)}
                    </div>
                  </div>

                  <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <MiniStat label="Đơn bán" value={String(orders.length)} />
                    <MiniStat label="Vé bán" value={String(show.soldTickets)} />
                    <MiniStat label="Đã check-in" value={`${usedTickets}/${show.soldTickets}`} />
                    <MiniStat label="Doanh thu" value={money(revenue)} />
                  </div>
                </div>

                {isOpen && <TicketManager showId={show.id} orders={orders} loading={loading} />}
              </article>
            );
          })}
          {!loading && !visibleShows.length && (
            <div className="panel p-10 text-center"><p className="font-semibold">{data.shows.length ? "Không tìm thấy show phù hợp" : "Chưa có show"}</p><p className="mt-2 text-sm text-zinc-500">{data.shows.length ? "Thử đổi từ khóa hoặc bộ lọc trạng thái." : "Tạo show white-label để nhận link bán vé public."}</p></div>
          )}
        </div>
      )}

      <section className="panel mt-6 p-5">
        <h2 className="font-semibold">Theo dõi bán vé</h2>
        <p className="mt-3 text-sm leading-6 text-zinc-600">
          Người mua ngoài hệ thống vẫn nhập tên, email, SĐT ở link public. Khi đơn demo paid, vé QR sẽ nằm ngay dưới show tương ứng.
        </p>
      </section>

    </main>
  );
}

function installationLabel(status?: string) {
  return ({
    PENDING: "Chưa xếp lịch",
    SCHEDULED: "Đã xếp lịch",
    INSTALLING: "Đang lắp đặt",
    READY: "Đã sẵn sàng",
    BLOCKED: "Bị chặn"
  } as Record<string, string>)[status ?? "PENDING"] ?? status ?? "Chưa cập nhật";
}

function TicketManager({ showId, orders, loading }: { showId: string; orders: DashboardTicketOrder[]; loading: boolean }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [openOrderId, setOpenOrderId] = useState("");
  const [passwordOrderId, setPasswordOrderId] = useState("");
  const [password, setPassword] = useState("");
  const [revealError, setRevealError] = useState("");
  const [revealingOrderId, setRevealingOrderId] = useState("");
  const [revealedOrders, setRevealedOrders] = useState<Record<string, DashboardTicketOrder>>({});

  const filteredOrders = useMemo(() => {
    const keyword = normalize(query);
    if (!keyword) return orders;
    return orders.filter((order) => normalize(`${order.buyerName ?? ""} ${order.buyerEmail ?? ""} ${order.buyerPhone ?? ""} ${order.buyerNote ?? ""}`).includes(keyword));
  }, [orders, query]);

  const pagedOrders = paginate(filteredOrders, page, ORDER_PAGE_SIZE);
  const openOrder = revealedOrders[openOrderId];

  async function revealTickets(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!passwordOrderId) return;
    setRevealingOrderId(passwordOrderId);
    setRevealError("");
    try {
      const result = await api<{ order: DashboardTicketOrder & { tickets: Array<{ id: string; qrJwt: string; qrOfflineJwt?: string | null; isUsed: boolean }> } }>(`/shows/${showId}/orders/${passwordOrderId}/tickets/reveal`, {
        method: "POST",
        body: JSON.stringify({ password })
      });
      setRevealedOrders((current) => ({ ...current, [result.order.id]: result.order }));
      setOpenOrderId(result.order.id);
      setPasswordOrderId("");
      setPassword("");
    } catch (reason) {
      setRevealError(reason instanceof Error ? reason.message : "Không xác thực được mật khẩu.");
    } finally {
      setRevealingOrderId("");
    }
  }

  useEffect(() => {
    setPage(1);
  }, [query]);

  useEffect(() => {
    setOpenOrderId("");
    setPasswordOrderId("");
    setPassword("");
    setRevealError("");
    setRevealedOrders({});
    setQuery("");
    setPage(1);
  }, [orders]);

  return (
    <div className="border-t border-zinc-200 bg-zinc-50/50">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div>
          <h3 className="font-semibold">Người mua vé</h3>
          <p className="mt-1 text-sm text-zinc-600">Bấm “Xem vé” để mở QR/code của từng đơn.</p>
        </div>
        <div className="w-full sm:w-80">
          <SearchField value={query} onChange={setQuery} placeholder="Tìm tên, email, SĐT..." />
        </div>
      </div>

      <div className="overflow-auto border-y border-zinc-200 bg-white">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50 text-xs uppercase text-zinc-500">
            <tr>
              <th className="px-5 py-3 font-medium">Người mua</th>
              <th className="px-5 py-3 font-medium">Liên hệ</th>
              <th className="px-5 py-3 font-medium">Số vé</th>
              <th className="px-5 py-3 font-medium">Check-in</th>
              <th className="px-5 py-3 font-medium">Thanh toán</th>
              <th className="px-5 py-3 font-medium">Trạng thái</th>
              <th className="px-5 py-3 font-medium">Thao tác</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200">
            {pagedOrders.items.map((order) => {
              const used = order.tickets.filter((ticketItem) => ticketItem.isUsed).length;
              return (
                <tr key={order.id} className={openOrderId === order.id ? "bg-zinc-50" : undefined}>
                  <td className="px-5 py-4">
                    <b>{order.buyerName ?? "Khách mua vé"}</b>
                    {order.createdAt && <p className="mt-1 text-xs text-zinc-500">{new Date(order.createdAt).toLocaleString("vi-VN")}</p>}
                    {order.buyerNote && <p className="mt-1 max-w-56 truncate text-xs text-zinc-500">Ghi chú: {order.buyerNote}</p>}
                  </td>
                  <td className="px-5 py-4">
                    <p>{order.buyerEmail ?? "-"}</p>
                    <p className="mt-1 text-xs text-zinc-500">{order.buyerPhone ?? "Chưa có SĐT"}</p>
                  </td>
                  <td className="px-5 py-4">{order.quantity}</td>
                  <td className="px-5 py-4">{used}/{order.tickets.length || order.quantity}</td>
                  <td className="px-5 py-4">{money(order.totalAmount)}</td>
                  <td className="px-5 py-4"><Status value={order.status} /></td>
                  <td className="px-5 py-4">
                    <button className="btn btn-secondary text-xs" onClick={() => {
                      if (revealedOrders[order.id]) {
                        setOpenOrderId((current) => current === order.id ? "" : order.id);
                        setPasswordOrderId("");
                      } else {
                        setOpenOrderId("");
                        setPasswordOrderId((current) => current === order.id ? "" : order.id);
                        setRevealError("");
                        setPassword("");
                      }
                    }}>
                      {openOrderId === order.id ? "Ẩn vé" : "Xem vé"}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!loading && !filteredOrders.length && <p className="p-5 text-sm text-zinc-600">Show này chưa có người mua phù hợp.</p>}
      </div>

      <div className="px-5 py-4">
        <Pager page={page} totalPages={pagedOrders.totalPages} onPageChange={setPage} />
        {passwordOrderId && (
          <form className="mt-4 grid gap-3 rounded-lg border border-zinc-200 bg-white p-4 sm:max-w-md" onSubmit={(event) => void revealTickets(event)}>
            <div>
              <p className="font-medium text-zinc-900">Xác nhận mật khẩu để xem vé</p>
              <p className="mt-1 text-sm text-zinc-600">Nhập mật khẩu tài khoản đang quản lý show này.</p>
            </div>
            <input className="field" type="password" autoComplete="current-password" autoFocus required value={password} onChange={(event) => setPassword(event.target.value)} aria-label="Mật khẩu tài khoản" />
            {revealError && <p className="text-sm text-red-700">{revealError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-secondary text-sm" onClick={() => { setPasswordOrderId(""); setPassword(""); setRevealError(""); }} disabled={Boolean(revealingOrderId)}>Hủy</button>
              <button className="btn btn-primary text-sm" disabled={Boolean(revealingOrderId)}>{revealingOrderId ? <Loader2 size={15} className="animate-spin" /> : null}{revealingOrderId ? "Đang xác thực..." : "Xác nhận"}</button>
            </div>
          </form>
        )}
        {openOrder ? <TicketQrCards order={openOrder} /> : (
          <p className="rounded-lg border border-dashed border-zinc-200 bg-white p-4 text-sm text-zinc-600">
            {passwordOrderId ? "Vé chỉ hiện sau khi xác nhận đúng mật khẩu tài khoản." : "Chưa mở đơn nào. Bấm “Xem vé” và xác nhận mật khẩu để hiển thị QR/code."}
          </p>
        )}
      </div>
    </div>
  );
}

function TicketQrCards({ order }: { order: DashboardTicketOrder }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {order.tickets.map((ticketItem, index) => (
        <div key={ticketItem.id} className="rounded-lg border border-zinc-200 bg-white p-4">
          <div className="flex items-center justify-between gap-2">
            <b className="text-sm">Vé #{index + 1}</b>
            <span className="rounded-lg bg-zinc-100 px-2 py-1 text-xs font-medium">{ticketItem.isUsed ? "Đã dùng" : "Còn hiệu lực"}</span>
          </div>
          {ticketItem.qrJwt && <div className="mt-4 flex justify-center rounded-lg bg-white p-3">
            <QRCodeSVG value={ticketItem.qrJwt} size={128} level="H" includeMargin />
          </div>}
          {ticketItem.qrJwt && <>
            <p className="mt-3 line-clamp-2 break-all text-xs text-zinc-500">{ticketItem.qrJwt}</p>
            <button className="btn btn-secondary mt-3 w-full text-xs" onClick={() => ticketItem.qrJwt && void navigator.clipboard.writeText(ticketItem.qrJwt)}>
              <Copy size={14} />
              Copy mã vé
            </button>
          </>}
        </div>
      ))}
      {order.status !== "PAID" && <p className="text-sm text-zinc-600">Đơn chưa paid nên chưa có QR.</p>}
    </div>
  );
}

function SearchField({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <label className="relative block">
      <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" size={16} />
      <input className="field h-10 w-full !pl-9 text-sm" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
    </label>
  );
}

function Pager({ page, totalPages, onPageChange }: { page: number; totalPages: number; onPageChange: (page: number) => void }) {
  if (totalPages <= 1) return null;
  return (
    <div className="mb-4 flex items-center justify-between gap-3 text-sm text-zinc-600">
      <button className="btn btn-secondary h-9 px-3 text-xs" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
        Trước
      </button>
      <span>Trang {page}/{totalPages}</span>
      <button className="btn btn-secondary h-9 px-3 text-xs" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>
        Sau
      </button>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4">
      <span className="block text-xs text-zinc-500">{label}</span>
      <b className="mt-1 block break-words text-base leading-6">{value}</b>
    </div>
  );
}

function paginate<T>(items: T[], page: number, pageSize: number) {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(Math.max(page, 1), totalPages);
  return {
    items: items.slice((safePage - 1) * pageSize, safePage * pageSize),
    totalPages
  };
}

function normalize(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function Status({ value }: { value: string }) {
  return <span className="rounded-lg bg-zinc-100 px-3 py-1 text-sm font-medium">{value}</span>;
}

function ShowStatus({ value }: { value: string }) { const active = value === "ACTIVE"; return <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${active ? "bg-emerald-50 text-emerald-700" : "bg-zinc-100 text-zinc-600"}`}>{active ? "Đang hoạt động" : value === "ENDED" ? "Đã kết thúc" : value}</span>; }

function Stat({ icon: Icon, label, value, tone, compact = false }: { icon: LucideIcon; label: string; value: string; tone: "violet" | "emerald" | "amber" | "blue"; compact?: boolean }) {
  const color = tone === "violet" ? "bg-violet-50 text-violet-700" : tone === "emerald" ? "bg-emerald-50 text-emerald-700" : tone === "amber" ? "bg-amber-50 text-amber-700" : "bg-blue-50 text-blue-700";
  return (
    <div className="panel min-w-0 p-4">
      <span className={`grid size-8 place-items-center rounded-lg ${color}`}><Icon size={16} /></span>
      <span className="mt-3 block truncate text-xs text-zinc-500">{label}</span>
      <b className={`mt-1 block truncate tracking-tight ${compact ? "text-base sm:text-xl" : "text-xl"}`}>{value}</b>
    </div>
  );
}
