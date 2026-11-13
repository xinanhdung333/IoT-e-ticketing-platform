import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import crypto from "node:crypto";
import { PrismaService } from "./prisma.service";

type Payload = { v: 1; kid: string; tid: string; eid: string; tier: string; nbf: number; exp: number };
export type SignedTicket = { token: string; tid: string; kid: string; nbf: Date; exp: Date };

export abstract class Signer {
  abstract createShowKey(showId: string): Promise<{ kid: string; publicKey: string }>;
  abstract sign(showId: string, tier?: string): Promise<SignedTicket | null>;
}

@Injectable()
export class ShowTicketSignerService extends Signer {
  private masterKey() {
    const raw = process.env.TICKET_MASTER_KEY;
    if (!raw) throw new ServiceUnavailableException("Ticket signing is not configured");
    const key = Buffer.from(raw, "base64");
    if (key.length !== 32) throw new ServiceUnavailableException("TICKET_MASTER_KEY must be a base64 encoded 32-byte key");
    return key;
  }

  async createShowKey(showId: string) {
    const prisma = this.prisma;
    const version = (await prisma.showSigningKey.aggregate({ where: { showId }, _max: { version: true } }))._max.version ?? 0;
    const next = version + 1;
    const kid = `evt-${showId}-${next}`;
    const pair = crypto.generateKeyPairSync("ed25519");
    const privateDer = pair.privateKey.export({ type: "pkcs8", format: "der" }) as Buffer;
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.masterKey(), nonce);
    cipher.setAAD(Buffer.from(showId));
    const encrypted = Buffer.concat([cipher.update(privateDer), cipher.final(), cipher.getAuthTag()]);
    privateDer.fill(0);
    await prisma.showSigningKey.create({ data: {
      showId, kid, version: next,
      publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
      privateKeyEnc: encrypted.toString("base64"), nonce: nonce.toString("base64")
    } });
    return { kid, publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString() };
  }

  async sign(showId: string, tier = "general"): Promise<SignedTicket | null> {
    const prisma = this.prisma;
    const show = await prisma.show.findUniqueOrThrow({ where: { id: showId }, select: { startAt: true, endAt: true, status: true } });
    if (show.status !== "ACTIVE") throw new ServiceUnavailableException("Show is not active for ticket signing");
    const key = await prisma.showSigningKey.findFirst({ where: { showId, status: "ACTIVE" }, orderBy: { version: "desc" } });
    if (!key) return null; // Legacy shows remain verifiable during migration.
    const combined = Buffer.from(key.privateKeyEnc, "base64");
    const nonce = Buffer.from(key.nonce, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", this.masterKey(), nonce);
    decipher.setAAD(Buffer.from(showId));
    decipher.setAuthTag(combined.subarray(combined.length - 16));
    const privateDer = Buffer.concat([decipher.update(combined.subarray(0, -16)), decipher.final()]);
    const privateKey = crypto.createPrivateKey({ key: privateDer, format: "der", type: "pkcs8" });
    privateDer.fill(0);
    const nbf = Math.floor(Date.now() / 1000);
    const expiry = show.endAt ?? show.startAt;
    const payload: Payload = { v: 1, kid: key.kid, tid: crypto.randomBytes(16).toString("base64url"), eid: showId, tier, nbf, exp: Math.floor((expiry.getTime() + 86400000) / 1000) };
    const bytes = Buffer.from(JSON.stringify(payload));
    const sig = crypto.sign(null, Buffer.concat([Buffer.from("TICKET-v1|"), bytes]), privateKey);
    const token = `${bytes.toString("base64url")}.${sig.toString("base64url")}`;
    if (token.length > 512) throw new Error("Signed ticket QR exceeded 512 characters");
    return { token, tid: payload.tid, kid: payload.kid, nbf: new Date(nbf * 1000), exp: new Date(payload.exp * 1000) };
  }

  constructor(private readonly prisma: PrismaService) { super(); }
}
