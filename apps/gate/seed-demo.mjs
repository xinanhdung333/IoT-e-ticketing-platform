import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();
const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "demo-data");
const masterKey = Buffer.from(process.env.TICKET_MASTER_KEY ?? "", "base64");
if (masterKey.length !== 32) throw new Error("Set TICKET_MASTER_KEY to base64 of 32 random bytes before seeding the gate demo");
const ownerEmail = "show-gate-demo@smartqr.test";

function signPayload(privateKey, payload) {
  const bytes = Buffer.from(JSON.stringify(payload));
  const signature = crypto.sign(null, Buffer.concat([Buffer.from("TICKET-v1|"), bytes]), privateKey);
  return `${bytes.toString("base64url")}.${signature.toString("base64url")}`;
}

async function main() {
  const owner = await prisma.user.upsert({ where: { email: ownerEmail }, update: {}, create: { email: ownerEmail, passwordHash: await bcrypt.hash(crypto.randomBytes(24).toString("hex"), 12) } });
  const suffix = crypto.randomBytes(5).toString("hex");
  const now = new Date();
  const endAt = new Date(now.getTime() + 60 * 60 * 1000);
  const show = await prisma.show.create({ data: {
    ownerId: owner.id, slug: `gate-demo-${suffix}`, name: `Offline gate demo ${suffix}`, description: "Seeded show for the SmartQR gate security demo.",
    bannerUrl: "", themeColor: "#18181b", location: "Local demo", startAt: now, endAt, ticketPrice: 1000, totalTickets: 5,
    soldTickets: 3, payoutAccount: {}, status: "ACTIVE", approvedAt: now
  } });
  const keyPair = crypto.generateKeyPairSync("ed25519");
  const kid = `evt-${show.id}-1`;
  const privateDer = keyPair.privateKey.export({ type: "pkcs8", format: "der" });
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", masterKey, nonce);
  cipher.setAAD(Buffer.from(show.id));
  const ciphertext = Buffer.concat([cipher.update(privateDer), cipher.final(), cipher.getAuthTag()]);
  privateDer.fill(0);
  const publicKey = keyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
  await prisma.showSigningKey.create({ data: { showId: show.id, kid, version: 1, publicKey, privateKeyEnc: ciphertext.toString("base64"), nonce: nonce.toString("base64") } });

  const order = await prisma.ticketOrder.create({ data: { showId: show.id, buyerName: "Demo Buyer", buyerEmail: "buyer@example.test", buyerPhone: "0900000000", quantity: 3, totalAmount: 3000, platformFee: 150, payoutAmount: 2850, status: "PAID" } });
  const tickets = [];
  for (let index = 0; index < 3; index += 1) {
    const tid = crypto.randomBytes(16).toString("base64url");
    const nbf = Math.floor(now.getTime() / 1000);
    const exp = Math.floor((endAt.getTime() + 24 * 60 * 60 * 1000) / 1000);
    const qr = signPayload(keyPair.privateKey, { v: 1, kid, tid, eid: show.id, tier: "general", nbf, exp });
    const ticket = await prisma.ticket.create({ data: { showId: show.id, ticketOrderId: order.id, jti: tid, kid, tier: "general", nbf: new Date(nbf * 1000), expiresAt: new Date(exp * 1000), qrJwt: qr, qrOfflineJwt: qr } });
    tickets.push({ id: ticket.id, tid, qr });
  }

  const gates = [];
  for (const gateId of ["gate-a", "gate-b"]) {
    const token = crypto.randomBytes(32).toString("base64url");
    await prisma.gateDevice.create({ data: { showId: show.id, gateId, tokenHash: crypto.createHash("sha256").update(token).digest("hex"), maxOfflineMinutes: 30 } });
    gates.push({ gate_id: gateId, device_token: token });
  }
  fs.mkdirSync(outDir, { recursive: true });
  const seed = { api_url: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000", show_id: show.id, slug: show.slug, kid, public_key: publicKey, order_id: order.id, tickets, gates };
  fs.writeFileSync(path.join(outDir, "seed.json"), JSON.stringify(seed, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ show_id: show.id, slug: show.slug, kid, order_id: order.id, ticket_count: tickets.length, gates: gates.map(gate => gate.gate_id), seed_file: path.join(outDir, "seed.json") }, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
