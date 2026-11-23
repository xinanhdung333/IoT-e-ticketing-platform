import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { validateEventTimes, getEffectivePrice, getShowTicketPrice, validateStandardShowHasPaidTier } = require("../../../packages/event-time-validation/src/index.js");
const now = new Date("2030-01-01T00:00:00.000Z");
const start = "2030-01-02T00:00:00.000Z";
const end = "2030-01-03T00:00:00.000Z";
const good = overrides => validateEventTimes({ startAt: start, endAt: end, ...overrides }, now);
const codes = result => result.errors.map(error => error.code);

test("T1-T3 validate start, strict event end, and configurable 30-day maximum", () => {
  assert.equal(good({}).valid, true);
  assert.ok(codes(good({ startAt: now.toISOString() })).includes("T1"));
  assert.ok(codes(good({ endAt: start })).includes("T2"));
  assert.equal(good({ endAt: "2030-02-01T00:00:00.000Z" }).valid, true);
  assert.ok(codes(good({ endAt: "2030-02-01T00:00:00.001Z" })).includes("T3"));
});

test("T4-T6 validate sale windows, allow saleEndAt == endAt, and reject saleStartAt == endAt", () => {
  assert.equal(good({ saleStartAt: start, saleEndAt: end }).valid, true);
  assert.ok(codes(good({ saleStartAt: start, saleEndAt: start })).includes("T4"));
  assert.ok(codes(good({ saleEndAt: "2030-01-03T00:00:00.001Z" })).includes("T5"));
  assert.ok(codes(good({ saleStartAt: end })).includes("T6"));
  assert.equal(good({}).valid, true);
});

test("Optional promotion windows and exact sale-window boundaries validate correctly", () => {
  assert.equal(good({ ticketModel: "promotion", promoStartAt: start, promoEndAt: end, saleEndAt: end }).valid, true);
  assert.equal(good({ ticketModel: "promotion" }).valid, true, "promotion schedule is optional");
  assert.ok(codes(good({ promoStartAt: start, promoEndAt: start })).includes("T8"));
  assert.ok(codes(good({ promoStartAt: start, promoEndAt: "2030-01-03T00:00:00.001Z", saleEndAt: end })).includes("T9"));
  assert.ok(codes(good({ saleStartAt: "2030-01-02T12:00:00.000Z", promoStartAt: start, promoEndAt: end })).includes("T10"));
  assert.equal(good({ ticketModel: "promotion", saleStartAt: start, saleEndAt: end, promoStartAt: start, promoEndAt: end }).valid, true);
});

test("T11 rejects promo dates after switching model; new show original prices do not need a schedule warning", () => {
  assert.equal(good({ ticketModel: "show" }).valid, true);
  assert.ok(codes(good({ ticketModel: "show", promoStartAt: start, promoEndAt: end })).includes("T11"));
  assert.ok(codes(good({ promoStartAt: start, promoEndAt: end })).includes("T11"));
  assert.equal(good({ ticketModel: "promotion", saleEndAt: end, promoStartAt: start, promoEndAt: end }).valid, true);
  const warning = good({ ticketModel: "show", hasOriginalPrice: true });
  assert.equal(warning.valid, true);
  assert.equal(warning.warnings.length, 0);
  const legacyWarning = good({ ticketModel: "promotion", legacyPromotion: true, hasOriginalPrice: true });
  assert.equal(legacyWarning.warnings[0]?.code, "T12");
  assert.equal(good({ hasOriginalPrice: true, promoStartAt: start, promoEndAt: end }).warnings.length, 0);
});

test("blank optional fields and ISO offsets are handled explicitly", () => {
  assert.equal(good({ saleStartAt: null, saleEndAt: null, promoStartAt: null, promoEndAt: null }).valid, true);
  assert.equal(good({ startAt: "2030-01-02T07:00:00+07:00", endAt: "2030-01-03T07:00:00+07:00" }).valid, true);
  assert.ok(codes(good({ saleStartAt: "2030-01-02T07:00" })).includes("invalid_datetime"));
});

test("standard ticket model requires one paid tier while explicit free model is allowed", () => {
  const message = "Show cần ít nhất một hạng vé có giá. Nếu tất cả vé miễn phí, hãy chọn mô hình Vé miễn phí.";
  assert.equal(validateStandardShowHasPaidTier("show", [{ price: 0 }, { price: 0 }]).errors[0].message, message);
  assert.equal(validateStandardShowHasPaidTier("show", [{ price: 1 }]).valid, true);
  assert.equal(validateStandardShowHasPaidTier("promotion", [{ price: 0 }]).valid, true);
  assert.equal(validateStandardShowHasPaidTier("free", [{ price: 0 }]).valid, true);
});

test("effective promotion price changes exactly at configured window boundaries", () => {
  const tier = { price: 700, originalPrice: 1000, ticketModel: "promotion", promoStartAt: "2030-01-02T00:00:00.000Z", promoEndAt: "2030-01-03T00:00:00.000Z" };
  assert.equal(getEffectivePrice(tier, new Date("2030-01-01T23:59:59.999Z")), 1000);
  assert.equal(getEffectivePrice(tier, new Date(tier.promoStartAt)), 700);
  assert.equal(getEffectivePrice(tier, new Date("2030-01-02T12:00:00.000Z")), 700);
  assert.equal(getEffectivePrice(tier, new Date(tier.promoEndAt)), 1000);
});

test("new show original price is presentation-only while legacy promotion prices keep their time window", () => {
  const tier = { id: "general", price: 700, originalPrice: 1000 };
  const nowBefore = new Date("2030-01-01T23:59:59.999Z");
  const nowDuring = new Date("2030-01-02T12:00:00.000Z");
  const nowAfter = new Date("2030-01-03T00:00:00.000Z");
  const startAt = "2030-01-02T00:00:00.000Z";
  const endAt = "2030-01-03T00:00:00.000Z";

  for (const now of [nowBefore, nowDuring, nowAfter]) {
    assert.equal(getShowTicketPrice(tier, { ticketModel: "show" }, null, null, now), 700);
  }
  assert.equal(getShowTicketPrice(tier, { ticketModel: "show" }, startAt, endAt, nowBefore), 1000);
  assert.equal(getShowTicketPrice(tier, { ticketModel: "promotion" }, startAt, endAt, nowAfter), 1000);
});
