import { Calendar, MapPin } from "lucide-react";
import { BuyForm } from "./buy-form";
import { api, money, NetworkError, Show } from "@/lib/api";

export default async function EventPage({ params }: { params: { slug: string } }) {
  let show: Show;
  try {
    show = await api<Show>(`/e/${params.slug}`);
  } catch (error) {
    if (error instanceof Error && error.message === "Show is awaiting approval") {
      return (
        <main className="shell flex min-h-[70vh] items-center justify-center px-4 py-16">
          <section className="w-full max-w-lg rounded-xl border border-zinc-200 bg-white p-8 text-center shadow-sm">
            <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-amber-50 text-amber-700">
              <Calendar size={22} />
            </span>
            <h1 className="mt-5 text-2xl font-semibold tracking-tight text-zinc-900">Show đang chờ duyệt</h1>
            <p className="mt-3 text-sm leading-6 text-zinc-600">
              Trang bán vé sẽ hiển thị sau khi quản trị viên phê duyệt show. Vui lòng quay lại sau.
            </p>
          </section>
        </main>
      );
    }
    if (error instanceof NetworkError) {
      return (
        <main className="shell flex min-h-[70vh] items-center justify-center px-4 py-16">
          <section className="w-full max-w-lg rounded-xl border border-zinc-200 bg-white p-8 text-center shadow-sm">
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Chưa tải được thông tin show</h1>
            <p className="mt-3 text-sm leading-6 text-zinc-600">Máy chủ hiện chưa phản hồi. Vui lòng thử tải lại trang sau ít phút.</p>
          </section>
        </main>
      );
    }
    throw error;
  }
  const percent = Math.round((show.soldTickets / show.totalTickets) * 100);
  const themeColor = /^#[0-9a-f]{6}$/i.test(show.themeColor) ? show.themeColor : "#18181b";
  return (
    <main>
      <section className="min-h-[calc(100vh-64px)] border-b border-zinc-200 bg-zinc-950 text-white">
        <div className="grid lg:grid-cols-[1fr_420px]">
          <div className="relative min-h-[460px] overflow-hidden bg-cover bg-center p-8 md:p-12" style={{ backgroundImage: `linear-gradient(90deg, rgba(0,0,0,.78), rgba(0,0,0,.2)), url(${show.bannerUrl})` }}>
            <div className="absolute -left-24 -top-24 size-64 rounded-full opacity-25 blur-3xl" style={{ backgroundColor: themeColor }} />
            <div className="max-w-2xl pt-16">
              <span className="inline-flex rounded-full border border-white/20 bg-black/20 px-3 py-1 text-xs font-semibold tracking-wide backdrop-blur">SMARTQR EVENT</span>
              <h1 className="text-5xl font-semibold leading-tight tracking-tight md:text-7xl">{show.name}</h1>
              <p className="mt-6 max-w-xl text-lg leading-8 text-zinc-200">{show.description}</p>
              <div className="mt-8 grid gap-3 text-sm text-zinc-200">
                <span className="flex items-center gap-2"><Calendar size={16} />{new Date(show.startAt).toLocaleString("vi-VN")}</span>
                <span className="flex items-center gap-2"><MapPin size={16} />{show.location}</span>
              </div>
            </div>
          </div>
          <div className="relative bg-white p-6 text-zinc-900 md:p-10">
            <div className="absolute inset-x-0 top-0 h-1" style={{ backgroundColor: themeColor }} />
            <BuyForm slug={show.slug} price={show.ticketPrice} />
            <div className="mt-6 panel p-5">
              <div className="flex justify-between text-sm"><span>Đã bán</span><b>{show.soldTickets}/{show.totalTickets}</b></div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-zinc-100">
                <div className="h-full rounded-full" style={{ width: `${percent}%`, backgroundColor: themeColor }} />
              </div>
              <p className="mt-4 text-sm text-zinc-600">Giá vé {money(show.ticketPrice)}. Payout demo cho chủ show là 95% sau khi paid.</p>
            </div>
          </div>
        </div>
      </section>
      <section className="shell py-16">
        <div className="grid gap-6 md:grid-cols-3">
          {[
            ["Vé QR", "Mỗi vé sinh một QR JWT riêng, dùng để soát tại cổng."],
            ["Check-in nhanh", "Quét hợp lệ một lần, jti sẽ bị revoke để chống dùng lại."],
            ["Cập nhật realtime", "Chủ show xem số vé bán và lượt quét nhảy ngay trên dashboard."]
          ].map(([title, desc]) => (
            <article key={title} className="panel relative overflow-hidden p-6">
              <span className="absolute inset-y-0 left-0 w-1" style={{ backgroundColor: themeColor }} />
              <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
              <p className="mt-3 text-sm leading-6 text-zinc-600">{desc}</p>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
