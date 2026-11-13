import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LocalGate } from "./gate.mjs";

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "smartqr-seven-step-demo-"));
const showId = `demo-show-${crypto.randomBytes(4).toString("hex")}`;
const keyPair = crypto.generateKeyPairSync("ed25519");
const publicKey = keyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
const kid = `evt-${showId}-1`;
const now = Math.floor(Date.now() / 1000);
const payload = Buffer.from(JSON.stringify({ v: 1, kid, tid: crypto.randomBytes(16).toString("base64url"), eid: showId, tier: "general", nbf: now, exp: now + 3600 }));
const signature = crypto.sign(null, Buffer.concat([Buffer.from("TICKET-v1|"), payload]), keyPair.privateKey);
const qr = `${payload.toString("base64url")}.${signature.toString("base64url")}`;
const bootstrap = gateId => ({ gate_id: gateId, show_id: showId, max_offline_minutes: 30, server_time: new Date().toISOString(), keyring: [{ kid, publicKey, status: "ACTIVE" }], revoked: [] });
const gateA = new LocalGate(path.join(workDir, "gate-a.sqlite"), { gateId: "gate-a", showId });
const gateB = new LocalGate(path.join(workDir, "gate-b.sqlite"), { gateId: "gate-b", showId });
const step = (title, details) => process.stdout.write(`${title}\n${JSON.stringify(details)}\n\n`);

try {
  step("1. Seed and approve a demo show; generate its Ed25519 keypair", { show_id: showId, kid, private_key_persisted: false });
  gateA.provision(bootstrap("gate-a"));
  gateB.provision(bootstrap("gate-b"));
  step("2. Assign gates and provision public keys only", { gates: ["gate-a", "gate-b"], public_key_provisioned: true });
  step("3. Issue a PII-free signed ticket QR", { tid: JSON.parse(payload).tid, qr_length: qr.length, qr });
  step("4. Gate A scans while offline", gateA.scan(qr));
  step("5. The same gate blocks a replay locally", gateA.scan(qr));
  const [part, sig] = qr.split(".");
  const changed = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(part, "base64url")), tier: "vip" })).toString("base64url");
  step("6. A forged payload is rejected", gateA.scan(`${changed}.${sig}`));
  step("7. A second offline gate may accept it; sync reconciliation flags the duplicate", gateB.scan(qr));
  const synced = [...gateA.pendingSync().filter(event => event.result === "ACCEPTED").map(event => ({ gate_id: "gate-a", tid: event.tid })), ...gateB.pendingSync().filter(event => event.result === "ACCEPTED").map(event => ({ gate_id: "gate-b", tid: event.tid }))];
  const scannedGates = [...new Set(synced.map(event => event.gate_id))];
  step("Server reconciliation result (same grouping used by gate sync API)", scannedGates.length > 1 ? { tid: JSON.parse(payload).tid, duplicate_offline_scan: true, gates: scannedGates } : { duplicate_offline_scan: false });
} finally {
  gateA.close(); gateB.close();
  fs.rmSync(workDir, { recursive: true, force: true });
}
