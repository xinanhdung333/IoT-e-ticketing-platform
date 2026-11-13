// Shared by the pricing page and the purchase wizard. Prices and quotas must match rental-service.
export const plans = {
  starter: {
    label: "Starter", price: 199000, quota: 5000, rate: "60 req/phút",
    tagline: "Cho website nhỏ, sự kiện, quán, phòng tập mới bắt đầu",
    features: ["5.000 mã QR mỗi tháng", "Chữ ký Ed25519 riêng cho gói", "Smart Pass, khu vực, chống gian lận", "Trang vận hành trực tiếp + widget"]
  },
  business: {
    label: "Business", price: 499000, quota: 30000, rate: "600 req/phút",
    tagline: "Cho hệ thống chạy thật, nhiều cổng, cần tích hợp sâu",
    features: ["30.000 mã QR mỗi tháng", "Webhook mỗi lượt tạo / quét / cảnh báo", "Ký HMAC từng request, giới hạn IP", "Tốc độ 600 request/phút"]
  }
} as const;

export type PlanKey = keyof typeof plans;
export const isPlan = (value: string | null): value is PlanKey => value === "starter" || value === "business";

export const durations = [
  { months: 1, label: "1 tháng" },
  { months: 3, label: "3 tháng" },
  { months: 12, label: "12 tháng" }
] as const;

export const scopeOptions = [
  { value: "qr:create", label: "Tạo QR", hint: "Tạo, thu hồi, gia hạn mã; sửa khu vực/cổng" },
  { value: "qr:read", label: "Đọc QR", hint: "Xem mã, ảnh SVG, số liệu vận hành" },
  { value: "ticket:verify", label: "Xác minh cổng", hint: "Gọi verify tại cổng quét" }
] as const;

/** Rows of the comparison table: [label, starter, business]. true/false render as a tick/dash. */
export const compareRows: Array<[string, string | boolean, string | boolean]> = [
  ["Mã QR mỗi tháng", "5.000", "30.000"],
  ["Tốc độ gọi API", "60 req/phút", "600 req/phút"],
  ["Chữ ký Ed25519 riêng của gói", true, true],
  ["Smart Pass (QR đổi 30s, ảnh chủ thẻ, trang thẻ)", true, true],
  ["Khu vực, giờ mở cửa, chống quay vòng, sức chứa", true, true],
  ["Vé theo giờ, gia hạn vé tháng", true, true],
  ["Chống gian lận (điểm rủi ro)", true, true],
  ["Trang vận hành trực tiếp + widget nhúng", true, true],
  ["Webhook (lượt quét, cảnh báo, gia hạn…)", false, true],
  ["Ký HMAC request + giới hạn IP", false, true]
];

/** API + hardware bundle (LAN gate kit): Business plan + N gates shipped. Prices must match rental-service. */
export const hardwarePlan = {
  label: "Gate Kit",
  unitPrice: 1490000,
  maxGates: 20,
  priceNote: "/cổng · trả 1 lần, kèm gói Business",
  tagline: "API + bộ cổng quét chạy mạng LAN, vẫn hoạt động khi mất Internet",
  features: [
    "Mọi tính năng gói Business",
    "Bộ cổng ESP32: đầu đọc QR, màn OLED, relay mở barrier",
    "Laptop Gateway: kiểm vé qua mạng LAN, tự đồng bộ lên server",
    "Firmware nạp sẵn + hướng dẫn lắp đặt"
  ]
} as const;
