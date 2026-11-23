import { CalendarDays } from "lucide-react";
import { api, NetworkError } from "@/lib/api";
import type { PublicShow } from "@/lib/api";
import { EventPublicTemplate } from "./event-page-view";
export default async function EventPage({ params }: { params: { slug: string } }) {
  let show: PublicShow;
  try { show = await api<PublicShow>(`/e/${params.slug}`, { cache: "no-store" }); }
  catch (error) {
    if (error instanceof Error && error.message === "Show is awaiting approval") return <main className="shell flex min-h-[70vh] items-center justify-center px-4 py-16"><section className="w-full max-w-lg rounded-xl border border-zinc-200 bg-white p-8 text-center shadow-sm"><span className="mx-auto flex size-12 items-center justify-center rounded-full bg-amber-50 text-amber-700"><CalendarDays size={22} /></span><h1 className="mt-5 text-2xl font-semibold tracking-tight text-zinc-900">Show đang chờ duyệt</h1><p className="mt-3 text-sm leading-6 text-zinc-600">Trang bán vé sẽ hiển thị sau khi quản trị viên phê duyệt show. Vui lòng quay lại sau.</p></section></main>;
    if (error instanceof NetworkError) return <main className="shell flex min-h-[70vh] items-center justify-center px-4 py-16"><section className="w-full max-w-lg rounded-xl border border-zinc-200 bg-white p-8 text-center shadow-sm"><h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Chưa tải được thông tin show</h1><p className="mt-3 text-sm leading-6 text-zinc-600">Máy chủ hiện chưa phản hồi. Vui lòng thử tải lại trang sau ít phút.</p></section></main>;
    throw error;
  }

  return <EventPublicTemplate show={show} />;
}
