# Show tickets: Ed25519 signing (phase 1)

## Architecture and flow

This feature stays inside the existing NestJS + Prisma services. Node's built-in `crypto` Ed25519 and AES-256-GCM are used; there is no Python runtime or custom crypto implementation. `ShowTicketSignerService` isolates signing so it can later be replaced with a KMS/HSM adapter.

```mermaid
flowchart LR
  O[Organizer creates show] --> D[DRAFT: hidden from public sales]
  D --> A[Super Admin approves]
  A --> K[Generate per-show Ed25519 key pair]
  K --> P[Persist public key and AES-GCM encrypted private key]
  P --> B[Buyer places order]
  B --> Pay[Payment confirmed]
  Pay --> S[Create ticket payload and sign]
  S --> T[Persist ticket and deliver QR]
  T --> G[Gate API verifies signature, show, time, revocation]
  G --> U[Atomic ticket use update]
```

New shows start as `DRAFT`. An admin changes status to `ACTIVE` via `PATCH /admin/shows/:id/status`; this creates the first `evt-<showId>-<version>` key if one does not exist. Public show lookup and purchase reject draft shows. The `GET /admin/shows/:id/gate-key` endpoint returns only the active public key and kid for gate provisioning. Organizer endpoints never return signing keys.

Tickets issued for approved shows contain compact JSON `{v,kid,tid,eid,tier,nbf,exp}` signed over the exact JSON bytes with domain prefix `TICKET-v1|`. `tid` is 16 cryptographically random bytes encoded base64url. The QR is `<base64url(payload)>.<base64url(signature)>`; buyer PII stays in the order tables. Legacy JWT tickets remain verifiable while previously created shows/orders are migrated.

At scan time the ticket service bounds the token length and shape, reads only `kid` to find a key, verifies Ed25519 over the received bytes, then checks event scope, time (300 second skew), revocation, and atomically marks the ticket used. It records accepted and rejected scans in `ticket_scan_logs`. Retired keys remain usable for older ticket verification; a `REVOKED` key is rejected.

## Secrets and database

Set `TICKET_MASTER_KEY` to a base64 encoded random 32-byte value in a secret manager or environment. Example generation: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Never commit the generated value. AES-GCM uses a random 12-byte nonce and the show ID as associated data. Missing or malformed keys disable key creation/signing. Back up and rotate the master key through an explicit re-encryption procedure; changing it directly makes stored signing keys unreadable.

Apply the database migration and regenerate Prisma before deploying:

```powershell
npm run db:generate -w @smartqr/database
npm run db:migrate:deploy -w @smartqr/database
```

Existing shows in the database keep their current status and legacy QR verifier. New shows follow the approval flow. Existing active shows do not automatically get a signing key; an administrator can transition them through the approval/status endpoint after setting the master key.

## Gate devices, offline checks, and key lifecycle

* `apps/gate/gate.mjs` is the local Node gate runtime. SQLite uses WAL, FULL synchronous writes, and `BEGIN IMMEDIATE` for replay claims. It stores public keys, revocations, accepted/denied scan logs and retry queue; it stops scans after the assigned offline interval and uses a server-time anchor for ticket validity.
* Admin gate assignment: `POST /admin/shows/:id/gates` returns a one-time random device token and public keyring. Only its SHA-256 hash is stored. Bootstrap uses `GET /api/v1/gates/devices/:gateId/bootstrap`; sync uses `POST /api/v1/gates/devices/:gateId/sync`; revoke uses `POST /admin/shows/:showId/gates/:gateId/revoke`. Admins can list devices at `GET /admin/shows/:id/gates`.
* Sync rechecks each accepted QR signature and show scope, atomically updates ticket usage, and stores all reported attempts in `gate_scan_audits`. If disconnected gates accepted the same tid, server sync marks the records `CONFLICT`; inspect via `GET /admin/shows/:id/gate-conflicts`. Disconnected gates cannot prevent cross-device duplicates before sync.
* `POST /admin/shows/:id/signing-key/rotate` retires the old key and retains its public key for existing tickets. For compromise, `POST /admin/shows/:id/signing-key/compromise` revokes active and retired keys; `POST /admin/shows/:id/tickets/reissue` revokes old tids and reissues unused tickets under the replacement key. Already-used tickets remain revoked. Offline gates receive updates after reconnect; the offline interval bounds this exposure.
* `POST /admin/shows/:id/signing-key/finalize` destroys encrypted private-key material after show end, ticket QR expiration plus clock skew, and a later sync from all active gates. Public keys remain for historical verification.
* The current show catalog has one price and uses tier `general`; the signed payload and ticket record already carry `tier` for a later tier catalog.
* A screenshot of an unused valid QR can still be presented. Online atomic use limits it to one accepted scan. Separate disconnected gates can accept it independently until reconciliation.

## Seed and 7-step demo

Set `TICKET_MASTER_KEY` in `.env`, apply migrations, and start the API plus ticket-service. Then run:

```powershell
npm run seed:show-gate-demo
npm run demo:show-gate
```

The seed creates an approved show, a paid order with signed QR tickets, two gate devices, and a show-scoped scanner key. Tokens and QR samples go to ignored `apps/gate/demo-data/seed.json`. The end-to-end scenario covers approval/key generation, gate assignment, ticket issuance, online acceptance, replay rejection, forged QR rejection, then two offline gates scanning one ticket and server conflict detection. For a SQLite-only rehearsal without PostgreSQL, run `npm run demo:show-gate:local`.

For a standalone gate, copy [gate-config.example.json](../apps/gate/gate-config.example.json) to ignored `gate-config.json`, fill in the one-time device token and show/gate IDs, then run `node apps/gate/gate.mjs bootstrap --config=apps/gate/gate-config.json`. Pipe a QR into `node apps/gate/gate.mjs scan --config=...`; reconnect with `node apps/gate/gate.mjs sync --config=...`.

## Verification

Run the builds and security suites:

```powershell
npm run build -w @smartqr/api
npm run build -w @smartqr/ticket-service
npm run test:security
```

The suites cover signing, tampering, wrong key/show, time and revocation checks, AES-GCM associated-data mismatch, concurrent online and SQLite replay, key rotation, offline limits, and two-gate sync conflicts. The broader API integration suite requires migrated PostgreSQL and Redis.
