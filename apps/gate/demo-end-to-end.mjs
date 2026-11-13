import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LocalGate } from "./gate.mjs";

const dataPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "demo-data", "seed.json");
if (!fs.existsSync(dataPath)) throw new Error("Run seed-demo.mjs first");
const seed = JSON.parse(fs.readFileSync(dataPath, "utf8"));
const outputDir = path.dirname(dataPath);

async function api(url, { method = "GET", headers = {}, body } = {}) {
  const response = await fetch(url, { method, headers: { "content-type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${url}: HTTP ${response.status} ${JSON.stringify(result)}`);
  return result;
}

function step(number, title, result) { console.log(`${number}. ${title}\n   ${JSON.stringify(result)}`); }

async function main() {
  const [ticketOnline, ticketOffline] = seed.tickets;
  const gateAInfo = seed.gates[0];
  const gateBInfo = seed.gates[1];
  const verifyUrl = `${seed.api_url}/api/v1/gates/devices/${gateAInfo.gate_id}/verify`;
  const online = await api(verifyUrl, { method: "POST", headers: { "x-gate-token": gateAInfo.device_token }, body: { qr_jwt: ticketOnline.qr, gate_id: gateAInfo.gate_id } });
  assert.equal(online.valid, true);
  step(1, "Create and approve show; seed generated its unique Ed25519 key", { show_id: seed.show_id, kid: seed.kid });
  const bootstrap = async gate => api(`${seed.api_url}/api/v1/gates/devices/${gate.gate_id}/bootstrap`, { headers: { "x-gate-token": gate.device_token } });
  const dataA = await bootstrap(gateAInfo);
  const dataB = await bootstrap(gateBInfo);
  const gateA = new LocalGate(path.join(outputDir, "gate-a.sqlite"), { gateId: gateAInfo.gate_id, showId: seed.show_id });
  const gateB = new LocalGate(path.join(outputDir, "gate-b.sqlite"), { gateId: gateBInfo.gate_id, showId: seed.show_id });
  try {
    gateA.provision(dataA); gateB.provision(dataB);
    step(2, "Assign gate devices and load each show's public keyring", { gates: [gateAInfo.gate_id, gateBInfo.gate_id], private_key_loaded: false });
    step(3, "Issue three PII-free QR tickets from an already paid demo order", { order_id: seed.order_id, ticket_count: seed.tickets.length, qr_length: ticketOnline.qr.length });
    step(4, "Online scan admits the first ticket", online);
    const replay = await api(verifyUrl, { method: "POST", headers: { "x-gate-token": gateAInfo.device_token }, body: { qr_jwt: ticketOnline.qr, gate_id: gateAInfo.gate_id } });
    assert.equal(replay.valid, false);
    step(5, "Online replay is rejected", replay);
    const [payload, signature] = ticketOffline.qr.split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url")), tier: "vip" })).toString("base64url");
    const forged = await api(verifyUrl, { method: "POST", headers: { "x-gate-token": gateAInfo.device_token }, body: { qr_jwt: `${forgedPayload}.${signature}`, gate_id: gateAInfo.gate_id } });
    assert.equal(forged.valid, false);
    step(6, "Tampered ticket payload is rejected", forged);
    const scanA = gateA.scan(ticketOffline.qr);
    const replayOffline = gateA.scan(ticketOffline.qr);
    const scanB = gateB.scan(ticketOffline.qr);
    assert.equal(scanA.valid, true); assert.equal(replayOffline.reason, "already_used"); assert.equal(scanB.valid, true);
    const sync = async (gate, info) => {
      const events = gate.pendingSync();
      const result = await api(`${seed.api_url}/api/v1/gates/devices/${info.gate_id}/sync`, { method: "POST", headers: { "x-gate-token": info.device_token }, body: { events } });
      gate.acceptSync(result.processed_event_ids);
      return result;
    };
    const syncA = await sync(gateA, gateAInfo);
    const syncB = await sync(gateB, gateBInfo);
    assert.equal(syncA.accepted.includes(ticketOffline.tid), true);
    assert.ok(syncB.conflicts.some(item => item.tid === ticketOffline.tid));
    step(7, "Offline scan works; local replay is blocked; after both gates sync server flags duplicate tid", { gate_a: scanA, same_gate_replay: replayOffline, gate_b: scanB, server_conflict: syncB.conflicts });
  } finally { gateA.close(); gateB.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
