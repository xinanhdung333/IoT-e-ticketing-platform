import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { test } from "node:test";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const port = Number(process.env.TEST_EVENT_SALES_API_PORT || 4518);
const baseUrl = `http://127.0.0.1:${port}`;
const secret = "event-sales-test-secret";
if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required");
const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

async function waitForServer(child, logs) {
  const started = Date.now();
  while (Date.now() - started < 20_000) {
    if (child.exitCode !== null) throw new Error(`API exited ${child.exitCode}\n${logs.join("")}`);
    try { if ((await fetch(`${baseUrl}/api/v1/status`)).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`API did not start\n${logs.join("")}`);
}

async function getCsrf() {
  const csrfResponse = await fetch(`${baseUrl}/api/csrf-token`);
  const csrf = await csrfResponse.json();
  const cookie = csrfResponse.headers.get("set-cookie")?.split(";")[0] ?? "";
  return { csrf, cookie };
}

async function buy(slug, overrides = {}, csrfContext) {
  const { csrf, cookie } = csrfContext ?? await getCsrf();
  const response = await fetch(`${baseUrl}/e/${slug}/buy`, {
    method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie, "X-CSRF-Token": csrf.token },
    body: JSON.stringify({ buyer_name: "Window Test", buyer_email: "window@test.local", buyer_phone: "0900000000", quantity: 1, payment_method: "payos_demo", ...overrides })
  });
  const text = await response.text();
  return { response, data: text ? JSON.parse(text) : null };
}

async function createShow(payload, token) {
  const { csrf, cookie } = await getCsrf();
  const response = await fetch(`${baseUrl}/shows`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, Cookie: cookie, "X-CSRF-Token": csrf.token }, body: JSON.stringify(payload) });
  return { response, data: await response.json() };
}

async function registerShowOwner(email) {
  const { csrf, cookie } = await getCsrf();
  const response = await fetch(`${baseUrl}/auth/register`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie, "X-CSRF-Token": csrf.token }, body: JSON.stringify({ email, password: "valid-test-password" }) });
  return { response, data: await response.json() };
}

async function payCallback(orderId) {
  const expires = Math.floor(Date.now() / 1000) + 300;
  const signature = crypto.createHmac("sha256", secret).update(`${orderId}.ticket.initial.${expires}`).digest("hex");
  const response = await fetch(`${baseUrl}/webhooks/payos-demo`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Payment-Expires": String(expires), "X-Payment-Signature": signature },
    body: JSON.stringify({ order_id: orderId, kind: "ticket" })
  });
  return { response, data: await response.json() };
}

