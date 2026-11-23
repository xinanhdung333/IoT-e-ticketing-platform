/**
 * @deprecated Compatibility pricing for shows created before voucher campaigns
 * replaced the promotion ticket model. New shows must use the ticket tier price.
 */
function isLegacyPromotion(landingContent, promoStartAt, promoEndAt) {
  return landingContent?.ticketModel === "promotion" || promoStartAt != null || promoEndAt != null;
}

/**
 * @deprecated Use only when isLegacyPromotion() is true. New show prices are
 * fixed at tier.price; originalPrice is presentation-only for new shows.
 */
function getLegacyPromotionPrice(tier, promoStartAt, promoEndAt, now = new Date()) {
  const price = Number(tier?.price);
  if (!Number.isSafeInteger(price) || price < 0) throw new TypeError("Ticket tier price must be a non-negative safe integer");
  const originalPrice = Number(tier?.originalPrice);
  if (!Number.isSafeInteger(originalPrice) || originalPrice <= price) return price;
  const start = Date.parse(promoStartAt ?? "");
  const end = Date.parse(promoEndAt ?? "");
  if (!Number.isFinite(start) || !Number.isFinite(end)) return price;
  const timestamp = now instanceof Date ? now.getTime() : Number(now);
  return start <= timestamp && timestamp < end ? price : originalPrice;
}

/** Price selector shared by show display and order creation. */
function getShowTicketPrice(tier, landingContent, promoStartAt, promoEndAt, now = new Date()) {
  return isLegacyPromotion(landingContent, promoStartAt, promoEndAt)
    ? getLegacyPromotionPrice(tier, promoStartAt, promoEndAt, now)
    : Number(tier?.price);
}

module.exports = { isLegacyPromotion, getLegacyPromotionPrice, getShowTicketPrice };
