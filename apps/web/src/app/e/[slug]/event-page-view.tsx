"use client";

import { useEffect, useState } from "react";
import { CalendarDays, CheckCircle2, Clock3, Heart, Lightbulb, MapPin, Music2, QrCode, ShieldCheck, Sparkles, Ticket, Users, Zap } from "lucide-react";
import { BuyForm } from "./buy-form";
import { EventCountdown } from "./event-countdown";
import { money } from "@/lib/api";
import { getShowTicketPrice, isLegacyPromotion } from "@smartqr/event-time-validation";
import type { PublicShow, Show } from "@/lib/api";
import { Reveal } from "@/components/reveal";
const fallbackFaq = [
  ["Mua vé có cần tạo tài khoản không?", "Không. Bạn chỉ cần nhập họ tên, email và số điện thoại. Vé điện tử kèm mã QR riêng sẽ được gửi về email bạn đã đăng ký."],
  ["Mỗi vé có mã QR riêng không?", "Có. Mỗi vé được phát hành với mã QR riêng và chỉ có thể check-in một lần tại cổng sự kiện."],
  ["Thanh toán demo hoạt động thế nào?", "Bạn sẽ được chuyển tới trang thanh toán bảo mật. Với chế độ demo, đơn hàng được xác nhận tự động để bạn trải nghiệm luồng nhận vé."],
  ["Tôi có thể đổi hạng vé sau khi chọn không?", "Bạn có thể đổi hạng vé ngay trên trang trước khi gửi thông tin thanh toán. Sau khi đơn đã thanh toán, vui lòng liên hệ ban tổ chức."]
];

const fallbackBanner = "https://images.unsplash.com/photo-1540039155733-5bb30b53aa14?auto=format&fit=crop&w=1600&q=80";

