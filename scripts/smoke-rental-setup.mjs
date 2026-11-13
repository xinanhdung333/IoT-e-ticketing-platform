// Checks the API-rental management endpoints on rental-service (:3004): edit setup + pay a pending order.
// Creates one throw-away PENDING order and deletes it at the end.
import { PrismaClient } from "@prisma/client";

const BASE = process.env.RENTAL ?? "http://localhost:3004";
const prisma = new PrismaClient();
let failures = 0;
const check = (ok, label, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? `  -> ${extra}` : ""}`); if (!ok) failures++; };
let orderId;

async function main() {
  const user = await prisma.user.findFirst({ orderBy: { createdAt: "asc" } });
  const call = async (method, path, body, userId = user.id) => {
    const r = await fetch(`${BASE}${path}`, { method, headers: { "Content-Type": "application/json", "x-user-id": userId }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  let r = await call("POST", "/api-rentals", { app_name: "Smoke Org", website: "https://smoke.example", plan: "business", duration: 3, scopes: ["qr:create", "qr:read"], payment_method: "payos_demo" });
  orderId = r.body?.order_id;
  check(r.status < 300 && orderId && r.body?.breakdown?.total === 499000 * 3, "create pending order (Business, 3 months)", `total ${r.body?.breakdown?.total}`);
  r = await call("PATCH", `/api-rentals/${orderId}`, { app_name: "Smoke Org 2", website: "https://new.example", callback_url: "https://hooks.example/smartqr" });
  check(r.status === 200 && r.body?.appName === "Smoke Org 2" && r.body?.callbackUrl === "https://hooks.example/smartqr", "edit name / website / webhook");
  check(r.body && !("webhookSecret" in r.body) && !("signingSecret" in r.body), "edit response has no secrets");
  r = await call("PATCH", `/api-rentals/${orderId}`, { callback_url: "ftp://bad" });
  check(r.status === 400, "reject non-http webhook URL", r.body?.message);
  r = await call("PATCH", `/api-rentals/${orderId}`, { website: "" });
  check(r.status === 200 && r.body?.website === null, "clear website with empty string");
  r = await call("PATCH", `/api-rentals/${orderId}`, { app_name: "Hacker" }, "someone-else");
  check(r.status === 404, "another user cannot edit it");
  r = await call("POST", `/api-rentals/${orderId}/pay`, { payment_method: "payos_demo" });
  check(r.status < 300 && /thanh-toan-demo\?order_id=/.test(r.body?.payment_url ?? ""), "new payment link for pending order", r.body?.payment_url?.slice(0, 60));
}

main().catch((e) => { console.error("ERROR", e); failures++; }).finally(async () => {
  if (orderId) await prisma.apiRentalOrder.delete({ where: { id: orderId } }).catch(() => undefined);
  await prisma.$disconnect();
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exitCode = failures ? 1 : 0;
});
