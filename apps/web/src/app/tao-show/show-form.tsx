"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Calendar, Check, Copy, ExternalLink, ImagePlus, Loader2, MapPin, Monitor, Palette, Plus, Radio, Smartphone, Ticket, Trash2 } from "lucide-react";
import { api, money } from "@/lib/api";
import type { Show } from "@/lib/api";
import { EventPreviewFrame } from "@/components/event-preview-frame";
import { validateEventTimes, validateStandardShowHasPaidTier } from "@smartqr/event-time-validation";

type Result = { show_id: string; public_url: string; embed_code: string };
type Highlight = { title: string; description: string };
type TicketTier = { id: string; name: string; price: number; originalPrice: number | null; badge: string; benefits: string };
type TicketModel = "show" | "free";
const colors = ["#18181b", "#0f766e", "#b45309", "#be123c", "#6d28d9", "#1d4ed8"];
const defaultBanner = "https://images.unsplash.com/photo-1540039155733-5bb30b53aa14?auto=format&fit=crop&w=1600&q=80";

function parseVietnamDateTime(value: string) {
  const localValue = value.length === 16 ? `${value}:00` : value;
  return new Date(`${localValue}+07:00`);
}

function addHoursToVietnamDateTime(value: string, hours: number) {
  const date = parseVietnamDateTime(value);
  if (Number.isNaN(date.getTime())) return "";
  const shifted = new Date(date.getTime() + hours * 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(shifted);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "00";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

function toVietnamIso(value: string) {
  const date = parseVietnamDateTime(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function defaultVietnamDateTime() {
  const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "00";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

function minimumVietnamDateTime() {
  const date = new Date(Date.now() + 60_000);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "00";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

export function ShowForm() {
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const [name, setName] = useState("\u0110\u00eam Nh\u1ea1c ABC");
  const [description, setDescription] = useState("M\u1ed9t s\u1ef1 ki\u1ec7n \u0111\u1eb7c bi\u1ec7t v\u1edbi v\u00e9 QR nhanh ch\u00f3ng v\u00e0 an to\u00e0n.");
  const [location, setLocation] = useState("Nh\u00e0 h\u00e1t H\u00f2a B\u00ecnh, TP.HCM");
  const [startAt, setStartAt] = useState(defaultVietnamDateTime);
  const [endAt, setEndAt] = useState(() => addHoursToVietnamDateTime(defaultVietnamDateTime(), 3));
  const [endAtEdited, setEndAtEdited] = useState(false);
  const [saleStartAt, setSaleStartAt] = useState("");
  const [saleEndAt, setSaleEndAt] = useState("");
  const [ticketPrice, setTicketPrice] = useState(100000);
  const [ticketModel, setTicketModel] = useState<TicketModel>("show");
  const [paidTierSnapshot, setPaidTierSnapshot] = useState<TicketTier[] | null>(null);
  const [totalTickets, setTotalTickets] = useState(500);
  const [banners, setBanners] = useState<string[]>([defaultBanner]);
  const [themeColor, setThemeColor] = useState(colors[0]);
  const [heroOverlay, setHeroOverlay] = useState(42);
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [activeBanner, setActiveBanner] = useState(0);
  const [lineup, setLineup] = useState("");
  const [organizer, setOrganizer] = useState("");
  const [ctaLabel, setCtaLabel] = useState("Ch\u1ecdn v\u00e9 c\u1ee7a b\u1ea1n");
  const [heroTagline, setHeroTagline] = useState("M\u1ed9t \u0111\u00eam \u0111\u00e1ng nh\u1edb \u0111ang ch\u1edd b\u1ea1n");
  const [experienceTitle, setExperienceTitle] = useState("Tr\u1ea3i nghi\u1ec7m \u0111\u00e1ng nh\u1edb");
  const [galleryTitle, setGalleryTitle] = useState("Kh\u00f4ng kh\u00ed s\u1ef1 ki\u1ec7n");
  const [ticketSectionTitle, setTicketSectionTitle] = useState("Ch\u1ecdn h\u1ea1ng v\u00e9 ph\u00f9 h\u1ee3p");
  const [ticketTiers, setTicketTiers] = useState<TicketTier[]>([
    { id: "general", name: "Tiêu chuẩn", price: 100000, originalPrice: null, badge: "Phổ biến nhất", benefits: "Vị trí khán đài đẹp, Mã QR check-in riêng, Nhận vé qua email" },
    { id: "vip", name: "VIP", price: 250000, originalPrice: null, badge: "Gần sân khấu", benefits: "Hàng ghế VIP gần sân khấu, Check-in ưu tiên, Quà lưu niệm sự kiện" },
    { id: "vvip", name: "VVIP", price: 500000, originalPrice: null, badge: "Trải nghiệm đỉnh cao", benefits: "Hàng đầu + lounge riêng, Gặp gỡ sau chương trình, Bộ quà VVIP giới hạn" }
  ]);
  const [highlights, setHighlights] = useState<Highlight[]>([{ title: "Trải nghiệm đáng nhớ", description: "Một đêm hội tụ âm nhạc, ánh sáng và những khoảnh khắc chỉ có một lần." }]);
  const timeValidation = validateEventTimes({ startAt: toVietnamIso(startAt) ?? "", endAt: toVietnamIso(endAt) ?? "", saleStartAt: toVietnamIso(saleStartAt), saleEndAt: toVietnamIso(saleEndAt), ticketModel });

  function validateTimeField() {
    const fields: Record<string, string> = { startAt: "show-start-at", endAt: "show-end-at", saleStartAt: "sale-start-at", saleEndAt: "sale-end-at" };
    const errors: Record<string, string> = {};
    for (const item of timeValidation.errors) errors[fields[item.field] ?? item.field] = item.message;
    setFieldErrors(current => {
      const next = { ...current };
      Object.values(fields).forEach(field => delete next[field]);
      return { ...next, ...errors };
    });
  }

  function timeError(field: string, id: string) {
    return fieldErrors[id] || timeValidation.errors.find(error => error.field === field)?.message;
  }

  const previewShow = useMemo<Show>(() => ({
    id: "preview",
    slug: name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "preview",
    name,
    description,
    bannerUrl: banners[0] || defaultBanner,
    landingContent: {
      ticketModel,
      banners,
      heroOverlay,
      highlights,
      lineup,
      organizer,
      ctaLabel,
      heroTagline,
      experienceTitle,
      galleryTitle,
      ticketSectionTitle,
      ticketTiers: ticketTiers.map(({ originalPrice, ...tier }) => ({ ...tier, ...(ticketModel === "show" && originalPrice !== null ? { originalPrice } : {}), benefits: tier.benefits.split(",").map(value => value.trim()).filter(Boolean) }))
    },
    themeColor,
    location,
    startAt: Number.isNaN(parseVietnamDateTime(startAt).getTime()) ? new Date().toISOString() : parseVietnamDateTime(startAt).toISOString(),
    endAt: toVietnamIso(endAt) ?? undefined,
    saleStartAt: toVietnamIso(saleStartAt),
    saleEndAt: toVietnamIso(saleEndAt),
    ticketPrice,
    totalTickets,
    soldTickets: Math.min(4, totalTickets)
  }), [name, description, banners, heroOverlay, highlights, lineup, organizer, ctaLabel, heroTagline, experienceTitle, galleryTitle, ticketSectionTitle, ticketTiers, themeColor, location, startAt, endAt, saleStartAt, saleEndAt, ticketModel, ticketPrice, totalTickets]);

  function clearFieldError(field: string) {
    setFieldErrors(current => current[field] ? { ...current, [field]: "" } : current);
  }

  function reportFieldErrors(errors: Record<string, string>) {
    setFieldErrors(errors);
    setError("");
    const first = Object.keys(errors).find(field => errors[field]);
    if (first) requestAnimationFrame(() => {
      const target = formRef.current?.querySelector<HTMLElement>(`#${CSS.escape(first)}`);
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
      const input = target?.matches("input, textarea, select, button") ? target : target?.querySelector<HTMLElement>("input, textarea, select, button");
      input?.focus({ preventScroll: true });
    });
  }

  function addBanner(file?: File) {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { reportFieldErrors({ "banner-upload": "Chỉ nhận ảnh PNG, JPG hoặc WebP." }); return; }
    if (banners.length >= 5) { reportFieldErrors({ "banner-upload": "Chỉ có thể thêm tối đa 5 ảnh cho trang sự kiện." }); return; }
    if (file.size > 1_500_000) { reportFieldErrors({ "banner-upload": "Mỗi banner cần nhỏ hơn 1.5 MB để tải lên ổn định." }); return; }
    const currentChars = banners.reduce((sum, banner) => sum + banner.length, 0);
    const nextChars = Math.ceil(file.size * 4 / 3) + 64;
    const duplicatedCoverChars = banners.length ? banners[0].length : nextChars;
    if (currentChars + nextChars + duplicatedCoverChars > 7_500_000) { reportFieldErrors({ "banner-upload": "Tổng dung lượng ảnh quá lớn. Hãy giảm số ảnh hoặc chọn ảnh nhỏ hơn." }); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result);
      setBanners(current => [...current, value]);
      setActiveBanner(banners.length);
      setError("");
      clearFieldError("banner-upload");
    };
    reader.readAsDataURL(file);
  }

  async function submit(formData: FormData) {
    setError("");
    setFieldErrors({});
    const cleanName = name.trim();
    const cleanDescription = description.trim();
    const cleanLocation = location.trim();
    const startDate = parseVietnamDateTime(startAt);
    const endDate = parseVietnamDateTime(endAt);
    const payoutAccount = String(formData.get("payout_account") ?? "").trim();
    const tierIds = new Set(ticketTiers.map(tier => tier.id));
    const errors: Record<string, string> = {};
    const timeFieldIds: Record<string, string> = { startAt: "show-start-at", endAt: "show-end-at", saleStartAt: "sale-start-at", saleEndAt: "sale-end-at" };
    for (const item of timeValidation.errors) errors[timeFieldIds[item.field] ?? item.field] = item.message;
    if (cleanName.length < 2 || cleanName.length > 100) errors["show-name"] = "Tên show cần từ 2 đến 100 ký tự.";
    if (cleanDescription.length < 10 || cleanDescription.length > 600) errors["show-description"] = "Mô tả cần từ 10 đến 600 ký tự.";
    if (!Number.isFinite(startDate.getTime()) || startDate.getTime() <= Date.now()) errors["show-start-at"] = "Ngày giờ diễn ra phải ở trong tương lai.";
    if (cleanLocation.length < 2 || cleanLocation.length > 180) errors["show-location"] = "Địa điểm cần từ 2 đến 180 ký tự.";
    if (!Number.isInteger(totalTickets) || totalTickets < 1 || totalTickets > 1_000_000) errors["ticket-count"] = "Số lượng vé phải từ 1 đến 1.000.000.";
    if (!/^#[0-9a-f]{6}$/i.test(themeColor)) errors["theme-color"] = "Màu nhận diện không hợp lệ.";
    const hasPaidTickets = ticketModel !== "free" && ticketTiers.some(tier => tier.price > 0);
    if (hasPaidTickets && !/^\d{6,20}$/.test(payoutAccount)) errors["payout-account"] = "STK demo cần từ 6 đến 20 chữ số.";
    if (ticketTiers.length < 1 || ticketTiers.length > 6 || tierIds.size !== ticketTiers.length) errors["ticket-tier-add"] = "Cần từ 1 đến 6 hạng vé, mỗi hạng có mã riêng.";
    if (ticketModel === "free" && ticketTiers.some(tier => tier.price !== 0 || tier.originalPrice !== null)) errors["ticket-tier-add"] = "Mô hình vé miễn phí chỉ nhận các hạng vé 0đ, không có giá gốc.";
    const paidTierValidation = validateStandardShowHasPaidTier(ticketModel, ticketTiers);
    if (!paidTierValidation.valid) errors["ticket-tier-add"] = paidTierValidation.errors[0].message;
    for (const [index, tier] of ticketTiers.entries()) {
      if (tier.name.trim().length < 1 || tier.name.trim().length > 40) errors[`ticket-tier-name-${tier.id}`] = `Hạng vé ${index + 1} cần có tên từ 1 đến 40 ký tự.`;
      if (!Number.isInteger(tier.price) || tier.price < 0 || tier.price > 1_000_000_000) errors[`ticket-tier-price-${tier.id}`] = `Giá hạng vé ${index + 1} phải từ 0 đến 1.000.000.000 đ.`;
      if (ticketModel === "show" && tier.originalPrice !== null && (!Number.isInteger(tier.originalPrice) || tier.originalPrice <= tier.price || tier.originalPrice > 1_000_000_000)) errors[`ticket-tier-original-price-${tier.id}`] = "Giá gốc phải cao hơn giá bán và tối đa 1.000.000.000 đ.";
      if (tier.badge.length > 50) errors[`ticket-tier-badge-${tier.id}`] = "Nhãn gợi ý tối đa 50 ký tự.";
      if (tier.benefits.length > 240 || tier.benefits.split(",").filter(value => value.trim()).length > 8 || tier.benefits.split(",").some(value => value.trim().length > 120)) errors[`ticket-tier-benefits-${tier.id}`] = "Tối đa 8 quyền lợi, mỗi quyền lợi tối đa 120 ký tự.";
    }
    if (highlights.length > 4 || highlights.some(item => item.title.length > 80 || item.description.length > 180)) errors["highlights-section"] = "Tối đa 4 điểm nổi bật; tiêu đề tối đa 80 và mô tả tối đa 180 ký tự.";
    if (lineup.length > 1000 || organizer.length > 180 || ctaLabel.length > 40 || heroTagline.length > 100 || experienceTitle.length > 80 || galleryTitle.length > 80 || ticketSectionTitle.length > 80) errors["public-content-section"] = "Một số nội dung trang public vượt quá giới hạn ký tự.";
    if (banners.length > 5) errors["banner-upload"] = "Chỉ có thể tải tối đa 5 ảnh banner.";
    if (Object.keys(errors).length) { reportFieldErrors(errors); return; }
    const firstTierPrice = ticketModel !== "show" ? 0 : ticketTiers[0]?.price ?? 0;
    const payload = { name: cleanName, banner: banners[0] || defaultBanner, theme_color: themeColor, location: cleanLocation, start_at: startDate.toISOString(), end_at: endDate.toISOString(), sale_start_at: toVietnamIso(saleStartAt), sale_end_at: toVietnamIso(saleEndAt), ticket_price: firstTierPrice, total_tickets: totalTickets, description: cleanDescription, landing_content: { ticketModel, banners, heroOverlay, highlights: highlights.filter(item => item.title.trim() || item.description.trim()), lineup: lineup.trim(), organizer: organizer.trim(), ctaLabel: ctaLabel.trim(), heroTagline: heroTagline.trim(), experienceTitle: experienceTitle.trim(), galleryTitle: galleryTitle.trim(), ticketSectionTitle: ticketSectionTitle.trim(), ticketTiers: ticketTiers.map(({ originalPrice, ...tier }) => ({ ...tier, price: ticketModel === "free" ? 0 : tier.price, ...(ticketModel === "show" && originalPrice !== null ? { originalPrice } : {}), name: tier.name.trim(), badge: ticketModel === "free" ? "" : tier.badge.trim(), benefits: tier.benefits.split(",").map(value => value.trim()).filter(Boolean) })) }, payout_account: { account: payoutAccount || "0000000000", bank: "DEMO Bank" } };
    if (JSON.stringify(payload).length > 7_500_000) { reportFieldErrors({ "banner-upload": "Tổng dữ liệu vé và ảnh vượt 7.5 MB. Hãy giảm số ảnh hoặc chọn ảnh nhỏ hơn." }); return; }
    setLoading(true);
    try {
      const created = await api<Result>("/shows", { method: "POST", body: JSON.stringify(payload) });
      if (created) setResult(created);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Không tạo được show. Vui lòng thử lại."); }
    finally { setLoading(false); }
  }

  return <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_440px]">
    <form ref={formRef} noValidate action={submit} className="panel overflow-hidden">
      <fieldset disabled={loading || Boolean(result)} className="min-w-0 border-0 p-0">
      <div className="border-b border-zinc-200 bg-zinc-50 p-5"><div className="flex items-center gap-3"><div className="grid size-10 place-items-center rounded-lg bg-white text-zinc-800"><Palette size={18} /></div><div><h2 className="font-semibold">Thiết lập show và vé</h2><p className="mt-1 text-sm text-zinc-500">Chọn mô hình trước, sau đó cấu hình nội dung phù hợp.</p></div></div><div className="mt-4 flex items-center gap-2" aria-label="Tiến độ biểu mẫu">{["Mô hình", "Thông tin", "Nội dung", "Vé"].map((step, index) => <div key={step} className="flex flex-1 items-center gap-2"><span className={`grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-semibold ${index === 0 ? "bg-zinc-900 text-white" : "bg-white text-zinc-500 ring-1 ring-zinc-200"}`}>{index + 1}</span><span className="hidden text-[11px] text-zinc-500 sm:block">{step}</span>{index < 3 && <span className="h-px flex-1 bg-zinc-200" />}</div>)}</div></div>
      <div className="grid gap-7 p-5 md:p-6">
        <EditorSection number="01" title={"M\u00f4 h\u00ecnh ph\u00e1t h\u00e0nh v\u00e9"}>
          <p className="mb-3 text-sm text-zinc-500">Chọn cách phát hành vé: bán vé theo hạng hoặc phát vé miễn phí.</p>
          <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Chọn mô hình phát hành vé">
            {([
              { id: "show", title: "Show / sự kiện", detail: "Bán vé nhiều hạng theo chương trình.", icon: "🎟" },
              { id: "free", title: "Vé miễn phí", detail: "Phát vé 0đ, khách nhận QR không thanh toán.", icon: "🎁" }
            ] as const).map(model => <button key={model.id} type="button" role="radio" aria-checked={ticketModel === model.id} onClick={() => {
              const previousModel = ticketModel;
              setTicketModel(model.id);
              if (model.id === "free") {
                if (previousModel === "show") setPaidTierSnapshot(ticketTiers);
                setTicketPrice(0);
                setTicketTiers(items => items.map((tier, index) => ({ ...tier, price: 0, originalPrice: null, badge: "", name: index === 0 ? "Vé miễn phí" : tier.name })));
              } else {
                const restoredTiers = previousModel === "free" && paidTierSnapshot ? paidTierSnapshot : ticketTiers;
                setTicketPrice(restoredTiers[0]?.price ?? ticketPrice);
                setTicketTiers(restoredTiers.map((tier, index) => ({ ...tier, name: index === 0 && previousModel === "free" ? "Tiêu chuẩn" : tier.name, originalPrice: null, badge: index === 0 ? "Phổ biến nhất" : tier.badge })));
              }
            }} className={`rounded-lg border p-4 text-left transition hover:scale-[1.01] ${ticketModel === model.id ? "border-zinc-900 bg-zinc-50 ring-1 ring-zinc-900" : "border-zinc-200 bg-white hover:border-zinc-400"}`}><span className="text-xl" aria-hidden="true">{model.icon}</span><span className="mt-2 block text-sm font-semibold text-zinc-900">{model.title}</span><span className="mt-1 block text-xs leading-5 text-zinc-500">{model.detail}</span></button>)}
          </div>
        </EditorSection>

        <EditorSection number="02" title={"Th\u00f4ng tin s\u1ef1 ki\u1ec7n"}>
          <div className="grid gap-4"><Field label={"T\u00ean s\u1ef1 ki\u1ec7n / chi\u1ebfn d\u1ecbch"}><input id="show-name" aria-invalid={Boolean(fieldErrors["show-name"])} required minLength={2} maxLength={100} className="field" value={name} onChange={event => { setName(event.target.value); clearFieldError("show-name"); }} /><InlineError message={fieldErrors["show-name"]} /></Field><Field label={"M\u00f4 t\u1ea3"}><textarea id="show-description" aria-invalid={Boolean(fieldErrors["show-description"])} required minLength={10} maxLength={600} className="field min-h-28" value={description} onChange={event => { setDescription(event.target.value); clearFieldError("show-description"); }} /><span className="text-right text-[11px] text-zinc-400">{description.length}/600</span><InlineError message={fieldErrors["show-description"]} /></Field><div className="grid gap-4 sm:grid-cols-2"><Field label={"B\u1eaft \u0111\u1ea7u \u00b7 dd/MM/yyyy \u00b7 24 gi\u1edd"}><input id="show-start-at" aria-invalid={Boolean(fieldErrors["show-start-at"])} required type="datetime-local" min={minimumVietnamDateTime()} className="field" value={startAt} onBlur={validateTimeField} onChange={event => { const value = event.target.value; setStartAt(value); if (!endAtEdited) setEndAt(addHoursToVietnamDateTime(value, 3)); clearFieldError("show-start-at"); }} />{!Number.isNaN(parseVietnamDateTime(startAt).getTime()) && <span className="text-xs font-normal text-zinc-500">{new Intl.DateTimeFormat("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Ho_Chi_Minh" }).format(parseVietnamDateTime(startAt))}</span>}<InlineError message={timeError("startAt", "show-start-at")} /></Field><Field label={"K\u1ebft th\u00fac \u00b7 dd/MM/yyyy \u00b7 24 gi\u1edd"}><input id="show-end-at" aria-invalid={Boolean(fieldErrors["show-end-at"])} required type="datetime-local" min={startAt} max={addHoursToVietnamDateTime(startAt, 30 * 24)} className="field" value={endAt} onBlur={validateTimeField} onChange={event => { setEndAt(event.target.value); setEndAtEdited(true); clearFieldError("show-end-at"); }} />{!Number.isNaN(parseVietnamDateTime(endAt).getTime()) && <span className="text-xs font-normal text-zinc-500">{new Intl.DateTimeFormat("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Ho_Chi_Minh" }).format(parseVietnamDateTime(endAt))}</span>}<InlineError message={timeError("endAt", "show-end-at")} /></Field></div><Field label={"\u0110\u1ecba \u0111i\u1ec3m"}><input id="show-location" aria-invalid={Boolean(fieldErrors["show-location"])} required minLength={2} maxLength={180} className="field" value={location} onChange={event => { setLocation(event.target.value); clearFieldError("show-location"); }} /><InlineError message={fieldErrors["show-location"]} /></Field><details className="rounded-lg border border-zinc-200 p-4"><summary className="cursor-pointer text-sm font-semibold">Tùy chọn nâng cao</summary><p className="mt-1 text-xs text-zinc-500">Bỏ trống giờ mở bán để mở khi sự kiện được duyệt; giờ đóng bán mặc định là lúc sự kiện bắt đầu.</p><div className="mt-4 grid gap-4 sm:grid-cols-2"><Field label={"M\u1edf b\u00e1n v\u00e9"}><input id="sale-start-at" type="datetime-local" min={minimumVietnamDateTime()} max={endAt} className="field" value={saleStartAt} onBlur={validateTimeField} onChange={event => { setSaleStartAt(event.target.value); clearFieldError("sale-start-at"); }} /><InlineError message={timeError("saleStartAt", "sale-start-at")} /></Field><Field label={"\u0110\u00f3ng b\u00e1n v\u00e9"}><input id="sale-end-at" type="datetime-local" min={saleStartAt || minimumVietnamDateTime()} max={endAt} className="field" value={saleEndAt} onBlur={validateTimeField} onChange={event => { setSaleEndAt(event.target.value); clearFieldError("sale-end-at"); }} /><InlineError message={timeError("saleEndAt", "sale-end-at")} /></Field></div></details>
          </div>
        </EditorSection>

        <EditorSection number="03" title={"B\u1ed9 s\u01b0u t\u1eadp banner"}>
          <div className="grid gap-4">
            <div className="relative overflow-hidden rounded-xl bg-zinc-950 text-white [perspective:1000px]"><div className="absolute inset-0 bg-cover bg-center transition-transform duration-700 hover:scale-[1.03]" style={{ backgroundImage: `linear-gradient(90deg,rgba(0,0,0,${heroOverlay / 100}),rgba(0,0,0,${heroOverlay / 250})),url(${banners[activeBanner] || defaultBanner})` }} /><div className="relative flex min-h-48 flex-col justify-end p-5 sm:min-h-56 sm:p-7"><span className="mb-3 w-fit rounded-full border border-white/25 bg-black/25 px-3 py-1 text-[10px] tracking-wide backdrop-blur">SMARTQR EVENT</span><h3 className="max-w-xl text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">{name || "Tên sự kiện"}</h3><p className="mt-2 max-w-lg line-clamp-2 text-xs leading-5 text-zinc-100">{description}</p></div></div>
            <div id="banner-upload" className="flex flex-col gap-2"><div className="flex gap-3 overflow-x-auto pb-1">{banners.map((image, index) => <div key={`${index}-${image.slice(0, 32)}`} className={`group relative h-20 w-28 shrink-0 overflow-hidden rounded-lg border-2 ${activeBanner === index ? "border-zinc-900" : "border-transparent"}`}><button type="button" onClick={() => setActiveBanner(index)} className="h-full w-full bg-cover bg-center" style={{ backgroundImage: `url(${image})` }} aria-label={`Xem banner ${index + 1}`} /><button type="button" onClick={() => { setBanners(items => items.filter((_, i) => i !== index)); setActiveBanner(Math.max(0, activeBanner - (index <= activeBanner ? 1 : 0))); }} className="absolute right-1 top-1 grid size-6 place-items-center rounded-md bg-black/65 text-white opacity-100 sm:opacity-0 sm:group-hover:opacity-100" aria-label={`Xóa banner ${index + 1}`}><Trash2 size={12} /></button><span className="absolute bottom-1 left-1 rounded bg-black/55 px-1.5 py-0.5 text-[9px] text-white">{index === 0 ? "Ảnh bìa" : `Ảnh ${index + 1}`}</span></div>)}
              <label className="grid h-20 w-28 shrink-0 cursor-pointer place-items-center rounded-lg border border-dashed border-zinc-300 bg-zinc-50 text-zinc-600 transition hover:bg-zinc-100"><span className="grid justify-items-center gap-1 text-[10px] font-medium"><ImagePlus size={18} />Thêm banner</span><input className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" onChange={event => { addBanner(event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>
            </div><InlineError message={fieldErrors["banner-upload"]} /></div><p className="text-xs text-zinc-500">Tối đa 5 ảnh PNG, JPG hoặc WebP; mỗi ảnh dưới 1.5 MB, tổng dữ liệu gửi tối đa 7.5 MB.</p>
            <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3"><div className="flex items-center justify-between gap-3"><label htmlFor="hero-overlay" className="text-xs font-medium text-zinc-700">Độ phủ màu trên ảnh bìa</label><span className="text-xs tabular-nums text-zinc-500">{heroOverlay}%</span></div><input id="hero-overlay" type="range" min={15} max={80} value={heroOverlay} onChange={event => setHeroOverlay(Number(event.target.value))} className="mt-2 w-full accent-zinc-900" /><p className="mt-1 text-[11px] text-zinc-500">Giảm độ phủ để ảnh bạn tải lên hiển thị rõ hơn.</p></div>
            <div><p className="mb-3 text-xs font-medium text-zinc-600">Màu nhận diện</p><div className="flex flex-wrap items-center gap-2">{colors.map(color => <button key={color} type="button" onClick={() => setThemeColor(color)} className={`grid size-9 place-items-center rounded-full border-2 transition hover:scale-105 ${themeColor === color ? "border-zinc-900" : "border-white ring-1 ring-zinc-200"}`} style={{ backgroundColor: color }} aria-label={`Chọn màu ${color}`}>{themeColor === color && <Check size={15} className="text-white" />}</button>)}<label className="relative grid size-9 cursor-pointer place-items-center overflow-hidden rounded-full border border-zinc-200 bg-white"><Palette size={15} className="pointer-events-none" /><input type="color" value={themeColor} onChange={event => setThemeColor(event.target.value)} className="absolute inset-0 cursor-pointer opacity-0" aria-label="Chọn màu tùy chỉnh" /></label><code className="ml-1 text-xs text-zinc-500">{themeColor}</code></div></div>
          </div>
        </EditorSection>

        <EditorSection number="04" title={"N\u1ed9i dung trang public"}>
          <div className="grid gap-4"><Field label="Dòng giới thiệu trên ảnh bìa"><input className="field" value={heroTagline} maxLength={100} onChange={event => setHeroTagline(event.target.value)} placeholder="Một đêm đáng nhớ đang chờ bạn" /></Field><div className="grid gap-4 sm:grid-cols-2"><Field label="Tiêu đề phần trải nghiệm"><input className="field" value={experienceTitle} maxLength={80} onChange={event => setExperienceTitle(event.target.value)} /></Field><Field label="Tiêu đề thư viện ảnh"><input className="field" value={galleryTitle} maxLength={80} onChange={event => setGalleryTitle(event.target.value)} /></Field></div><Field label="Tiêu đề phần hạng vé"><input className="field" value={ticketSectionTitle} maxLength={80} onChange={event => setTicketSectionTitle(event.target.value)} /></Field><Field label="Nghệ sĩ / lịch trình"><textarea className="field min-h-20" value={lineup} onChange={event => setLineup(event.target.value)} maxLength={1000} placeholder="Ví dụ: 19:00 Mở cửa · 20:00 Ban nhạc ABC · 21:30 Khách mời" /></Field><Field label="Giới thiệu đơn vị tổ chức"><input className="field" value={organizer} maxLength={180} onChange={event => setOrganizer(event.target.value)} placeholder="Tên đơn vị hoặc lời nhắn tới khán giả" /></Field><Field label="Nhãn nút mua vé"><input className="field" value={ctaLabel} maxLength={40} onChange={event => setCtaLabel(event.target.value)} /></Field>
            <div className="grid gap-3">{highlights.map((item, index) => <div key={index} className="grid gap-3 rounded-lg border border-zinc-200 bg-zinc-50/60 p-3 sm:grid-cols-[1fr_1.4fr_auto]"><input className="field bg-white" aria-label={`Tiêu đề điểm nổi bật ${index + 1}`} placeholder="Tiêu đề" value={item.title} maxLength={80} onChange={event => setHighlights(items => items.map((entry, i) => i === index ? { ...entry, title: event.target.value } : entry))} /><input className="field bg-white" aria-label={`Mô tả điểm nổi bật ${index + 1}`} placeholder="Mô tả ngắn" value={item.description} maxLength={180} onChange={event => setHighlights(items => items.map((entry, i) => i === index ? { ...entry, description: event.target.value } : entry))} /><button type="button" className="btn btn-secondary justify-center px-3" onClick={() => setHighlights(items => items.filter((_, i) => i !== index))} aria-label="Xóa nội dung"><Trash2 size={15} /></button></div>)}<button type="button" className="btn btn-secondary w-fit bg-white" disabled={highlights.length >= 4} onClick={() => setHighlights(items => [...items, { title: "", description: "" }])}><Plus size={15} />Thêm thông tin</button></div>
          </div>
        </EditorSection>

        <EditorSection number="05" title={"V\u00e9 v\u00e0 thanh to\u00e1n"}>
          {timeValidation.warnings.map(warning => <p key={warning.code} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">{warning.message}</p>)}
          {ticketModel === "free" && <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs leading-5 text-emerald-900">Vé được phát hành miễn phí 0đ. Khách vẫn để lại thông tin để nhận QR riêng.</p>}
          <div className="grid gap-4 sm:grid-cols-2"><Field label={"S\u1ed1 l\u01b0\u1ee3ng v\u00e9"}><input id="ticket-count" aria-invalid={Boolean(fieldErrors["ticket-count"])} required type="number" min={1} max={1000000} step={1} className="field" value={totalTickets} onChange={event => { setTotalTickets(Number(event.target.value)); clearFieldError("ticket-count"); }} /><InlineError message={fieldErrors["ticket-count"]} /></Field></div>
          {ticketModel !== "free" && ticketTiers.some(tier => tier.price > 0) && <Field label={"STK nh\u1eadn ti\u1ec1n demo"}><input id="payout-account" aria-invalid={Boolean(fieldErrors["payout-account"])} required name="payout_account" inputMode="numeric" pattern="[0-9]{6,20}" minLength={6} maxLength={20} title="Nhập từ 6 đến 20 chữ số" className="field" defaultValue="0123456789" onChange={() => clearFieldError("payout-account")} /><span className="text-xs font-normal text-zinc-500">Tài khoản giả lập, chưa chuyển tiền thật.</span><InlineError message={fieldErrors["payout-account"]} /></Field>}
          <div className="mt-5 grid gap-3 sm:grid-cols-2">{ticketTiers.map((tier, index) => <div key={tier.id} className="grid gap-3 rounded-lg border border-zinc-200 p-3 sm:grid-cols-2"><div className="flex items-start gap-2"><Field label={`Hạng vé ${index + 1}`}><input id={`ticket-tier-name-${tier.id}`} aria-invalid={Boolean(fieldErrors[`ticket-tier-name-${tier.id}`])} required minLength={1} maxLength={40} className="field" value={tier.name} onChange={event => { setTicketTiers(items => items.map((item, i) => i === index ? { ...item, name: event.target.value } : item)); clearFieldError(`ticket-tier-name-${tier.id}`); }} /><InlineError message={fieldErrors[`ticket-tier-name-${tier.id}`]} /></Field>{ticketTiers.length > 1 && <button type="button" className="btn btn-secondary mt-6 justify-center px-3" aria-label={`Xóa hạng vé ${index + 1}`} onClick={() => { const remaining = ticketTiers.filter((_, i) => i !== index); setTicketTiers(remaining); if (index === 0 && remaining[0]) { setTicketPrice(remaining[0].price); } }}><Trash2 size={15} /></button>}</div><Field label={"Gi\u00e1 b\u00e1n (\u0111)"}><input id={`ticket-tier-price-${tier.id}`} aria-invalid={Boolean(fieldErrors[`ticket-tier-price-${tier.id}`])} required className="field" type="number" min={0} max={1000000000} step={1} value={tier.price} disabled={ticketModel === "free"} onChange={event => { setTicketTiers(items => items.map((item, i) => i === index ? { ...item, price: Number(event.target.value) } : item)); if (index === 0) { setTicketPrice(Number(event.target.value)); } clearFieldError(`ticket-tier-price-${tier.id}`); }} /><InlineError message={fieldErrors[`ticket-tier-price-${tier.id}`]} /></Field>{ticketModel === "show" && <Field label={"Gi\u00e1 g\u1ed1c, n\u1ebfu c\u00f3"}><input id={`ticket-tier-original-price-${tier.id}`} aria-invalid={Boolean(fieldErrors[`ticket-tier-original-price-${tier.id}`])} className="field" type="number" min={1} max={1000000000} step={1} value={tier.originalPrice ?? ""} onChange={event => { const raw = event.target.value; setTicketTiers(items => items.map((item, i) => i === index ? { ...item, originalPrice: raw === "" ? null : Number(raw) } : item)); clearFieldError(`ticket-tier-original-price-${tier.id}`); }} /><InlineError message={fieldErrors[`ticket-tier-original-price-${tier.id}`]} /></Field>}{ticketModel !== "free" && <Field label={"Nhãn gợi ý"}><input id={`ticket-tier-badge-${tier.id}`} aria-invalid={Boolean(fieldErrors[`ticket-tier-badge-${tier.id}`])} className="field" value={tier.badge} maxLength={50} onChange={event => { setTicketTiers(items => items.map((item, i) => i === index ? { ...item, badge: event.target.value } : item)); clearFieldError(`ticket-tier-badge-${tier.id}`); }} /><InlineError message={fieldErrors[`ticket-tier-badge-${tier.id}`]} /></Field>}<Field label={"Quyền lợi, phân cách bằng dấu phẩy"}><input id={`ticket-tier-benefits-${tier.id}`} aria-invalid={Boolean(fieldErrors[`ticket-tier-benefits-${tier.id}`])} className="field" value={tier.benefits} maxLength={240} onChange={event => { setTicketTiers(items => items.map((item, i) => i === index ? { ...item, benefits: event.target.value } : item)); clearFieldError(`ticket-tier-benefits-${tier.id}`); }} /><InlineError message={fieldErrors[`ticket-tier-benefits-${tier.id}`]} /></Field></div>)}<div id="ticket-tier-add"><button type="button" className="btn btn-secondary w-fit bg-white" disabled={ticketTiers.length >= 6} onClick={() => setTicketTiers(items => [...items, { id: `tier-${Date.now()}`, name: ticketModel === "free" ? "Vé miễn phí" : "H\u1ea1ng v\u00e9 m\u1edbi", price: ticketModel === "free" ? 0 : ticketPrice, originalPrice: null, badge: ticketModel === "free" ? "" : "", benefits: "Mã QR check-in riêng, Nhận vé qua email" }])}><Plus size={15} />Thêm hạng vé</button><InlineError message={fieldErrors["ticket-tier-add"]} /></div></div>
        </EditorSection>

        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <button className="btn btn-primary w-full" disabled={loading || !timeValidation.valid}>{loading ? <Loader2 size={16} className="animate-spin" /> : <Radio size={16} />}{loading ? "\u0110ang g\u1eedi duy\u1ec7t..." : "G\u1eedi duy\u1ec7t s\u1ef1 ki\u1ec7n"}</button>
      </div>
      </fieldset>
    </form>

    <aside className="grid gap-4 xl:sticky xl:top-20">
      <section className="panel overflow-hidden">
        <div className="flex items-center justify-between border-b border-zinc-200 p-4">
          <div><h2 className="font-semibold">Xem trước trang public</h2><p className="mt-1 text-xs text-zinc-500">Dùng cùng giao diện với trang khách sẽ mở</p></div>
          <div className="flex rounded-lg bg-zinc-100 p-1"><PreviewButton active={device === "desktop"} label="Desktop" onClick={() => setDevice("desktop")}><Monitor size={15} /></PreviewButton><PreviewButton active={device === "mobile"} label="Mobile" onClick={() => setDevice("mobile")}><Smartphone size={15} /></PreviewButton></div>
        </div>
        <div className="bg-zinc-100 p-3 sm:p-4"><EventPreviewFrame show={previewShow} device={device} /></div>
      </section>
      {result && <section className="panel border-emerald-200 p-5"><div className="flex items-center gap-2 text-emerald-700"><Check size={17} /><h2 className="font-semibold">&Dstrok;&atilde; g&#7917;i s&#7921; ki&#7879;n &#273;&#7875; duy&#7879;t</h2></div><p className="mt-2 text-sm leading-5 text-zinc-600">S&#7921; ki&#7879;n &#273;ang ch&#7901; duy&#7879;t, ch&#432;a m&#7903; b&aacute;n c&ocirc;ng khai.</p><div className="mt-4 grid gap-3"><Link className="btn btn-primary" href={result.public_url} target="_blank"><ExternalLink size={15} />M&#7903; trang public</Link><div className="overflow-x-auto rounded-lg bg-zinc-50 p-3 font-mono text-[10px] text-zinc-600">{result.embed_code}</div><button type="button" className="btn btn-secondary bg-white text-xs" onClick={() => navigator.clipboard.writeText(result.embed_code)}><Copy size={14} />Copy iframe</button><details className="rounded-lg border border-zinc-200 p-3"><summary className="cursor-pointer text-sm font-semibold">Checklist tr&#432;&#7899;c khi m&#7903; b&aacute;n</summary><ul className="mt-3 grid list-disc gap-2 pl-5 text-xs leading-5 text-zinc-600"><li>Ki&#7875;m tra t&ecirc;n, ng&agrave;y gi&#7901;, &#273;&#7883;a &#273;i&#7875;m v&agrave; h&igrave;nh &#7843;nh.</li><li>Ki&#7875;m tra gi&aacute;, s&#7889; l&#432;&#7907;ng v&agrave; th&ocirc;ng tin nh&#7853;n ti&#7873;n n&#7871;u c&oacute; v&eacute; thu ph&iacute;.</li><li>M&#7903; trang public tr&ecirc;n &#273;i&#7879;n tho&#7841;i v&agrave; desktop; th&#7917; &#273;&#7863;t v&eacute;.</li><li>Th&#7917; qu&eacute;t QR t&#7841;i &#273;i&#7875;m check-in.</li></ul></details><details className="rounded-lg border border-zinc-200 p-3"><summary className="cursor-pointer text-sm font-semibold">K&ecirc;nh ph&aacute;t h&agrave;nh sau khi &#273;&#432;&#7907;c duy&#7879;t</summary><div className="mt-3 grid gap-2 text-xs leading-5 text-zinc-600"><p><b className="text-zinc-900">Show / v&eacute; &#432;u &#273;&atilde;i:</b> g&#7917;i trang public ho&#7863;c nh&uacute;ng iframe.</p><p><b className="text-zinc-900">V&eacute; mi&#7877;n ph&iacute;:</b> chia s&#7867; trang nh&#7853;n v&eacute;; m&#7895;i kh&aacute;ch nh&#7853;n QR ri&ecirc;ng.</p><p><b className="text-zinc-900">X&aacute;c minh:</b> qu&eacute;t QR online ho&#7863;c qua Gate app m&#7841;ng LAN.</p></div></details><div className="rounded-lg bg-zinc-50 p-3"><b className="text-sm">Lu&#7891;ng v&eacute;</b><p className="mt-1 text-xs leading-5 text-zinc-600">Show: t&#7841;o &rarr; duy&#7879;t &rarr; m&#7903; b&aacute;n &rarr; check-in. &#431;u &#273;&atilde;i: t&#7841;o chi&#7871;n d&#7883;ch &rarr; kh&aacute;ch mua v&eacute; gi&#7843;m gi&aacute; &rarr; qu&eacute;t QR. Mi&#7877;n ph&iacute;: ph&aacute;t v&eacute; &rarr; kh&aacute;ch nh&#7853;n QR &rarr; check-in.</p></div></div></section>}
    </aside>
  </div>;
}

function EditorSection({ number, title, children }: { number: string; title: string; children: React.ReactNode }) { return <section><div className="mb-4 flex items-center gap-2"><span className="grid size-6 place-items-center rounded-full bg-zinc-100 text-[10px] font-semibold text-zinc-700">{number}</span><h3 className="text-sm font-semibold">{title}</h3></div>{children}</section>; }
function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="grid gap-2 text-sm font-medium">{label}{children}</label>; }
function InlineError({ message }: { message?: string }) { return message ? <span role="alert" className="text-xs font-normal leading-5 text-red-700">{message}</span> : null; }
function PreviewButton({ active, label, onClick, children }: { active: boolean; label: string; onClick: () => void; children: React.ReactNode }) { return <button type="button" title={label} aria-label={label} onClick={onClick} className={`grid size-8 place-items-center rounded-md transition ${active ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-400"}`}>{children}</button>; }
