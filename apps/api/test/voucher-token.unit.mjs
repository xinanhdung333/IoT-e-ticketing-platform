import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

const prefix = Buffer.from("VOUCHER-v1|");
function issue(pair, payload) {
  const bytes = Buffer.from(JSON.stringify(payload));
  return `${bytes.toString("base64url")}.${crypto.sign(null, Buffer.concat([prefix, bytes]), pair.privateKey).toString("base64url")}`;
}
function verify(token, publicKey) {
  const [encoded, signature] = token.split(".");
  const bytes = Buffer.from(encoded, "base64url");
  const payload = JSON.parse(bytes.toString("utf8"));
  return payload.typ === "voucher" && crypto.verify(null, Buffer.concat([prefix, bytes]), publicKey, Buffer.from(signature, "base64url"));
}

test("voucher token uses Ed25519 domain signature and has no personal claims", () => {
  const pair = crypto.generateKeyPairSync("ed25519");
  const payload = { v: 1, typ: "voucher", kid: "voucher-campaign-1", tid: "random-code-id", cid: "campaign-1", nbf: 1, exp: 2 };
  const token = issue(pair, payload);
  assert.equal(verify(token, pair.publicKey), true);
  assert.deepEqual(Object.keys(JSON.parse(Buffer.from(token.split(".")[0], "base64url"))), ["v", "typ", "kid", "tid", "cid", "nbf", "exp"]);
  const [encoded, signature] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ ...payload, exp: 999 })).toString("base64url");
  assert.equal(verify(`${forged}.${signature}`, pair.publicKey), false);
  const wrongDomain = crypto.sign(null, Buffer.from(encoded, "base64url"), pair.privateKey).toString("base64url");
  assert.equal(verify(`${encoded}.${wrongDomain}`, pair.publicKey), false);
});