function isSafeEventImage(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function cssImageUrl(value: string) {
  const escaped = value.replace(/["\\\u0000-\u001f]/g, character => `\\${character.charCodeAt(0).toString(16)} `);
  return `url("${escaped}")`;
}

export function EventPublicTemplate({ show, preview = false }: { show: PublicShow | Show; preview?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const percent = Math.min(100, Math.round(show.soldTickets / Math.max(1, show.totalTickets) * 100));
  const available = Math.max(0, show.totalTickets - show.soldTickets);
  const themeColor = /^#[0-9a-f]{6}$/i.test(show.themeColor) ? show.themeColor : "#c026d3";
  const content = show.landingContent;
  const heroOverlay = typeof content?.heroOverlay === "number" && Number.isFinite(content.heroOverlay) ? Math.min(0.8, Math.max(0.15, content.heroOverlay / 100)) : 0.42;
  const banners = content?.banners?.filter(isSafeEventImage).slice(0, 5) ?? [];
  const gallery = banners.length ? banners : [isSafeEventImage(show.bannerUrl) ? show.bannerUrl : fallbackBanner];
  const highlights = content?.highlights?.filter(item => item.title || item.description) ?? [];
  const tiers = content?.ticketTiers?.filter(tier => tier.id && tier.name && tier.price >= 0) ?? [{ id: "general", name: "Tiêu chuẩn", price: show.ticketPrice, badge: "Phổ biến nhất", benefits: ["Vị trí khán đài đẹp", "Mã QR check-in riêng", "Nhận vé qua email"] }, { id: "vip", name: "VIP", price: show.ticketPrice * 2.5, badge: "Gần sân khấu", benefits: ["Hàng ghế VIP gần sân khấu", "Check-in ưu tiên", "Quà lưu niệm sự kiện"] }, { id: "vvip", name: "VVIP", price: show.ticketPrice * 5, badge: "Trải nghiệm đỉnh cao", benefits: ["Hàng đầu + lounge riêng", "Gặp gỡ sau chương trình", "Bộ quà VVIP giới hạn"] }];
  const saleStarts = show.saleStartAt ? new Date(show.saleStartAt).getTime() : Number.NEGATIVE_INFINITY;
  const saleEnds = show.saleEndAt ? new Date(show.saleEndAt).getTime() : new Date(show.startAt).getTime();
  const saleState = now < saleStarts ? "upcoming" : now >= saleEnds ? "closed" : "open";
  const promoStarts = show.promoStartAt ? new Date(show.promoStartAt).getTime() : Number.NEGATIVE_INFINITY;
  const promoEnds = show.promoEndAt ? new Date(show.promoEndAt).getTime() : Number.POSITIVE_INFINITY;
  const promotionActive = now >= promoStarts && now < promoEnds;
  // @deprecated Read old promotion shows while new show creation rejects them.
  const isScheduledPromotion = content?.ticketModel === "promotion";
  const legacyPromotion = isLegacyPromotion(content, show.promoStartAt, show.promoEndAt);
  const publicTiers = tiers.map(tier => {
    const effectivePrice = legacyPromotion
      ? getShowTicketPrice(tier, content, show.promoStartAt, show.promoEndAt, now)
      : tier.price;
    const hasDiscount = effectivePrice < (tier.originalPrice ?? tier.price);
    return { ...tier, price: effectivePrice, effectivePrice, originalPrice: hasDiscount ? tier.originalPrice : undefined };
  });
  const faq = fallbackFaq;
  const date = new Date(show.startAt);
  const dateLabel = new Intl.DateTimeFormat("vi-VN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Ho_Chi_Minh" }).format(date);
  const timeLabel = new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Ho_Chi_Minh" }).format(date);

  return <main style={{ "--event-accent": themeColor } as React.CSSProperties} className="overflow-hidden bg-[#fffdfd] text-zinc-950">
    <header className="sticky top-0 z-40 border-b border-zinc-200/80 bg-white/95 backdrop-blur-xl">
      <div className="mx-auto flex h-[72px] max-w-7xl items-center justify-between px-4 sm:px-8">
        <a href="#top" className="flex items-center gap-3" aria-label="SmartQR Event"><span className="grid size-11 place-items-center rounded-xl bg-black text-white"><QrCode size={24} /></span><span><b className="block text-lg leading-tight tracking-tight">SmartQR</b><span className="text-[10px] font-bold uppercase tracking-[.2em] text-[color:var(--event-accent)]">SmartQR Event</span></span></a>
        <nav className="hidden items-center gap-8 text-sm font-semibold text-zinc-600 md:flex"><a className="transition hover:text-[color:var(--event-accent)]" href="#trai-nghiem">Trải nghiệm</a><a className="transition hover:text-[color:var(--event-accent)]" href="#hang-ve">Hạng vé</a><a className="transition hover:text-[color:var(--event-accent)]" href="#lich-trinh">Lịch trình</a><a className="transition hover:text-[color:var(--event-accent)]" href="#faq">FAQ</a></nav>
        <a href="#chon-ve" className="inline-flex items-center gap-2 rounded-full bg-black px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:-translate-y-0.5 hover:bg-zinc-800">Mua vé <span aria-hidden>→</span></a>
      </div>
    </header>

    <section id="top" className="relative isolate overflow-hidden bg-[#180b1d] text-white">
      <div className="absolute inset-0 -z-20 bg-cover bg-center opacity-75" style={{ backgroundImage: cssImageUrl(gallery[0]) }} />
      <div className="absolute inset-0 -z-10" style={{ background: `linear-gradient(90deg, rgba(24,11,29,${heroOverlay}), rgba(24,11,29,${heroOverlay * 0.72})), radial-gradient(ellipse at 8% 48%, rgba(201,32,223,${heroOverlay * 0.3}), transparent 36%), radial-gradient(ellipse at 84% 82%, rgba(236,45,155,${heroOverlay * 0.22}), transparent 38%)` }} />
      <div className="event-grid absolute inset-0 -z-10 opacity-30" />
      <div className="mx-auto grid max-w-7xl items-center gap-7 px-5 py-8 sm:px-8 sm:py-10 lg:grid-cols-[minmax(0,1fr)_420px] lg:gap-10 lg:py-12">
        <div className="relative z-10 flex flex-col justify-center">
          <span className="inline-flex w-fit items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-xs font-bold tracking-[.15em] text-white backdrop-blur"><Sparkles size={14} className="text-amber-300" /> SMARTQR EVENT <span className="opacity-60">•</span> {dateLabel}</span>
          <h1 className="mt-4 max-w-4xl text-4xl font-semibold leading-[1.05] tracking-tight sm:text-6xl lg:text-7xl">{show.name}</h1>
          <p className="mt-4 max-w-2xl text-base leading-7 text-zinc-200 sm:text-lg sm:leading-8">{show.description}</p>
          <p className="mt-3 text-sm text-zinc-300">{content?.heroTagline || "Một đêm được tạo nên để cùng nhớ mãi."}</p>
          <div className="mt-5 flex flex-wrap gap-2 text-sm font-medium"><span className="inline-flex items-center gap-2 rounded-full bg-white px-3.5 py-2 text-zinc-950"><Clock3 size={16} />{timeLabel} • {dateLabel}</span><span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3.5 py-2 text-white backdrop-blur"><MapPin size={16} />{show.location}</span>{content?.organizer && <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3.5 py-2 text-white backdrop-blur"><Users size={16} />Tổ chức bởi {content.organizer}</span>}</div>
          <div className="mt-5 flex flex-wrap gap-3"><a href="#chon-ve" className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-3 text-sm font-bold text-zinc-950 transition hover:-translate-y-0.5 hover:bg-fuchsia-50">{content?.ctaLabel || "Chọn vé của bạn"}<span>→</span></a><a href="#hang-ve" className="inline-flex items-center gap-2 rounded-full border border-white/30 px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/10">Xem hạng vé</a></div>
          <div className="mt-5"><EventCountdown date={show.startAt} /></div>
        </div>
        <aside id="chon-ve" className="relative z-10 scroll-mt-24 rounded-xl bg-white p-3 text-zinc-950 shadow-sm sm:p-4"><BuyForm preview={preview} promotionMode={isScheduledPromotion} slug={show.slug} price={show.ticketPrice} tiers={publicTiers} saleStartsAt={show.saleStartAt} saleEndsAt={show.saleEndAt ?? show.startAt} saleState={saleState} ctaLabel={content?.ctaLabel || "Mua vé ngay"} /><div className="mt-3 flex items-center justify-between px-1 text-xs text-zinc-600"><span>{show.soldTickets}/{show.totalTickets} vé đã bán</span><span>Còn {available} vé</span></div><div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-200"><div className="h-full rounded-full bg-fuchsia-600 transition-[width] duration-700" style={{ width: `${percent}%` }} /></div></aside>
      </div>
    </section>

    <div className="mx-auto max-w-7xl px-5 py-12 sm:px-8 sm:py-16">
      <div className="min-w-0">
        {content?.ticketModel === "promotion" && content.promotionDescription && promotionActive && <Reveal><aside className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 sm:p-5"><p className="text-xs font-semibold uppercase tracking-wide text-amber-800">Ưu đãi dành cho bạn</p><p className="mt-1 text-sm leading-6 text-amber-950">{content.promotionDescription}</p></aside></Reveal>}
        <Reveal><section id="trai-nghiem" className="scroll-mt-28 rounded-2xl border border-fuchsia-100 bg-white p-6 shadow-[0_2px_8px_rgba(24,10,35,.04)] sm:p-9"><p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[.2em] text-[color:var(--event-accent)]"><span className="size-2 rounded-full bg-[var(--event-accent)]" />Trải nghiệm 01</p><h2 className="mt-4 text-3xl font-bold tracking-tight sm:text-4xl">{content?.experienceTitle || "Trải nghiệm đáng nhớ"}</h2><p className="mt-4 max-w-3xl text-base leading-7 text-zinc-600">{show.description}</p><div className="mt-7 grid gap-3 sm:grid-cols-3">{(highlights.length ? highlights.slice(0, 3).map(item => ({ title: item.title, description: item.description, Icon: Sparkles })) : [{ title: "Âm nhạc", description: "Giai điệu dẫn dắt cả đêm", Icon: Music2 }, { title: "Ánh sáng", description: "Sân khấu rực rỡ từng khoảnh khắc", Icon: Lightbulb }, { title: "Cảm xúc", description: "Cùng nhau tạo nên ký ức", Icon: Heart }]).map(({ title, description, Icon }, index) => <article key={`${title}-${index}`} className="rounded-xl bg-fuchsia-50/80 p-5 transition duration-300 hover:-translate-y-1"><span className="grid size-11 place-items-center rounded-lg bg-white text-[color:var(--event-accent)] shadow-sm"><Icon size={21} /></span><h3 className="mt-4 font-semibold">{title}</h3><p className="mt-2 text-sm leading-6 text-zinc-600">{description}</p></article>)}</div><div className="mt-6 flex gap-3 rounded-xl bg-zinc-950 p-5 text-white"><ShieldCheck size={23} className="mt-0.5 shrink-0 text-emerald-400" /><div><b className="text-sm">Vé điện tử được phát hành an toàn bởi SmartQR.</b><p className="mt-1 text-sm text-zinc-300">Mỗi vé có mã QR riêng, sẵn sàng cho khâu check-in tại sự kiện.</p></div></div></section></Reveal>

        <Reveal><section className="mt-12"><div className="mb-5 flex items-end justify-between"><div><p className="text-xs font-bold uppercase tracking-[.2em] text-[color:var(--event-accent)]">Khoảnh khắc</p><h2 className="mt-2 text-3xl font-bold tracking-tight">{content?.galleryTitle || "Không khí sự kiện"}</h2></div><span className="text-xs text-zinc-500">{gallery.length.toString().padStart(2, "0")} hình ảnh</span></div><div className="grid gap-3 sm:grid-cols-2">{gallery.map((image, index) => <figure key={`${index}-${image.slice(0, 30)}`} className={`group relative min-h-56 overflow-hidden rounded-xl bg-zinc-900 sm:min-h-64 ${index === 0 && gallery.length > 2 ? "sm:row-span-2 sm:min-h-[530px]" : ""}`}><img src={image} alt={`${show.name} — hình ${index + 1}`} loading={index > 1 ? "lazy" : "eager"} className="absolute inset-0 h-full w-full object-cover transition-transform duration-700 group-hover:scale-[1.04]" /><div className="absolute inset-0 bg-gradient-to-t from-black/65 via-transparent to-transparent" /><figcaption className="absolute bottom-0 p-5 text-white"><span className="rounded-full bg-white/20 px-3 py-1 text-[10px] font-semibold backdrop-blur">{index === 0 ? "Vệt sáng mở màn" : index === 1 ? "Hàng trăm ánh đèn" : "Khoảnh khắc đáng nhớ"}</span><p className="mt-2 text-lg font-bold">{index === 0 ? "Ánh sáng sân khấu" : index === 1 ? "Cùng hòa nhịp" : show.name}</p></figcaption></figure>)}</div></section></Reveal>

        {content?.lineup && <Reveal><section id="lich-trinh" className="mt-16 scroll-mt-28 rounded-2xl border border-fuchsia-100 bg-white p-6 sm:p-9"><p className="text-xs font-bold uppercase tracking-[.2em] text-[color:var(--event-accent)]">Lịch trình & nghệ sĩ</p><h2 className="mt-2 text-3xl font-bold tracking-tight">Điều đang chờ bạn</h2><div className="mt-7 whitespace-pre-line border-l-2 border-fuchsia-100 pl-6 text-sm leading-8 text-zinc-700">{content.lineup}</div></section></Reveal>}

        <Reveal><section id="hang-ve" className="mt-12 scroll-mt-28"><p className="text-xs font-bold uppercase tracking-[.2em] text-[color:var(--event-accent)]">Chọn hạng vé</p><h2 className="mt-2 text-3xl font-bold tracking-tight">{content?.ticketSectionTitle || `${tiers.length} hạng vé dành cho bạn`}</h2><div className="mt-6 grid gap-3 md:grid-cols-3">{publicTiers.map((tier, index) => <article key={tier.id} className={`flex flex-col rounded-xl border bg-white p-5 transition duration-200 hover:-translate-y-0.5 hover:shadow-sm ${index === 0 ? "border-fuchsia-500 shadow-sm" : "border-zinc-200"}`}><span className="w-fit rounded-full px-3 py-1 text-[10px] font-bold text-white" style={{ background: index === 1 ? "#701a75" : index === 2 ? "#c026d3" : "#a21caf" }}>{tier.badge || (index === 0 ? "Phổ biến nhất" : index === 1 ? "Gần sân khấu" : "Trải nghiệm đỉnh cao")}</span><h3 className="mt-4 text-xl font-bold">{tier.name}</h3>{isScheduledPromotion ? <p className="mt-2 text-sm font-semibold text-emerald-700">Quét QR nhận ưu đãi</p> : <div className="mt-2 flex flex-wrap items-baseline gap-2"><p className="text-2xl font-bold text-[color:var(--event-accent)]">{money(tier.price)}</p>{tier.originalPrice && <><span className="text-sm text-zinc-400 line-through">{money(tier.originalPrice)}</span><span className="rounded-md bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700">-{Math.round((tier.originalPrice - tier.price) / tier.originalPrice * 100)}%</span></>}</div>}<ul className="mt-4 flex-1 space-y-2 text-xs leading-5 text-zinc-600">{(tier.benefits?.length ? tier.benefits : ["Mã QR check-in riêng", "Nhận vé qua email"]).map(benefit => <li key={benefit}>• {benefit}</li>)}</ul><a href={`#ve-${tier.id}`} className={`mt-5 rounded-lg px-4 py-2.5 text-center text-xs font-bold transition ${index === 0 ? "bg-black text-white hover:bg-zinc-800" : "bg-zinc-100 text-zinc-900 hover:bg-fuchsia-100"}`}>{saleState === "upcoming" ? "Chưa mở bán" : saleState === "closed" ? "Đã đóng bán" : "Chọn hạng này"}</a></article>)}</div></section></Reveal>

        <Reveal><section id="faq" className="mt-16 scroll-mt-28"><h2 className="text-3xl font-bold tracking-tight">Câu hỏi thường gặp</h2><div className="mt-5 grid gap-2">{faq.map(([question, answer]) => <details key={question} className="group rounded-xl border border-fuchsia-100 bg-white p-5"><summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-semibold">{question}<span className="transition-transform group-open:rotate-180">⌄</span></summary><p className="mt-4 text-sm leading-6 text-zinc-600">{answer}</p></details>)}</div></section></Reveal>
      </div>
    </div>

    <section className="mx-auto mb-12 max-w-7xl px-5 sm:px-8"><div className="rounded-2xl bg-gradient-to-r from-fuchsia-700 via-pink-600 to-rose-500 px-6 py-12 text-center text-white sm:py-16"><h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Một đêm — Một ký ức.</h2><p className="mx-auto mt-3 max-w-2xl text-sm leading-6 text-white/90">Giữ chỗ ngay hôm nay để không bỏ lỡ {show.name} tại {show.location}.</p><a href="#chon-ve" className="mt-6 inline-flex items-center gap-2 rounded-full bg-white px-6 py-3 text-sm font-bold text-zinc-950 transition hover:-translate-y-0.5">{content?.ctaLabel || "Chọn vé của bạn"} <span>→</span></a></div></section>
    <footer className="border-t border-zinc-200 bg-white px-5 py-6"><div className="mx-auto flex max-w-7xl flex-col gap-3 text-xs text-zinc-500 sm:flex-row sm:items-center sm:justify-between"><span className="flex items-center gap-2 font-semibold text-zinc-800"><span className="grid size-7 place-items-center rounded-md bg-black text-white"><QrCode size={16} /></span>SmartQR <span className="font-normal text-zinc-400">• {show.name}</span></span><span>Vé điện tử được phát hành an toàn bởi SmartQR</span><span>{timeLabel} • {dateLabel} · {show.location}</span></div></footer>
  </main>;
}
