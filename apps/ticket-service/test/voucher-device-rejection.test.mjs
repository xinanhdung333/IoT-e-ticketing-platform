import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { TicketVerificationService } = require("../dist/services/ticket-verification.service.js");

test("gate device verification rejects voucher tokens before ticket lookup", async () => {
  const payload = Buffer.from(JSON.stringify({ v: 1, typ: "voucher", kid: "vch-campaign-1", tid: "code-1", cid: "campaign-1", nbf: 1, exp: 9999999999 })).toString("base64url");
  const signature = crypto.randomBytes(64).toString("base64url");
  let ticketLookup = false;
  const prisma = {
    gateDevice: { findUnique: async () => ({ id: "gate-1", status: "ACTIVE", gateId: "entry", showId: "show-1" }) },
    showSigningKey: { findUnique: async () => { ticketLookup = true; return null; } }
  };
  const service = new TicketVerificationService(prisma);
  await assert.rejects(() => service.verifyDevice({ gate_id: "entry", ticket_code: `${payload}.${signature}` }, "device-token"), error => error.getStatus() === 403 && error.getResponse().error === "wrong_ticket_type");
  assert.equal(ticketLookup, false);
});
