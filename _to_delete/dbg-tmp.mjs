import { createRequire } from "node:module";
const require = createRequire(process.cwd() + "/x.js");
const { TicketVerificationService } = require("./dist/services/ticket-verification.service.js");
const { signExternalQr } = require("../qr-service/dist/security/qr-signing.js");
const keys = new Map(); const rows = new Map();
const prisma = { tenantGateKey: { findUnique: async ({ where }) => keys.get(where.tenantId) ?? null, create: async ({ data }) => { keys.set(data.tenantId, { ...data, previousPublicKey: null }); return keys.get(data.tenantId); } },
  externalQrCode: { findUnique: async ({ where }) => { const r = where.jti ? [...rows.values()].find(q => q.jti === where.jti) : rows.get(where.id); return r ? { ...r, apiKey: { rentalId: "rental-1" } } : null; } },
  $executeRaw: async (_s, ...v) => { console.log("exec vals", v); return 1; }, ticketScanLog: { create: async () => ({}) } };
const tok = await signExternalQr(prisma, "rental-1", { jti: "j1", expiresAt: new Date(Date.now()+3600e3), isTest: false });
rows.set("q1", { id: "q1", jti: "j1", qrJwt: tok, userId: "user-1", isTest: false, maxUses: 2, useCount: 0, revokedAt: null, expiresAt: new Date(Date.now()+3600e3), notBefore: null, allowedGateIds: [] });
const s = new TicketVerificationService(prisma);
console.log(await s.verifyToken(tok, "gate-1", { id: "k", userId: "user-1", rentalId: "rental-1", isTest: false }));
