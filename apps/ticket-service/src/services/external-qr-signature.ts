import crypto from "crypto";
import { PrismaService } from "./prisma.service";

// Verify-only copy of apps/qr-service/src/security/qr-signing.ts (the private key never leaves the QR service).
export const EXTERNAL_QR_DOMAIN = Buffer.from("SQR-EXT-v1|");
const KEY_VERSION = 1;

export type ExternalQrPayload = { v: 1; typ: "xqr"; kid: string; tid: string; ten: string; nbf: number; exp: number; tst?: 1 };

export const signingKeyRowId = (tenantId: string) => `ed25519:${tenantId}`;
export const externalQrKid = (tenantId: string) => `xqr-${tenantId}-${KEY_VERSION}`;

/** Reads the payload without trusting it, to route a two-part token to the right verifier. */
export function peekTokenType(token: string): string | null {
  try { return (JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8")) as { typ?: string }).typ ?? null; } catch { return null; }
}

/** Checks only the signature and claims; use-count, revocation and gates are checked against the database. */
export async function verifyExternalQrSignature(prisma: PrismaService, token: string): Promise<ExternalQrPayload | null> {
  return verifyTenantSigned<ExternalQrPayload>(prisma, token, "xqr");
}

// Smart Pass rotating code: {pass jti, 30-second step} signed by the same tenant key.
export const DYNAMIC_STEP_SECONDS = 30;
export type DynamicPassPayload = { v: 1; typ: "xqd"; kid: string; tid: string; ten: string; st: number; tst?: 1 };
export const currentPassStep = (now = Date.now()) => Math.floor(now / 1000 / DYNAMIC_STEP_SECONDS);

export async function verifyDynamicPassSignature(prisma: PrismaService, token: string): Promise<DynamicPassPayload | null> {
  const payload = await verifyTenantSigned<DynamicPassPayload>(prisma, token, "xqd");
  return payload && Number.isInteger(payload.st) ? payload : null;
}

async function verifyTenantSigned<T extends { v: number; typ: string; kid: string; tid: string; ten: string }>(prisma: PrismaService, token: string, typ: string): Promise<T | null> {
  const parts = token.split(".");
  if (token.length > 512 || parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
  try {
    const bytes = Buffer.from(parts[0], "base64url");
    const signature = Buffer.from(parts[1], "base64url");
    if (signature.length !== 64) return null;
    const payload = JSON.parse(bytes.toString("utf8")) as T;
    if (payload.v !== 1 || payload.typ !== typ || !payload.ten || !payload.tid || payload.kid !== externalQrKid(payload.ten)) return null;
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
