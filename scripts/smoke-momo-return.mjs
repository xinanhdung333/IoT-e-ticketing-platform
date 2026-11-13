// Checks POST /webhooks/momo/return: a correctly signed MoMo result marks the API order paid (once),
// a tampered or declined result does not. Creates a throw-away order and removes it afterwards.
import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";

const API = "http://localhost:4000", RENTAL = "http://localhost:3004";
const accessKey = process.env.MOMO_ACCESS_KEY ?? "F8BBA842ECF85";
const secretKey = process.env.MOMO_SECRET_KEY ?? "K951B6PE1waDMi640xX08PD3vg6EkVlz";
const prisma = new PrismaClient();
let failures = 0, orderId;
const check = (ok, label, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? `  -> ${extra}` : ""}`); if (!ok) failures++; };
const sign = (d) => crypto.createHmac("sha256", secretKey).update(
  `accessKey=${accessKey}&amount=${d.amount}&extraData=${d.extraData}&message=${d.message}&orderId=${d.orderId}&orderInfo=${d.orderInfo}&orderType=${d.orderType}&partnerCode=${d.partnerCode}&payType=${d.payType}&requestId=${d.requestId}&responseTime=${d.responseTime}&resultCode=${d.resultCode}&transId=${d.transId}`).digest("hex");
const post = async (body) => { const r = await fetch(`${API}/webhooks/momo/return`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };

async function main() {
  const user = await prisma.user.findFirst({ orderBy: { createdAt: "asc" } });
  const created = await fetch(`${RENTAL}/api-rentals`, { method: "POST", headers: { "Content-Type": "application/json", "x-user-id": user.id }, body: JSON.stringify({ app_name: "MoMo return test", plan: "starter", duration: 1, scopes: ["qr:create"], payment_method: "payos_demo" }) }).then((r) => r.json());
  orderId = created.order_id;
  const base = { partnerCode: "MOMO", orderId, requestId: `MOMO${Date.now()}`, amount: "199000", orderInfo: `SmartQR api ${orderId}`, orderType: "momo_wallet", transId: "4088878653", message: "Thành công.", payType: "napas", responseTime: String(Date.now()), extraData: "" };

  let r = await post({ ...base, resultCode: "1006", message: "Giao dịch bị từ chối", signature: sign({ ...base, resultCode: "1006", message: "Giao dịch bị từ chối" }) });
  check(r.status < 300 && r.body?.paid === false, "declined result does not mark paid", `code ${r.body?.result_code}`);
  r = await post({ ...base, resultCode: "0", signature: ((s) => (s[0] === "a" ? "b" : "a") + s.slice(1))(sign({ ...base, resultCode: "0" })) });
  check(r.status === 401, "tampered signature is rejected", r.body?.error);
  const ok = { ...base, resultCode: "0", signature: sign({ ...base, resultCode: "0" }) };
  r = await post(ok);
  check(r.status < 300 && r.body?.paid === true && String(r.body?.order?.api_key_once ?? "").startsWith("sq_live_"), "signed success marks paid and returns the API key once", JSON.stringify({ paid: r.body?.paid, keys: Object.keys(r.body?.order ?? {}), key: String(r.body?.order?.api_key_once ?? "").slice(0, 8) }));
  r = await post(ok);
  check(r.status < 300 && !r.body?.order?.api_key_once && !("webhookSecret" in (r.body?.order ?? {})), "replay: no key again, no secrets in response");
  const order = await prisma.apiRentalOrder.findUnique({ where: { id: orderId } });
  check(order?.status === "ACTIVE", "order is ACTIVE in the database", order?.status);
}

main().catch((e) => { console.error("ERROR", e); failures++; }).finally(async () => {
  if (orderId) {
    await prisma.apiKey.deleteMany({ where: { rentalId: orderId } }).catch((e) => console.log("cleanup keys:", e.message));
    await prisma.paymentTransaction.deleteMany({ where: { rentalId: orderId } }).catch(() => undefined);
    await prisma.apiRentalOrder.delete({ where: { id: orderId } }).catch((e) => console.log("cleanup order:", e.message));
  }
  await prisma.$disconnect();
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
});
