// End-to-end check of the premium API-rental features against the running local stack.
// Creates a sandbox (test) API key for your account, then exercises Smart Pass, zones,
// anti-passback, capacity, live stats and the widget. Run: node scripts/smoke-premium.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import { PrismaClient } from "@prisma/client";

const env = Object.fromEntries(fs.readFileSync(new URL("../apps/api/.env", import.meta.url), "utf8").split(/\r?\n/)
  .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?(.*?)"?\s*$/)).filter(Boolean).map((m) => [m[1], m[2]]));
const API = process.env.API ?? "http://localhost:4000";
const prisma = new PrismaClient();
let failures = 0;
const check = (ok, label, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? `  -> ${extra}` : ""}`); if (!ok) failures++; };

async function waitUp() {
  for (let i = 0; i < 90; i++) {
    try { const r = await fetch(`${API}/api/v1/passes/aaaaaaaaaaaaaaaaaaaaaaaa`); if (r.status === 404) return true; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

async function main() {
  console.log("Waiting for API + QR service...");
  check(await waitUp(), "API and QR service are up");
  const user = (await prisma.user.findFirst({ where: { email: "2311062844thang@gmail.com" } })) ?? (await prisma.user.findFirst({ orderBy: { createdAt: "asc" } }));
  const raw = `sk_test_smoke_${crypto.randomBytes(16).toString("hex")}`;
  const keyHash = crypto.createHmac("sha256", env.API_KEY_PEPPER ?? "local-development-api-key-pepper").update(raw).digest("hex");
  await prisma.apiKey.create({ data: { userId: user.id, keyHash, prefix: raw.slice(0, 16), isTest: true, rateLimit: 600 } });
  console.log(`Sandbox key for ${user.email}: ${raw}`);
  const h = { "Content-Type": "application/json", "x-api-key": raw, "X-API-Explorer": "true" };
  // The public API allows 10 requests/second per IP: pace the calls and retry once on 429.
  const call = async (method, path, body) => {
    for (let attempt = 0; ; attempt++) {
      await new Promise((ok) => setTimeout(ok, 150));
      const r = await fetch(`${API}${path}`, { method, headers: h, ...(body ? { body: JSON.stringify(body) } : {}) });
      const j = await r.json().catch(() => null);
      if (r.status === 429 && attempt < 2) { await new Promise((ok) => setTimeout(ok, 1500)); continue; }
      return { status: r.status, body: j };
    }
  };
  const verify = (code, gate, direction) => call("POST", "/api/v1/tickets/verify", { qr_jwt: code, gate_id: gate, ...(direction ? { direction } : {}) });

  // Zones and gates
  let r = await call("PUT", "/api/v1/access/zones/gym", { name: "Phòng gym", capacity: 2, anti_passback: true, near_full_percent: 50 });
  check(r.status === 200 && r.body?.capacity === 2, "create zone gym (capacity 2, anti-passback)", r.status !== 200 ? JSON.stringify(r.body) : "");
  await call("POST", "/api/v1/access/zones/gym/reset");
  r = await call("PUT", "/api/v1/access/gates/gym-in", { zone: "gym", direction: "in", name: "Cửa vào gym" });
  check(r.status === 200 && r.body?.zone === "gym", "gate gym-in", r.status !== 200 ? JSON.stringify(r.body) : "");
  r = await call("PUT", "/api/v1/access/gates/gym-out", { zone: "gym", direction: "out", name: "Cửa ra gym" });
  check(r.status === 200, "gate gym-out");

  // Smart Pass (dynamic)
  r = await call("POST", "/api/v1/qr-codes", { resource_type: "gym_member", resource_id: "smoke-a", max_uses: 50, holder_name: "Nguyễn Văn A", holder_photo_url: "https://i.pravatar.cc/200?img=12", dynamic: true, metadata: { pass_title: "Thẻ hội viên Gym" } });
  check(r.status === 201 || r.status === 200, "create dynamic Smart Pass", r.status >= 300 ? JSON.stringify(r.body) : r.body?.pass_url);
  const passA = r.body;
  const passToken = passA?.pass_url?.split("/the/")[1];
  r = await call("GET", `/api/v1/passes/${passToken}`);
  check(r.status === 200 && r.body?.code?.value && r.body?.holder?.name === "Nguyễn Văn A", "public pass page data (rotating code + holder)", `expires_in ${r.body?.code?.expires_in}s`);
  const liveCode = r.body.code.value;
  r = await verify(liveCode, "gym-in");
  check(r.body?.valid === true && r.body?.holder?.name === "Nguyễn Văn A" && r.body?.zone?.occupancy === 1, "live code opens gym-in, shows holder, occupancy 1", JSON.stringify(r.body?.zone ?? r.body));
  r = await verify(liveCode, "gym-in");
  check(r.body?.valid === false, "same live code again is refused", r.body?.reason);
  r = await verify(passA.qr_jwt, "gym-in");
  check(r.body?.valid === false && /Dynamic pass/.test(r.body?.reason ?? ""), "static code of a dynamic pass is refused", r.body?.reason);

  // Anti-passback & capacity with static passes
  const mk = async (id) => (await call("POST", "/api/v1/qr-codes", { resource_type: "gym_member", resource_id: id, max_uses: 50, holder_name: `Member ${id}` })).body;
  const b = await mk("smoke-b"), c = await mk("smoke-c");
  r = await verify(b.qr_jwt, "gym-in");
  check(r.body?.valid === true && r.body?.zone?.occupancy === 2, "B enters (2/2)", JSON.stringify(r.body?.zone ?? r.body));
  r = await verify(b.qr_jwt, "gym-in");
  check(r.body?.valid === false && /anti-passback/.test(r.body?.reason ?? ""), "B again without exiting -> anti-passback", r.body?.reason);
  r = await verify(c.qr_jwt, "gym-in");
  check(r.body?.valid === false && /full/.test(r.body?.reason ?? ""), "C refused: zone full", r.body?.reason);
  r = await verify(b.qr_jwt, "gym-out");
  check(r.body?.valid === true && r.body?.direction === "out" && r.body?.zone?.occupancy === 1, "B exits (1/2)", JSON.stringify(r.body?.zone ?? r.body));
  r = await verify(c.qr_jwt, "gym-in");
  check(r.body?.valid === true, "C enters now");

  // Fraud shield: impossible travel
  await call("PUT", "/api/v1/access/gates/hanoi", { lat: 21.0285, lng: 105.8542, name: "Hà Nội" });
  await call("PUT", "/api/v1/access/gates/saigon", { lat: 10.7769, lng: 106.7009, name: "Sài Gòn" });
  const d = await mk("smoke-d");
  await verify(d.qr_jwt, "hanoi");
  r = await verify(d.qr_jwt, "saigon");
  check(r.body?.valid === true && r.body?.risk?.level === "warn" && r.body.risk.flags[0]?.code === "impossible_travel", "impossible travel -> warning", JSON.stringify(r.body?.risk));

  // Hourly ticket: 1 hour from the first entry
  const hourly = (await call("POST", "/api/v1/qr-codes", { resource_type: "hourly", resource_id: "smoke-h", max_uses: 20, ttl_seconds: 86400, valid_for_seconds: 3600 })).body;
  check(hourly?.valid_for_seconds === 3600 && hourly?.first_used_at === null, "create hourly ticket (valid 1h from first entry)", hourly?.message ?? "");
  r = await verify(hourly.qr_jwt, "door-1");
  const left = (Date.parse(r.body?.expires_at) - Date.now()) / 60000;
  check(r.body?.valid === true && left > 55 && left <= 60, "first entry starts the 1-hour clock", Number.isFinite(left) ? `${Math.round(left)} min left` : JSON.stringify(r.body));

  // Renew the monthly pass in place
  r = await call("POST", `/api/v1/qr-codes/${passA.id}/extend`, { extend_seconds: 2592000, add_uses: 100 });
  check(r.status < 300 && r.body?.pass_url === passA.pass_url && r.body?.max_uses === 150 && Date.parse(r.body?.expires_at) > Date.parse(passA.expires_at) + 29 * 86400_000,
    "extend monthly pass (+30 days, +100 uses, same pass_url)", r.status < 300 ? r.body?.expires_at : JSON.stringify(r.body));

  // Live + widget
  r = await call("GET", "/api/v1/access/live?minutes=60");
  check(r.status === 200 && r.body?.totals?.inside >= 2, "live dashboard data", JSON.stringify(r.body?.totals));
  r = await call("POST", "/api/v1/access/policy/widget");
  const widgetToken = r.body?.widget_token;
  r = await call("GET", `/api/v1/access/widget/${widgetToken}`);
  check(r.status === 200 && Array.isArray(r.body?.zones) && !JSON.stringify(r.body).includes("Member"), "public widget (no names)", `inside ${r.body?.inside}`);

  console.log("");
  console.log(`Pass page:   ${passA?.pass_url}`);
  console.log(`Widget:      http://localhost:3000/widget/${widgetToken}`);
  console.log(`Ops page:    http://localhost:3000/dashboard/van-hanh  (paste the sandbox key above)`);
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
}

main().catch((e) => { console.error("ERROR", e); failures++; }).finally(async () => { await prisma.$disconnect(); process.exitCode = failures ? 1 : 0; });
