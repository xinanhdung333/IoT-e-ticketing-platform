const test = require("node:test");
const assert = require("node:assert/strict");
const { computeDiscount, normalizeVoucherEmail, normalizeVoucherPhone, validateVoucherCampaign } = require("../src/voucher.js");

test("percentage discount floors fractional dong and honors cap", () => {
  assert.equal(computeDiscount({ discountType: "PERCENT", discountValue: 15, maxDiscount: 1000 }, 9999).discount, 1000);
  assert.equal(computeDiscount({ discountType: "PERCENT", discountValue: 15 }, 999).discount, 149);
});
test("fixed amount and fixed price never charge more than order total", () => {
  assert.equal(computeDiscount({ discountType: "AMOUNT", discountValue: 5000 }, 1000).discount, 1000);
  assert.equal(computeDiscount({ discountType: "FIXED_PRICE", discountValue: 9000 }, 3000).discount, 0);
  assert.equal(computeDiscount({ discountType: "FIXED_PRICE", discountValue: 800 }, 3000).discount, 2200);
});
test("minimum order has an inclusive boundary and gift has no cash discount", () => {
  assert.equal(computeDiscount({ discountType: "AMOUNT", discountValue: 100, minimumOrder: 500 }, 499).eligible, false);
  assert.deepEqual(computeDiscount({ discountType: "GIFT", giftDescription: "TÃºi" }, 500), { discount: 0, gift: "TÃºi", eligible: true, reason: null });
});
test("contact normalization canonicalizes Vietnamese phones and Gmail aliases", () => {
  assert.equal(normalizeVoucherPhone("090 123 4567"), "+84901234567");
  assert.equal(normalizeVoucherEmail("A.B+sale@googlemail.com"), "ab@gmail.com");
});
test("campaign validation requires a maximum or minimum for percentage campaigns", () => {
  const base = { name: "MÃ¹a hÃ¨", description: "Æ¯u Ä‘Ã£i dÃ¹ng thá»­", startsAt: "2030-01-01T00:00:00+07:00", endsAt: "2030-02-01T00:00:00+07:00", totalCodes: 100, maxPerPerson: 1, usesPerCode: 1, discountType: "PERCENT", discountValue: 10, expiryMode: "FIXED_DATE", validUntil: "2030-01-30T23:59:00+07:00", issueMode: "PUBLIC_LINK" };
  assert.equal(validateVoucherCampaign(base).valid, false);
  assert.equal(validateVoucherCampaign({ ...base, maxDiscount: 5000 }).valid, true);
  assert.equal(validateVoucherCampaign({ ...base, maxDiscount: 5000, validUntil: "2030-03-01T00:00:00+07:00" }).valid, false);
  assert.equal(validateVoucherCampaign({ ...base, maxDiscount: 5000, dailyStartMinute: 22 * 60 }).valid, false);
});
