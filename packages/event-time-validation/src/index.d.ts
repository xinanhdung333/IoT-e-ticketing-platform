export const MAX_EVENT_DURATION_DAYS: number;
export type EventTimeInput = {
  startAt: string; endAt: string;
  saleStartAt?: string | null; saleEndAt?: string | null;
  promoStartAt?: string | null; promoEndAt?: string | null;
  ticketModel?: "show" | "promotion" | "free"; hasOriginalPrice?: boolean; legacyPromotion?: boolean;
};
export type EventTimeError = { field: string; code: string; message: string };
export type EventTimeWarning = { field: string; code: string; message: string };
export function validateEventTimes(input: EventTimeInput, now?: Date): { errors: EventTimeError[]; warnings: EventTimeWarning[]; valid: boolean };
export type EffectivePriceTier = { price: number; originalPrice?: number | null; ticketModel?: "show" | "promotion" | "free"; promoStartAt?: string | Date | null; promoEndAt?: string | Date | null };
export function getEffectivePrice(tier: EffectivePriceTier, now?: Date | number): number;
/** @deprecated Use only to preserve pricing for existing promotion shows. */
export function isLegacyPromotion(landingContent?: { ticketModel?: string } | null, promoStartAt?: string | Date | null, promoEndAt?: string | Date | null): boolean;
/** @deprecated Use only when isLegacyPromotion() is true. */
export function getLegacyPromotionPrice(tier: EffectivePriceTier, promoStartAt?: string | Date | null, promoEndAt?: string | Date | null, now?: Date | number): number;
export function getShowTicketPrice(tier: EffectivePriceTier, landingContent?: { ticketModel?: string } | null, promoStartAt?: string | Date | null, promoEndAt?: string | Date | null, now?: Date | number): number;
export function validateStandardShowHasPaidTier(ticketModel: "show" | "promotion" | "free" | undefined, tiers: Array<{ price?: unknown }> | undefined): { valid: boolean; errors: EventTimeError[] };
export type VoucherDiscount = { discount: number; gift: string | null; eligible: boolean; reason: string | null };
export function computeDiscount(campaign: { discountType: "PERCENT" | "AMOUNT" | "GIFT" | "FIXED_PRICE"; discountValue?: number | null; maxDiscount?: number | null; minimumOrder?: number | null; giftDescription?: string | null }, orderTotal: number): VoucherDiscount;
export function normalizeVoucherEmail(value: string): string;
export function normalizeVoucherPhone(value: string): string;
export function validateVoucherCampaign(input: Record<string, any>): { valid: boolean; errors: Record<string, string> };
