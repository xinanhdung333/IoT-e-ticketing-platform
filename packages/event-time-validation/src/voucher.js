function computeDiscount(campaign, orderTotal) {
  if (!Number.isSafeInteger(orderTotal) || orderTotal < 0) throw new TypeError("Order total must be a non-negative whole number of đồng");
  const minimumOrder = Number(campaign.minimumOrder ?? 0);
  if (minimumOrder > 0 && orderTotal < minimumOrder) return { discount: 0, gift: null, eligible: false, reason: `Đơn hàng chưa đạt mức tối thiểu ${minimumOrder.toLocaleString("vi-VN")}đ.` };
  const value = Number(campaign.discountValue ?? 0);
  if (campaign.discountType === "PERCENT") {
    const raw = Math.floor(orderTotal * value / 100);
    const capped = campaign.maxDiscount == null ? raw : Math.min(raw, Number(campaign.maxDiscount));
    return { discount: Math.max(0, Math.min(orderTotal, capped)), gift: null, eligible: true, reason: null };
  }
  if (campaign.discountType === "AMOUNT") return { discount: Math.min(orderTotal, Math.max(0, value)), gift: null, eligible: true, reason: null };
  if (campaign.discountType === "FIXED_PRICE") return { discount: Math.min(orderTotal, Math.max(0, orderTotal - value)), gift: null, eligible: true, reason: null };
  if (campaign.discountType === "GIFT") return { discount: 0, gift: campaign.giftDescription ?? "", eligible: true, reason: null };
  throw new TypeError("Unknown voucher discount type");
}

function normalizeVoucherEmail(value) {
  const email = String(value ?? "").trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at < 1) return email;
  const local = email.slice(0, at).split("+")[0];
  const domain = email.slice(at + 1);
  if (domain === "gmail.com" || domain === "googlemail.com") return `${local.replace(/\./g, "")}@gmail.com`;
  return `${local}@${domain}`;
}

function normalizeVoucherPhone(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.startsWith("00")) return `+${digits.slice(2)}`;
  if (digits.startsWith("84")) return `+${digits}`;
  if (digits.startsWith("0")) return `+84${digits.slice(1)}`;
  return digits ? `+${digits}` : "";
}

function validateVoucherCampaign(input) {
  const errors = {};
  const text = (key, min, max) => {
    const value = typeof input[key] === "string" ? input[key].trim() : "";
    if (value.length < min || value.length > max) errors[key] = `Nhập từ ${min} đến ${max} ký tự.`;
  };
  text("name", 2, 100);
  text("description", 5, 2000);
  const start = Date.parse(input.startsAt ?? "");
  const end = Date.parse(input.endsAt ?? "");
  if (!Number.isFinite(start)) errors.startsAt = "Chọn ngày giờ bắt đầu hợp lệ.";
  if (!Number.isFinite(end) || (Number.isFinite(start) && end <= start)) errors.endsAt = "Ngày giờ kết thúc phải sau ngày giờ bắt đầu.";
  if (!Number.isInteger(input.totalCodes) || input.totalCodes < 1 || input.totalCodes > 1_000_000) errors.totalCodes = "Số lượng mã cần từ 1 đến 1.000.000.";
  if (!Number.isInteger(input.maxPerPerson) || input.maxPerPerson < 1 || input.maxPerPerson > 100) errors.maxPerPerson = "Mỗi người được nhận từ 1 đến 100 mã.";
  if (!Number.isInteger(input.usesPerCode) || input.usesPerCode < 1 || input.usesPerCode > 100) errors.usesPerCode = "Mỗi mã được dùng từ 1 đến 100 lượt.";
  if (!["PERCENT", "AMOUNT", "GIFT", "FIXED_PRICE"].includes(input.discountType)) errors.discountType = "Chọn loại ưu đãi.";
  if (input.discountType === "PERCENT") {
    if (!Number.isInteger(input.discountValue) || input.discountValue < 1 || input.discountValue > 100) errors.discountValue = "Phần trăm giảm cần từ 1 đến 100%.";
    if (!(Number(input.maxDiscount) > 0 || Number(input.minimumOrder) > 0)) errors.maxDiscount = "Hãy đặt mức giảm tối đa hoặc đơn hàng tối thiểu.";
  } else if (["AMOUNT", "FIXED_PRICE"].includes(input.discountType) && (!Number.isSafeInteger(input.discountValue) || input.discountValue < 0)) errors.discountValue = "Nhập số tiền nguyên không âm.";
  if (input.minimumOrder != null && (!Number.isSafeInteger(input.minimumOrder) || input.minimumOrder < 0)) errors.minimumOrder = "Đơn tối thiểu cần là số tiền nguyên không âm.";
  if (input.maxDiscount != null && input.maxDiscount !== "" && (!Number.isSafeInteger(input.maxDiscount) || input.maxDiscount < 1)) errors.maxDiscount = "Mức giảm tối đa cần lớn hơn 0đ.";
  if (input.discountType === "GIFT") text("giftDescription", 2, 1000);
  if (!["FIXED_DATE", "DAYS_AFTER_CLAIM"].includes(input.expiryMode)) errors.expiryMode = "Chọn cách tính hạn dùng.";
  if (input.expiryMode === "FIXED_DATE" && (!Number.isFinite(Date.parse(input.validUntil ?? "")))) errors.validUntil = "Chọn ngày hết hạn hợp lệ.";
  if (input.expiryMode === "FIXED_DATE" && Number.isFinite(Date.parse(input.validUntil ?? "")) && Number.isFinite(end) && Date.parse(input.validUntil) > end) errors.validUntil = "Hạn dùng không được sau ngày kết thúc chiến dịch.";
  if (input.expiryMode === "DAYS_AFTER_CLAIM" && (!Number.isInteger(input.validDays) || input.validDays < 1 || input.validDays > 3650)) errors.validDays = "Thời hạn cần từ 1 đến 3650 ngày.";
  const hasDailyStart = input.dailyStartMinute !== null && input.dailyStartMinute !== undefined && input.dailyStartMinute !== "";
  const hasDailyEnd = input.dailyEndMinute !== null && input.dailyEndMinute !== undefined && input.dailyEndMinute !== "";
  if (hasDailyStart !== hasDailyEnd) errors.dailyEndMinute = "Hãy nhập cả giờ bắt đầu và giờ kết thúc áp dụng.";
  if (hasDailyStart && hasDailyEnd && (!Number.isInteger(input.dailyStartMinute) || input.dailyStartMinute < 0 || input.dailyStartMinute > 1439 || !Number.isInteger(input.dailyEndMinute) || input.dailyEndMinute < 1 || input.dailyEndMinute > 1440 || input.dailyEndMinute <= input.dailyStartMinute)) errors.dailyEndMinute = "Khung giờ cần hợp lệ và giờ kết thúc phải sau giờ bắt đầu.";
  if (!["PUBLIC_LINK", "BULK_SEND", "PRE_GENERATED"].includes(input.issueMode)) errors.issueMode = "Chọn cách phát mã.";
  return { valid: Object.keys(errors).length === 0, errors };
}

module.exports = { computeDiscount, normalizeVoucherEmail, normalizeVoucherPhone, validateVoucherCampaign };
