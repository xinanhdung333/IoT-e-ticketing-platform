export type VoucherDiscount = { discount: number; gift: string | null; eligible: boolean; reason: string | null };
export function computeDiscount(campaign: { discountType: "PERCENT" | "AMOUNT" | "GIFT" | "FIXED_PRICE"; discountValue?: number | null; maxDiscount?: number | null; minimumOrder?: number | null; giftDescription?: string | null }, orderTotal: number): VoucherDiscount;
export function normalizeVoucherEmail(value: string): string;
export function normalizeVoucherPhone(value: string): string;
export function validateVoucherCampaign(input: Record<string, any>): { valid: boolean; errors: Record<string, string> };
