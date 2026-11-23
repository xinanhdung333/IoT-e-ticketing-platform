import { PrismaService } from "./prisma.service";
export declare const EXTERNAL_QR_DOMAIN: Buffer<ArrayBuffer>;
export type ExternalQrPayload = {
    v: 1;
    typ: "xqr";
    kid: string;
    tid: string;
    ten: string;
    nbf: number;
    exp: number;
    tst?: 1;
};
export declare const signingKeyRowId: (tenantId: string) => string;
export declare const externalQrKid: (tenantId: string) => string;
/** Reads the payload without trusting it, to route a two-part token to the right verifier. */
export declare function peekTokenType(token: string): string | null;
/** Checks only the signature and claims; use-count, revocation and gates are checked against the database. */
export declare function verifyExternalQrSignature(prisma: PrismaService, token: string): Promise<ExternalQrPayload | null>;
export declare const DYNAMIC_STEP_SECONDS = 30;
export type DynamicPassPayload = {
    v: 1;
    typ: "xqd";
    kid: string;
    tid: string;
    ten: string;
    st: number;
    tst?: 1;
};
export declare const currentPassStep: (now?: number) => number;
export declare function verifyDynamicPassSignature(prisma: PrismaService, token: string): Promise<DynamicPassPayload | null>;
