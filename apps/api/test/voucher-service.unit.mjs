import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { VoucherService } = require("../dist/services/voucher.service.js");

test("twenty simultaneous voucher holds can claim a code exactly once", async () => {
  const code = { id: "code-1", status: "ISSUED", expiresAt: new Date(Date.now() + 60_000), useCount: 0, maxUses: 1, campaignId: "campaign-1", campaign: { status: "ACTIVE", startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 60_000), dailyStartMinute: null, dailyEndMinute: null } };
  let held = false;
  const prisma = {
    voucherStore: { findUnique: async () => ({ id: "store-1", name: "Shop", campaignId: code.campaignId, campaign: { ownerId: "owner-1" } }) },
    voucherStoreStaff: { findUnique: async () => ({ id: "assignment-1" }) },
    voucherSigningKey: { findUnique: async () => ({ kid: "key-1", campaignId: code.campaignId, status: "ACTIVE", publicKey: "unused" }) },
    voucherCode: {
      findUnique: async () => ({ ...code, campaign: code.campaign, qrToken: token }),
      updateMany: async ({ where, data }) => {
        if (held || where.status !== "ISSUED") return { count: 0 };
        held = true; Object.assign(code, data); return { count: 1 };
      }
    }
  };
  const service = new VoucherService(prisma, {}, {});
  const token = `${Buffer.from(JSON.stringify({ v: 1, typ: "voucher", kid: "key-1", tid: "token-1", cid: code.campaignId, nbf: Math.floor(Date.now() / 1000) - 1, exp: Math.floor(Date.now() / 1000) + 60 })).toString("base64url")}.${"A".repeat(86)}`;
  service.verifyToken = async () => ({ code: { ...code, status: held ? "HELD" : "ISSUED", expiresAt: new Date(Date.now() + 60_000), useCount: 0, maxUses: 1, id: code.id }, campaign: code.campaign });
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => service.holdVoucher({ sub: "staff-1", role: "CUSTOMER", email: "staff@example.com" }, { token, storeId: "store-1" })));
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(held, true);
});

test("voucher hold cleanup releases expired reservations and marks expired codes", async () => {
  const updates = [];
  const prisma = { voucherCode: { updateMany: async args => { updates.push(args); return { count: 1 }; } }, voucherCampaign: { updateMany: async args => { updates.push(args); return { count: 1 }; } } };
  const service = new VoucherService(prisma, {}, {});
  await service.releaseExpiredHolds();
  assert.equal(updates.length, 3);
  assert.equal(updates[0].where.status, "HELD");
  assert.deepEqual(updates[1].data, { status: "EXPIRED" });
  assert.deepEqual(updates[2].data, { status: "ENDED" });
});
