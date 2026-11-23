const { z } = require("zod");
const { isLegacyPromotion, getLegacyPromotionPrice, getShowTicketPrice } = require("./legacy-promotion.js");
const { computeDiscount, normalizeVoucherEmail, normalizeVoucherPhone, validateVoucherCampaign } = require("./voucher.js");

const MAX_EVENT_DURATION_DAYS = 30;
const datetime = z.string().datetime({ offset: true });
const schema = z.object({
  startAt: datetime,
  endAt: datetime,
  saleStartAt: datetime.nullable().optional(),
  saleEndAt: datetime.nullable().optional(),
  promoStartAt: datetime.nullable().optional(),
  promoEndAt: datetime.nullable().optional()
});

function validateEventTimes(input, now = new Date()) {
  const parsed = schema.safeParse(input);
  const errors = [];
  const warnings = [];
  if (!parsed.success) {
    for (const issue of parsed.error.issues) errors.push({ field: String(issue.path[0] ?? "startAt"), code: "invalid_datetime", message: "Thời gian phải là ISO 8601 có múi giờ." });
  }
  const asTime = field => typeof input[field] === "string" && Number.isFinite(Date.parse(input[field])) ? Date.parse(input[field]) : null;
  const start = asTime("startAt"), end = asTime("endAt");
  const saleStart = asTime("saleStartAt"), saleEnd = asTime("saleEndAt");
  const promoStart = asTime("promoStartAt"), promoEnd = asTime("promoEndAt");
  const valid = field => !errors.some(error => error.field === field);

  if (start !== null && start <= now.getTime()) errors.push({ field: "startAt", code: "T1", message: "Giờ bắt đầu phải ở tương lai." });
  if (start !== null && end !== null && valid("startAt") && valid("endAt")) {
    if (end <= start) errors.push({ field: "endAt", code: "T2", message: "Giờ kết thúc phải sau giờ bắt đầu." });
    if (end - start > MAX_EVENT_DURATION_DAYS * 86400000) errors.push({ field: "endAt", code: "T3", message: "Sự kiện không được kéo dài quá 30 ngày." });
  }
  if (saleStart !== null && saleEnd !== null && saleEnd <= saleStart) errors.push({ field: "saleEndAt", code: "T4", message: "Giờ đóng bán phải sau giờ mở bán." });
  if (saleEnd !== null && end !== null && saleEnd > end) errors.push({ field: "saleEndAt", code: "T5", message: "Giờ đóng bán không được sau giờ kết thúc sự kiện." });
  if (saleStart !== null && end !== null && saleStart >= end) errors.push({ field: "saleStartAt", code: "T6", message: "Giờ mở bán phải trước giờ kết thúc sự kiện." });
  const hasPromoStart = input.promoStartAt != null && input.promoStartAt !== "";
  const hasPromoEnd = input.promoEndAt != null && input.promoEndAt !== "";
  const model = input.ticketModel ?? "show";
  if (promoStart !== null && promoEnd !== null && promoEnd <= promoStart) errors.push({ field: "promoEndAt", code: "T8", message: "Khuyến mãi phải kết thúc sau khi bắt đầu." });
  const effectiveSaleEnd = saleEnd ?? start;
  if (promoEnd !== null && effectiveSaleEnd !== null && promoEnd > effectiveSaleEnd) errors.push({ field: "promoEndAt", code: "T9", message: "Khuyến mãi không được kéo dài quá giờ đóng bán." });
  if (promoStart !== null && saleStart !== null && promoStart < saleStart) errors.push({ field: "promoStartAt", code: "T10", message: "Khuyến mãi không được bắt đầu trước giờ mở bán." });
  if (model !== "promotion" && (hasPromoStart || hasPromoEnd)) errors.push({ field: hasPromoStart ? "promoStartAt" : "promoEndAt", code: "T11", message: "Chỉ mô hình vé khuyến mãi được đặt thời gian khuyến mãi." });
  // New show forms do not use legacy promotion windows. Preserve the warning
  // only for callers explicitly validating an old promotion record.
  if (input.legacyPromotion === true && input.hasOriginalPrice && !hasPromoStart && !hasPromoEnd) warnings.push({ field: "promoStartAt", code: "T12", message: "Hạng vé có giá gốc nhưng chưa đặt thời gian khuyến mãi; mức giảm sẽ hiển thị không giới hạn thời gian." });
  return { errors, warnings, valid: errors.length === 0 };
}

/** @deprecated Historical promotion-only calculation; new show prices are fixed tier prices. */
function getEffectivePrice(tier, now = new Date()) {
  const price = Number(tier?.price);
  if (!Number.isSafeInteger(price) || price < 0) throw new TypeError("Ticket tier price must be a non-negative safe integer");
  const originalPrice = Number(tier?.originalPrice);
  if (tier?.ticketModel !== "promotion" || !Number.isSafeInteger(originalPrice) || originalPrice <= price) return price;
  const start = Date.parse(tier?.promoStartAt ?? "");
  const end = Date.parse(tier?.promoEndAt ?? "");
  const timestamp = now instanceof Date ? now.getTime() : Number(now);
  if (Number.isFinite(start) && Number.isFinite(end) && start <= timestamp && timestamp < end) return price;
  return originalPrice;
}

function validateStandardShowHasPaidTier(ticketModel, tiers) {
  if (ticketModel !== "show" || (Array.isArray(tiers) && tiers.some(tier => Number(tier?.price) > 0))) return { valid: true, errors: [] };
  return { valid: false, errors: [{ field: "ticketTiers", code: "paid_tier_required", message: "Show cần ít nhất một hạng vé có giá. Nếu tất cả vé miễn phí, hãy chọn mô hình Vé miễn phí." }] };
}

function validateShowTicketModel(ticketModel, tiers) {
  return validateStandardShowHasPaidTier(ticketModel, tiers);
}

module.exports = { MAX_EVENT_DURATION_DAYS, validateEventTimes, getEffectivePrice, isLegacyPromotion, getLegacyPromotionPrice, getShowTicketPrice, validateStandardShowHasPaidTier, validateShowTicketModel, computeDiscount, normalizeVoucherEmail, normalizeVoucherPhone, validateVoucherCampaign };
