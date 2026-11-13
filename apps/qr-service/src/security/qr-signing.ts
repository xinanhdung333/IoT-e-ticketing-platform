import crypto from "crypto";
import { PrismaService } from "../services/prisma.service";
import { openSecret, sealSecret } from "./secret-box";

// External QR codes (API rental) are signed with an Ed25519 key per tenant (rental, or user for
// pre-rental keys). Same token shape as show tickets: base64url(payload) "." base64url(signature),
// with its own domain prefix so a show-ticket signature can never be replayed as an external QR.
export const EXTERNAL_QR_DOMAIN = Buffer.from("SQR-EXT-v1|");
const KEY_VERSION = 1;

export type ExternalQrPayload = { v: 1; typ: "xqr"; kid: string; tid: string; ten: string; nbf: number; exp: number; tst?: 1 };

// The keys live in tenant_gate_keys under a namespaced tenant id, next to the old RS256 rows.
export const signingKeyRowId = (tenantId: string) => `ed25519:${tenantId}`;
export const externalQrKid = (tenantId: string) => `xqr-${tenantId}-${KEY_VERSION}`;

const cache = new Map<string, { privateKey: crypto.KeyObject; publicKey: string }>();

export async function getExternalQrSigningKey(prisma: PrismaService, tenantId: string) {
  const hit = cache.get(tenantId);
  if (hit) return hit;
  const rowId = signingKeyRowId(tenantId);
  let row = await prisma.tenantGateKey.findUnique({ where: { tenantId: rowId } });
  if (!row) {
    const pair = crypto.generateKeyPairSync("ed25519");
    const data = {
      tenantId: rowId,
      algorithm: "Ed25519",
      publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
      privateKeyEnc: sealSecret(pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString())
    };
    try {
      row = await prisma.tenantGateKey.create({ data });
    } catch {
      // Another request created it first.
      row = await prisma.tenantGateKey.findUnique({ where: { tenantId: rowId } });
      if (!row) throw new Error("Unable to create external QR signing key");
    }
  }
  const key = { privateKey: crypto.createPrivateKey(openSecret(row.privateKeyEnc)), publicKey: row.publicKey };
  cache.set(tenantId, key);
  return key;
}

export async function signExternalQr(prisma: PrismaService, tenantId: string, qr: { jti: string; expiresAt: Date; notBefore?: Date | null; isTest: boolean }) {
  const { privateKey } = await getExternalQrSigningKey(prisma, tenantId);
  const payload: ExternalQrPayload = {
    v: 1, typ: "xqr", kid: externalQrKid(tenantId), tid: qr.jti, ten: tenantId,
    nbf: Math.floor((qr.notBefore ?? new Date()).getTime() / 1000),
    exp: Math.floor(qr.expiresAt.getTime() / 1000),
    ...(qr.isTest ? { tst: 1 as const } : {})
  };
  const bytes = Buffer.from(JSON.stringify(payload));
  const signature = crypto.sign(null, Buffer.concat([EXTERNAL_QR_DOMAIN, bytes]), privateKey);
  const token = `${bytes.toString("base64url")}.${signature.toString("base64url")}`;
  if (token.length > 512) throw new Error("Signed external QR exceeded 512 characters");
  return token;
}

// Smart Pass dynamic code: the same tenant key signs {pass, 30-second step}. The pass page fetches a fresh
// one before each step ends, so a screenshot stops working within about a minute.
export const DYNAMIC_STEP_SECONDS = 30;
export type DynamicPassPayload = { v: 1; typ: "xqd"; kid: string; tid: string; ten: string; st: number; tst?: 1 };
export const currentPassStep = (now = Date.now()) => Math.floor(now / 1000 / DYNAMIC_STEP_SECONDS);

export async function signDynamicPassCode(prisma: PrismaService, tenantId: string, qr: { jti: string; isTest: boolean }, step = currentPassStep()) {
  const { privateKey } = await getExternalQrSigningKey(prisma, tenantId);
  const payload: DynamicPassPayload = { v: 1, typ: "xqd", kid: externalQrKid(tenantId), tid: qr.jti, ten: tenantId, st: step, ...(qr.isTest ? { tst: 1 as const } : {}) };
  const bytes = Buffer.from(JSON.stringify(payload));
  const signature = crypto.sign(null, Buffer.concat([EXTERNAL_QR_DOMAIN, bytes]), privateKey);
  return `${bytes.toString("base64url")}.${signature.toString("base64url")}`;
}

/** Checks only the signature and claims; use-count, revocation and gates are checked against the database. */
export async function verifyExternalQrSignature(prisma: PrismaService, token: string): Promise<ExternalQrPayload | null> {
  const parts = token.split(".");
  if (token.length > 512 || parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
  try {
    const bytes = Buffer.from(parts[0], "base64url");
    const signature = Buffer.from(parts[1], "base64url");
    if (signature.length !== 64) return null;
    const payload = JSON.parse(bytes.toString("utf8")) as ExternalQrPayload;
    if (payload.v !== 1 || payload.typ !== "xqr" || !payload.ten || !payload.tid || payload.kid !== externalQrKid(payload.ten)) return null;
    const row = await prisma.tenantGateKey.findUnique({ where: { tenantId: signingKeyRowId(payload.ten) } });
    if (!row) return null;
    const signed = Buffer.concat([EXTERNAL_QR_DOMAIN, bytes]);
    const ok = crypto.verify(null, signed, row.publicKey, signature)
      || Boolean(row.previousPublicKey && crypto.verify(null, signed, row.previousPublicKey, signature));
    return ok ? payload : null;
  } catch {
    return null;
  }
}