test("buy API enforces sale windows and honors a valid reservation after sales close", async t => {
  await prisma.$connect();
  const owner = await prisma.user.create({ data: { email: `sales-window-${Date.now()}@test.local`, passwordHash: "test", role: "CUSTOMER" } });
  const base = Date.now();
  const makeShow = (slug, saleStartAt, saleEndAt) => prisma.show.create({ data: {
    ownerId: owner.id, slug, name: "Sales window test", description: "Integration test event", bannerUrl: "", themeColor: "#18181b", location: "Test",
    startAt: new Date(base + 3_600_000), endAt: new Date(base + 7_200_000), saleStartAt, saleEndAt,
    ticketPrice: 100000, totalTickets: 3, payoutAccount: {}, status: "ACTIVE", landingContent: { ticketModel: "show", ticketTiers: [{ id: "general", name: "General", price: 100000, benefits: [] }] }
  } });
  const earlyShow = await makeShow(`sales-early-${base}`, new Date(base + 60_000), new Date(base + 30 * 60_000));
  const closedShow = await makeShow(`sales-closed-${base}`, new Date(base - 60_000), new Date(base - 1));
  const openShow = await makeShow(`sales-open-${base}`, new Date(base - 60_000), new Date(base + 30 * 60_000));
  const childLogs = [];
  const child = spawn(process.execPath, ["dist/main.js"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl, REDIS_URL: "", PORT: String(port), NODE_ENV: "test", PAYMENT_DEMO_MODE: "true", PAYMENT_LINK_SECRET: secret, API_JOBS_DISABLED: "true", PUBLIC_TICKET_RATE_LIMIT: "100", JWT_SECRET: "sales-window-test-jwt-secret" }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", chunk => childLogs.push(String(chunk)));
  child.stderr.on("data", chunk => childLogs.push(String(chunk)));
  t.after(async () => { if (child.exitCode === null) child.kill(); await Promise.race([once(child, "exit"), new Promise(resolve => setTimeout(resolve, 1000))]); await prisma.$disconnect(); });
  await waitForServer(child, childLogs);

  const registeredOwner = await registerShowOwner(`invalid-standard-${base}@test.local`);
  assert.equal(registeredOwner.response.status, 201, JSON.stringify(registeredOwner.data));
  const showToken = registeredOwner.data.access_token;
  const invalidStandard = await createShow({
    name: "Free standard model", description: "Integration test description", theme_color: "#18181b", location: "Test",
    start_at: new Date(Date.now() + 86_400_000).toISOString(), end_at: new Date(Date.now() + 90_000_000).toISOString(),
    ticket_price: 0, total_tickets: 10, landing_content: { ticketModel: "show", ticketTiers: [{ id: "general", name: "General", price: 0, benefits: [] }] }
  }, showToken);
  assert.equal(invalidStandard.response.status, 400);
  assert.deepEqual(invalidStandard.data.errors, [{ field: "ticketTiers", code: "paid_tier_required", message: "Show cần ít nhất một hạng vé có giá. Nếu tất cả vé miễn phí, hãy chọn mô hình Vé miễn phí." }]);

  const rejectedPromotion = await createShow({
    name: "Old promotion model", description: "This model has moved to vouchers", theme_color: "#18181b", location: "Test",
    start_at: new Date(Date.now() + 86_400_000).toISOString(), end_at: new Date(Date.now() + 90_000_000).toISOString(),
    ticket_price: 0, total_tickets: 10,
    landing_content: { ticketModel: "promotion", promotionDescription: "Old promotion description", ticketTiers: [{ id: "offer", name: "Offer", price: 0, benefits: [] }] }
  }, showToken);
  assert.equal(rejectedPromotion.response.status, 400);
  assert.equal(rejectedPromotion.data.message, "Vé khuyến mãi đã chuyển sang mục Chiến dịch voucher.");

  const admin = await prisma.user.create({ data: { email: `offline-key-admin-${base}@test.local`, passwordHash: await bcrypt.hash("valid-test-password", 4), role: "ADMIN" } });
  const adminCsrf = await getCsrf();
  const adminLoginResponse = await fetch(`${baseUrl}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: adminCsrf.cookie, "X-CSRF-Token": adminCsrf.csrf.token }, body: JSON.stringify({ email: admin.email, password: "valid-test-password" }) });
  const adminLogin = await adminLoginResponse.json();
  assert.equal(adminLoginResponse.status, 201, JSON.stringify(adminLogin));
  const offlineFailedShow = await prisma.show.create({ data: {
    ownerId: owner.id, slug: `offline-key-failed-${base}`, name: "Offline key failed", description: "Integration test event", bannerUrl: "", themeColor: "#18181b", location: "Test",
    startAt: new Date(base + 86_400_000), endAt: new Date(base + 90_000_000), ticketPrice: 100000, totalTickets: 10, payoutAccount: {}, offlineKeyStatus: "FAILED"
  } });
  const approveFailedKey = await fetch(`${baseUrl}/admin/shows/${offlineFailedShow.id}/status`, { method: "PATCH", headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminLogin.access_token}`, Cookie: adminCsrf.cookie, "X-CSRF-Token": adminCsrf.csrf.token }, body: JSON.stringify({ status: "ACTIVE" }) });
  const approvalError = await approveFailedKey.json();
  assert.equal(approveFailedKey.status, 409, JSON.stringify(approvalError));
  assert.equal(approvalError.error, "offline_keys_not_ready");
  const retryOfflineKey = await fetch(`${baseUrl}/admin/shows/${offlineFailedShow.id}/offline-key/retry`, { method: "POST", headers: { Authorization: `Bearer ${adminLogin.access_token}`, Cookie: adminCsrf.cookie, "X-CSRF-Token": adminCsrf.csrf.token } });
  assert.equal(retryOfflineKey.status, 201, await retryOfflineKey.text());
  assert.equal((await prisma.show.findUniqueOrThrow({ where: { id: offlineFailedShow.id } })).offlineKeyStatus, "READY");

  const testCsrf = await getCsrf();
  const early = await buy(earlyShow.slug, {}, testCsrf);
  assert.equal(early.response.status, 403, JSON.stringify(early.data));
  assert.equal(early.data.error, "ticket_sales_not_open");
  const closed = await buy(closedShow.slug, {}, testCsrf);
  assert.equal(closed.response.status, 403);
  assert.equal(closed.data.error, "ticket_sales_closed");

  const reserved = await buy(openShow.slug, {}, testCsrf);
  assert.equal(reserved.response.status, 201, JSON.stringify(reserved.data));
  const orderId = reserved.data.order_id;
  await prisma.show.update({ where: { id: openShow.id }, data: { saleEndAt: new Date(Date.now() - 1) } });
  const paidAfterClose = await payCallback(orderId);
  assert.equal(paidAfterClose.response.status, 201, JSON.stringify(paidAfterClose.data));
  assert.equal((await prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId } })).status, "PAID");

  const expiredShow = await makeShow(`sales-expired-${base}`, new Date(base - 60_000), new Date(base + 30 * 60_000));
  const expiredReservation = await buy(expiredShow.slug, {}, testCsrf);
  assert.equal(expiredReservation.response.status, 201, JSON.stringify(expiredReservation.data));
  await prisma.ticketOrder.update({ where: { id: expiredReservation.data.order_id }, data: { reservationExpiresAt: new Date(Date.now() - 1) } });
  const expiredPayment = await payCallback(expiredReservation.data.order_id);
  assert.equal(expiredPayment.response.status, 201, JSON.stringify(expiredPayment.data));
  assert.equal((await prisma.ticketOrder.findUniqueOrThrow({ where: { id: expiredReservation.data.order_id } })).status, "EXPIRED");
  assert.equal((await prisma.show.findUniqueOrThrow({ where: { id: expiredShow.id } })).reservedTickets, 0);

  const freeShow = await prisma.show.create({ data: {
    ownerId: owner.id, slug: `free-concurrent-${base}`, name: "Free concurrency", description: "Integration test event", bannerUrl: "", themeColor: "#18181b", location: "Test",
    startAt: new Date(base + 3_600_000), endAt: new Date(base + 7_200_000), saleStartAt: new Date(base - 60_000), saleEndAt: new Date(base + 30 * 60_000),
    ticketPrice: 0, totalTickets: 20, payoutAccount: {}, status: "ACTIVE", landingContent: { ticketModel: "free", ticketTiers: [{ id: "free", name: "Free", price: 0, benefits: [] }] }
  } });
  const freeCsrf = testCsrf;
  const freeAttempts = await Promise.all(Array.from({ length: 10 }, (_, index) => buy(freeShow.slug, {
    buyer_email: index % 2 ? "u.s.e.r+second@gmail.com" : "user@gmail.com",
    buyer_phone: index % 2 ? "+84 90-000-0000" : "0900000000",
    ticket_tier: "free"
  }, freeCsrf)));
  assert.equal(freeAttempts.filter(result => result.response.status === 201).length, 4);
  assert.equal(freeAttempts.filter(result => result.response.status === 400 && result.data.error === "free_ticket_contact_limit").length, 6, JSON.stringify(freeAttempts.map(result => ({ status: result.response.status, data: result.data }))));
  assert.equal(await prisma.ticket.count({ where: { showId: freeShow.id } }), 4);
  const freeOrder = await prisma.ticketOrder.findFirstOrThrow({ where: { showId: freeShow.id, status: "PAID" }, include: { tickets: true } });
  const freeLink = new URL(freeAttempts.find(result => result.response.status === 201).data.payment_url);
  const freeTicketUrl = `${baseUrl}/e/orders/${freeOrder.id}/free-ticket?expires=${freeLink.searchParams.get("expires")}&signature=${freeLink.searchParams.get("signature")}`;
  const freeTicketsBeforeRevoke = await fetch(freeTicketUrl);
  assert.equal(freeTicketsBeforeRevoke.status, 200);
  assert.equal((await freeTicketsBeforeRevoke.json()).tickets.length, freeOrder.tickets.length);
  const ticketToRevoke = freeOrder.tickets[0];
  const revokeResponse = await fetch(`${baseUrl}/admin/shows/${freeShow.id}/tickets/${ticketToRevoke.id}/revoke`, { method: "POST", headers: { Authorization: `Bearer ${adminLogin.access_token}`, Cookie: adminCsrf.cookie, "X-CSRF-Token": adminCsrf.csrf.token } });
  assert.equal(revokeResponse.status, 201, await revokeResponse.text());
  const freeTicketsAfterRevoke = await fetch(freeTicketUrl);
  assert.equal((await freeTicketsAfterRevoke.json()).tickets.length, freeOrder.tickets.length - 1);
  await prisma.show.update({ where: { id: freeShow.id }, data: { status: "ENDED" } });
  const freeTicketsAfterShowEnded = await fetch(freeTicketUrl);
  assert.equal(freeTicketsAfterShowEnded.status, 403);

  const inventoryShow = await makeShow(`inventory-concurrent-${base}`, new Date(base - 60_000), new Date(base + 30 * 60_000));
  const inventoryAttempts = await Promise.all(Array.from({ length: 10 }, () => buy(inventoryShow.slug, {}, testCsrf)));
  assert.equal(inventoryAttempts.filter(result => result.response.status === 201).length, 3);
  const inventoryAfter = await prisma.show.findUniqueOrThrow({ where: { id: inventoryShow.id } });
  assert.equal(inventoryAfter.reservedTickets, 3);

  const promoShow = await prisma.show.create({ data: {
    ownerId: owner.id, slug: `promo-snapshot-${base}`, name: "Promo snapshot", description: "Integration test event", bannerUrl: "", themeColor: "#18181b", location: "Test",
    startAt: new Date(base + 3_600_000), endAt: new Date(base + 7_200_000), saleStartAt: new Date(base - 60_000), saleEndAt: new Date(base + 30 * 60_000), promoStartAt: new Date(base - 60_000), promoEndAt: new Date(base + 30 * 60_000),
    ticketPrice: 70000, totalTickets: 3, payoutAccount: {}, status: "ACTIVE", landingContent: { ticketModel: "promotion", ticketTiers: [{ id: "general", name: "General", price: 70000, originalPrice: 100000, benefits: [] }] }
  } });
  const promoReservation = await buy(promoShow.slug, {}, testCsrf);
  assert.equal(promoReservation.response.status, 201);
  const promoOrderBefore = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: promoReservation.data.order_id } });
  assert.equal(promoOrderBefore.totalAmount, 70000);
  await prisma.show.update({ where: { id: promoShow.id }, data: { promoEndAt: new Date(Date.now() - 1) } });
  await payCallback(promoOrderBefore.id);
  const promoOrderAfter = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: promoReservation.data.order_id } });
  assert.equal(promoOrderAfter.totalAmount, 70000);
});
