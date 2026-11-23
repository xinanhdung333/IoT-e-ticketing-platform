"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.currentPassStep = exports.DYNAMIC_STEP_SECONDS = exports.externalQrKid = exports.signingKeyRowId = exports.EXTERNAL_QR_DOMAIN = void 0;
exports.peekTokenType = peekTokenType;
exports.verifyExternalQrSignature = verifyExternalQrSignature;
exports.verifyDynamicPassSignature = verifyDynamicPassSignature;
const crypto_1 = __importDefault(require("crypto"));
// Verify-only copy of apps/qr-service/src/security/qr-signing.ts (the private key never leaves the QR service).
exports.EXTERNAL_QR_DOMAIN = Buffer.from("SQR-EXT-v1|");
const KEY_VERSION = 1;
const signingKeyRowId = (tenantId) => `ed25519:${tenantId}`;
exports.signingKeyRowId = signingKeyRowId;
const externalQrKid = (tenantId) => `xqr-${tenantId}-${KEY_VERSION}`;
exports.externalQrKid = externalQrKid;
/** Reads the payload without trusting it, to route a two-part token to the right verifier. */
function peekTokenType(token) {
    try {
        return JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8")).typ ?? null;
    }
    catch {
        return null;
    }
}
/** Checks only the signature and claims; use-count, revocation and gates are checked against the database. */
async function verifyExternalQrSignature(prisma, token) {
    return verifyTenantSigned(prisma, token, "xqr");
}
// Smart Pass rotating code: {pass jti, 30-second step} signed by the same tenant key.
exports.DYNAMIC_STEP_SECONDS = 30;
const currentPassStep = (now = Date.now()) => Math.floor(now / 1000 / exports.DYNAMIC_STEP_SECONDS);
exports.currentPassStep = currentPassStep;
async function verifyDynamicPassSignature(prisma, token) {
    const payload = await verifyTenantSigned(prisma, token, "xqd");
    return payload && Number.isInteger(payload.st) ? payload : null;
}
async function verifyTenantSigned(prisma, token, typ) {
    const parts = token.split(".");
    if (token.length > 512 || parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part)))
        return null;
    try {
        const bytes = Buffer.from(parts[0], "base64url");
        const signature = Buffer.from(parts[1], "base64url");
        if (signature.length !== 64)
            return null;
        const payload = JSON.parse(bytes.toString("utf8"));
        if (payload.v !== 1 || payload.typ !== typ || !payload.ten || !payload.tid || payload.kid !== (0, exports.externalQrKid)(payload.ten))
            return null;
        const row = await prisma.tenantGateKey.findUnique({ where: { tenantId: (0, exports.signingKeyRowId)(payload.ten) } });
        if (!row)
            return null;
        const signed = Buffer.concat([exports.EXTERNAL_QR_DOMAIN, bytes]);
        const ok = crypto_1.default.verify(null, signed, row.publicKey, signature)
            || Boolean(row.previousPublicKey && crypto_1.default.verify(null, signed, row.previousPublicKey, signature));
        return ok ? payload : null;
    }
    catch {
        return null;
    }
}
