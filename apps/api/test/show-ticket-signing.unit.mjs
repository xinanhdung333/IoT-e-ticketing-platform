import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { ShowTicketSignerService } from "../dist/services/show-ticket-signer.service.js";

test("show ticket signing uses per-show Ed25519 keys, canonical bytes, and eid-bound encryption", async () => {
  const oldMaster = process.env.TICKET_MASTER_KEY;
  process.env.TICKET_MASTER_KEY = crypto.randomBytes(32).toString("base64");
  let storedKey;
  const prisma = {
    showSigningKey: {
      aggregate: async () => ({ _max: { version: null } }),
      create: async ({ data }) => (storedKey = { id: "key-1", ...data, status: "ACTIVE" }),
      findFirst: async ({ where }) => where.showId === "show-a" ? storedKey : null
    },
    show: { findUniqueOrThrow: async () => ({ startAt: new Date(Date.now() + 3600000), endAt: null, status: "ACTIVE" }) }
  };
  try {
    const signer = new ShowTicketSignerService(prisma);
    const issued = await signer.createShowKey("show-a");
    assert.equal(issued.kid, "evt-show-a-1");
    const ticket = await signer.sign("show-a");
    assert.ok(ticket);
    assert.ok(ticket.token.length <= 512);
    const [encoded, sig] = ticket.token.split(".");
    const bytes = Buffer.from(encoded, "base64url");
    assert.equal(crypto.verify(null, Buffer.concat([Buffer.from("TICKET-v1|"), bytes]), issued.publicKey, Buffer.from(sig, "base64url")), true);
    const changed = Buffer.from(JSON.stringify({ ...JSON.parse(bytes), tier: "vip" })).toString("base64url");
    assert.equal(crypto.verify(null, Buffer.concat([Buffer.from("TICKET-v1|"), Buffer.from(changed, "base64url")]), issued.publicKey, Buffer.from(sig, "base64url")), false);
    const encrypted = Buffer.from(storedKey.privateKeyEnc, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(process.env.TICKET_MASTER_KEY, "base64"), Buffer.from(storedKey.nonce, "base64"));
    decipher.setAAD(Buffer.from("show-b"));
    decipher.setAuthTag(encrypted.subarray(-16));
    assert.throws(() => Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]));
  } finally {
    if (oldMaster === undefined) delete process.env.TICKET_MASTER_KEY;
    else process.env.TICKET_MASTER_KEY = oldMaster;
  }
});
