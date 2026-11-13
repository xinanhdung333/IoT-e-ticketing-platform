// End-to-end check of: Gate Kit purchase, rental period + renewal (PayOS demo and MoMo), expiry enforcement,
// and the Laptop Gateway accepting API-rental codes offline. Runs against the local stack, cleans up after itself.
import crypto from "node:crypto";
import fs from "node:fs";
import { PrismaClient } from "@prisma/client";

const API = "http://localhost:4000", RENTAL = "http://localhost:3004";
const env = Object.fromEntries(fs.readFileSync(new URL("../apps/api/.env", import.meta.url), "utf8").split(/\r?\n/)
  .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?(.*?)"?\s*$/)).filter(Boolean).map((m) => [m[1], m[2]]));
const momoAccess = env.MOMO_ACCESS_KEY || "F8BBA842ECF85", momoSecret = env.MOMO_SECRET_KEY || "K951B6PE1waDMi640xX08PD3vg6EkVlz";
const prisma = new PrismaClient();
let failures = 0;
const orders = [];
const check = (ok, label, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra !== "" ? `  -> ${extra}` : ""}`); if (!ok) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function http(method, url, { body, headers = {} } = {}) {
  for (let i = 0; ; i++) {
    await sleep(120);
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const j = await r.json().catch(() => null);
    if (r.status === 429 && i < 3) { await sleep(1500); continue; }
    return { status: r.status, body: j };
  }
}
const months = (a, b) => Math.round((b - a) / (30.44 * 86400_000));
async function payDemo(paymentUrl, stage) {
  const u = new URL(paymentUrl);
  return http("POST", `${API}/webhooks/payos-demo`, {
    headers: { "X-Payment-Expires": u.searchParams.get("expires"), "X-Payment-Signature": u.searchParams.get("signature") },
    body: { order_id: u.searchParams.get("order_id"), kind: "api", payment_stage: stage }
  });
}
function momoSigned(d) {
  const raw = `accessKey=${momoAccess}&amount=${d.amount}&extraData=${d.extraData}&message=${d.message}&orderId=${d.orderId}&orderInfo=${d.orderInfo}&orderType=${d.orderType}&partnerCode=${d.partnerCode}&payType=${d.payType}&requestId=${d.requestId}&responseTime=${d.responseTime}&resultCode=${d.resultCode}&transId=${d.transId}`;
  return { ...d, signature: crypto.createHmac("sha256", momoSecret).update(raw).digest("hex") };
}

async function main() {
  const user = await prisma.user.findFirst({ orderBy: { createdAt: "asc" } });
  const asUser = { "x-user-id": user.id };

  // ---- Gate Kit ----
  let r = await http("POST", `${RENTAL}/api-rentals`, { headers: asUser, body: { app_name: "Smoke Gate Kit", plan: "starter", duration: 1, scopes: ["qr:create"], hardware_gates: 2, shipping: { name: "A", phone: "0912345678", address: "12 Lý Thường Kiệt, Hoàn Kiếm, Hà Nội" } } });
  check(r.status === 400 && r.body?.error === "gate_kit_requires_business", "Gate Kit refused on Starter", r.body?.error);
  r = await http("POST", `${RENTAL}/api-rentals`, { headers: asUser, body: { app_name: "Smoke Gate Kit", plan: "business", duration: 1, scopes: ["qr:create"], hardware_gates: 2, shipping: { name: "A", phone: "123", address: "12 Lý Thường Kiệt, Hà Nội" } } });
  check(r.status === 400 && /phone/.test(r.body?.message ?? ""), "Gate Kit refuses a bad phone number", r.body?.message);
  r = await http("POST", `${RENTAL}/api-rentals`, { headers: asUser, body: { app_name: "Smoke Gate Kit", plan: "business", duration: 1, scopes: ["qr:create", "qr:read", "ticket:verify"], hardware_gates: 2, shipping: { name: "Nguyễn Văn A", phone: "0912 345 678", address: "12 Lý Thường Kiệt, Hoàn Kiếm, Hà Nội" } } });
  const kitId = r.body?.order_id; if (kitId) orders.push(kitId);
  check(r.status < 300 && r.body?.breakdown?.total === 499000 + 2 * 1490000, "Gate Kit order: Business 1 month + 2 gates", r.body?.breakdown?.total);
  const kitRow = await prisma.apiRentalOrder.findUnique({ where: { id: kitId } });
  check(kitRow?.hardwareGates === 2 && kitRow?.shipping?.phone === "0912345678", "hardware and shipping stored", JSON.stringify(kitRow?.shipping));

  // ---- pay (PayOS demo) -> period starts ----
  r = await payDemo(r.body.payment_url, "initial");
  const key = r.body?.api_key_once;
  check(r.status < 300 && String(key ?? "").startsWith("sq_live_") && !("webhookSecret" in (r.body ?? {})), "paid: API key issued, no secrets in response", r.body?.status ?? r.body?.message);
  let row = await prisma.apiRentalOrder.findUnique({ where: { id: kitId } });
  check(row?.status === "ACTIVE" && row.activeUntil && months(Date.now(), row.activeUntil.getTime()) === 1, "period: active until ~1 month from now", row?.activeUntil?.toISOString());
  const k = { "x-api-key": key };
  r = await http("GET", `${API}/api/v1/access/zones`, { headers: k });
  check(r.status === 200, "new key works");

  // ---- renewal (PayOS demo): +3 months, same key ----
  r = await http("POST", `${RENTAL}/api-rentals/${kitId}/renew`, { headers: asUser, body: { duration: 3, payment_method: "payos_demo" } });
  check(r.status < 300 && r.body?.amount === 3 * 499000 && /payment_stage=renewal/.test(r.body?.payment_url ?? ""), "renewal link (3 months, plan price only)", r.body?.amount);
  const before = row.activeUntil.getTime();
  const renewalUrl = r.body.payment_url;
  r = await payDemo(renewalUrl, "renewal");
  row = await prisma.apiRentalOrder.findUnique({ where: { id: kitId } });
  check(row?.duration === 4 && months(before, row.activeUntil.getTime()) === 3 && row.pendingRenewalMonths === null, "renewed: +3 months from the old end, pending cleared", row?.activeUntil?.toISOString());
  r = await payDemo(renewalUrl, "renewal");
  const again = await prisma.apiRentalOrder.findUnique({ where: { id: kitId } });
  check(again.activeUntil.getTime() === row.activeUntil.getTime(), "paying the same renewal twice does not add more", r.status);
  r = await http("GET", `${API}/api/v1/access/zones`, { headers: k });
  check(r.status === 200, "same API key still works after renewal");

  // ---- MoMo renewal return: the charged amount decides the months ----
  await http("POST", `${RENTAL}/api-rentals/${kitId}/renew`, { headers: asUser, body: { duration: 12, payment_method: "payos_demo" } });
  const base = { partnerCode: "MOMO", orderId: `${kitId}-renewal-${Date.now()}`, requestId: `MOMO${Date.now()}`, amount: String(499000), orderInfo: `SmartQR api ${kitId}`, orderType: "momo_wallet", transId: "123", message: "Thành công.", payType: "napas", responseTime: String(Date.now()), extraData: "", resultCode: "0" };
  const beforeMomo = again.activeUntil.getTime();
  r = await http("POST", `${API}/webhooks/momo/return`, { body: momoSigned(base) });
  row = await prisma.apiRentalOrder.findUnique({ where: { id: kitId } });
  check(r.body?.paid === true && months(beforeMomo, row.activeUntil.getTime()) === 1, "MoMo renewal paid 1 month (amount wins over a later 12-month pick)", row?.activeUntil?.toISOString());

  // ---- webhooks: Business only ----
  await http("PATCH", `${RENTAL}/api-rentals/${kitId}`, { headers: asUser, body: { callback_url: "https://hooks.example.com/smartqr" } });
  await http("POST", `${API}/api/v1/qr-codes`, { headers: k, body: { resource_type: "hook", resource_id: "h-1" } });
  check(await prisma.webhookEvent.count({ where: { rentalId: kitId } }) > 0, "Business rental with a callback URL gets webhooks");
  r = await http("POST", `${RENTAL}/api-rentals`, { headers: asUser, body: { app_name: "Smoke Starter", website: "", callback_url: "https://hooks.example.com/starter", plan: "starter", duration: 1, scopes: ["qr:create", "qr:read", "ticket:verify"] } });
  const starterId = r.body?.order_id; if (starterId) orders.push(starterId);
  const starterKey = (await payDemo(r.body.payment_url, "initial")).body?.api_key_once;
  await http("POST", `${API}/api/v1/qr-codes`, { headers: { "x-api-key": starterKey }, body: { resource_type: "hook", resource_id: "s-1" } });
  check(await prisma.webhookEvent.count({ where: { rentalId: starterId } }) === 0, "Starter rental gets no webhooks (Business feature)");

  // ---- expiry: entries refused, exits still allowed, pass page paused, gateway told ----
  const exitGate = (await http("PUT", `${API}/api/v1/access/gates/exit-door`, { headers: k, body: { direction: "out" } })).status;
  const inGate = (await http("PUT", `${API}/api/v1/access/gates/entry-door`, { headers: k, body: { direction: "in" } })).status;
  const member = (await http("POST", `${API}/api/v1/qr-codes`, { headers: k, body: { resource_type: "gym_member", resource_id: "exp-1", max_uses: 10, dynamic: true } })).body;
  const plainMember = (await http("POST", `${API}/api/v1/qr-codes`, { headers: k, body: { resource_type: "gym_member", resource_id: "exp-2", max_uses: 10 } })).body;
  const real = row.activeUntil;
  await prisma.apiRentalOrder.update({ where: { id: kitId }, data: { activeUntil: new Date(Date.now() - 1000) } });
  r = await http("POST", `${API}/api/v1/tickets/verify`, { headers: k, body: { qr_jwt: plainMember.qr_jwt, gate_id: "exit-door", direction: "out" } });
  check(exitGate === 200 && r.status < 300 && r.body?.valid === true && r.body?.direction === "out", "expired rental: exit scan still lets people out", r.body?.reason ?? r.status);
  r = await http("POST", `${API}/api/v1/tickets/verify`, { headers: k, body: { qr_jwt: plainMember.qr_jwt, gate_id: "entry-door", direction: "out" } });
  check(inGate === 200 && r.body?.valid === false && /expired - entry refused/.test(r.body?.reason ?? ""), "expired rental: claiming \"out\" at an entry gate is still refused", r.body?.reason ?? r.status);
  r = await http("GET", `${API}/api/v1/passes/${member.pass_url.split("/the/")[1]}`);
  check(r.body?.status === "paused" && r.body?.code === null, "expired rental: pass page shows paused, no code", r.body?.status);
  r = await http("GET", `${API}/api/v1/access/gateway/bootstrap`, { headers: k });
  check(r.status === 403, "expired rental: gateway sync refused (it keeps the last known expiry)", r.status);
  await prisma.apiRentalOrder.update({ where: { id: kitId }, data: { activeUntil: real } });
  r = await http("GET", `${API}/api/v1/access/gateway/bootstrap`, { headers: k });
  check(r.body?.rental_active_until === real.toISOString(), "gateway bootstrap carries the paid-until date", r.body?.rental_active_until);
  await prisma.apiRentalOrder.update({ where: { id: kitId }, data: { activeUntil: new Date(Date.now() - 1000) } });
  r = await http("GET", `${API}/api/v1/access/zones`, { headers: k });
  check(r.status === 403 && r.body?.error === "rental_expired", "expired rental: management API refused", r.body?.error);
  r = await http("POST", `${API}/api/v1/tickets/verify`, { headers: k, body: { qr_jwt: "x.y", gate_id: "g" } });
  check(r.status === 403, "expired rental: verify refused", r.body?.error ?? r.status);
  r = await http("POST", `${API}/api/v1/qr-codes`, { headers: k, body: { resource_type: "t", resource_id: "x" } });
  check(r.status === 403, "expired rental: create refused", r.body?.error ?? r.status);
  await prisma.apiRentalOrder.update({ where: { id: kitId }, data: { activeUntil: real } });

  // ---- Laptop Gateway with API-rental codes ----
  const { GatewayStore } = await import("../apps/local-gateway/core.mjs");
  const { SyncWorker } = await import("../apps/local-gateway/sync.mjs");
  r = await http("POST", `${API}/api/v1/qr-codes`, { headers: k, body: { resource_type: "gym_member", resource_id: "gw-1", max_uses: 2, holder_name: "Trần Thị B" } });
  const qr = r.body;
  check(r.status < 300 && qr?.qr_jwt, "create code with the rental key", r.status);
  const store = new GatewayStore(":memory:");
  const quiet = { info() {}, warn() {}, error() {} };
  const sync = new SyncWorker(store, { api_url: API, api_key: key }, quiet);
  await sync.runOnce();
  check(store.stats().api_codes_total >= 1 && sync.online, "gateway pulled the tenant key and codes", `${store.stats().api_codes_total} codes, ${store.stats().last_sync_error ?? "ok"}`);
  const scan = store.check(qr.qr_jwt, "lan-gate-1");
  check(scan.valid && scan.buyer_name === "Trần Thị B", "offline scan accepted, holder shown", scan.code);
  await sync.runOnce();
  r = await http("GET", `${API}/api/v1/qr-codes/${qr.id}`, { headers: k });
  check(r.body?.use_count === 1 && store.stats().api_codes_pending === 0, "offline use pushed to the server once", `server use_count ${r.body?.use_count}`);
  const ev = await prisma.accessEvent.findMany({ where: { qrId: qr.id } });
  r = await http("POST", `${API}/api/v1/access/gateway/events`, { headers: k, body: { events: [{ event_id: ev[0].id.replace(/^gw_/, ""), tid: scan.tid, gate_id: "lan-gate-1", used_at: new Date().toISOString() }] } });
  const after = await http("GET", `${API}/api/v1/qr-codes/${qr.id}`, { headers: k });
  check(after.body?.use_count === 1, "re-sent event is not counted twice", after.body?.use_count);
  await http("POST", `${API}/api/v1/tickets/verify`, { headers: k, body: { qr_jwt: qr.qr_jwt, gate_id: "online-door" } });
  await sync.runOnce();
  check(store.check(qr.qr_jwt, "lan-gate-1").code === "no_uses_left", "online use synced down: gateway knows the code is used up");
  await sync.close(); store.close();
}

main().catch((e) => { console.error("ERROR", e); failures++; }).finally(async () => {
  for (const id of orders) {
    const keys = await prisma.apiKey.findMany({ where: { rentalId: id }, select: { id: true } });
    const keyIds = keys.map((x) => x.id);
    const qrs = await prisma.externalQrCode.findMany({ where: { apiKeyId: { in: keyIds } }, select: { id: true } });
    const steps = [
      () => prisma.accessEvent.deleteMany({ where: { OR: [{ tenantId: id }, { qrId: { in: qrs.map((q) => q.id) } }] } }),
      () => prisma.externalQrScanLog.deleteMany({ where: { externalQrId: { in: qrs.map((q) => q.id) } } }),
      () => prisma.apiUsageEvent.deleteMany({ where: { apiKeyId: { in: keyIds } } }),
      () => prisma.apiUsagePeriod.deleteMany({ where: { scopeId: id } }),
      () => prisma.externalQrCode.deleteMany({ where: { id: { in: qrs.map((q) => q.id) } } }),
      () => prisma.apiIdempotency.deleteMany({ where: { scopeId: { startsWith: id } } }),
      () => prisma.webhookEvent.deleteMany({ where: { rentalId: id } }),
      () => prisma.tenantGateKey.deleteMany({ where: { tenantId: `ed25519:${id}` } }),
      () => prisma.apiKey.deleteMany({ where: { id: { in: keyIds } } }),
      () => prisma.paymentTransaction.deleteMany({ where: { rentalId: id } }),
      () => prisma.apiRentalOrder.delete({ where: { id } })
    ];
    for (const step of steps) await step().catch((e) => console.log("cleanup:", e.message.split("\n").slice(-1)[0]));
  }
  await prisma.$disconnect();
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exitCode = failures ? 1 : 0;
});
