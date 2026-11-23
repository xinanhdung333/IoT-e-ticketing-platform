import { Body, Controller, Get, Headers, HttpException, Param, Post, Query, Req, ServiceUnavailableException } from "@nestjs/common";
import { Request } from "express";
import { Throttle } from "@nestjs/throttler";
import { GateDeviceService } from "../services/gate-device.service";

@Controller("api/v1/gates/devices")
export class GateDevicesController {
  constructor(private readonly devices: GateDeviceService) {}

  @Post("pair")
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  pair(@Body() body: { pairing_code?: string; public_key?: string; firmware_version?: string }) {
    return this.devices.pair(body.pairing_code ?? "", body.public_key ?? "", body.firmware_version);
  }

  @Post(":gateId/heartbeat")
  async heartbeat(@Param("gateId") gateId: string, @Headers("x-gate-token") token: string | undefined, @Headers("x-device-signature") signature: string | undefined, @Headers("x-device-counter") counter: string | undefined, @Headers("x-device-nonce") nonce: string | undefined, @Body() body: { device_time?: string; firmware_version?: string; mode?: string }, @Req() req: Request) {
    await this.verifyProof(req, gateId, token, signature, counter, nonce, body);
    return this.devices.heartbeat(token, gateId, body);
  }

  @Get(":gateId/bootstrap")
  async bootstrap(@Param("gateId") gateId: string, @Headers("x-gate-token") token: string | undefined, @Headers("x-device-signature") signature: string | undefined, @Headers("x-device-counter") counter: string | undefined, @Headers("x-device-nonce") nonce: string | undefined, @Query("since") since: string | undefined, @Req() req: Request) {
    await this.verifyProof(req, gateId, token, signature, counter, nonce, {});
    return this.devices.bootstrap(token, gateId, since);
  }

  @Get(":gateId/tickets")
  async tickets(@Param("gateId") gateId: string, @Headers("x-gate-token") token: string | undefined, @Headers("x-device-signature") signature: string | undefined, @Headers("x-device-counter") counter: string | undefined, @Headers("x-device-nonce") nonce: string | undefined, @Query("since") since: string | undefined, @Req() req: Request) {
    await this.verifyProof(req, gateId, token, signature, counter, nonce, {});
    return this.devices.tickets(token, gateId, since);
  }

  @Post(":gateId/sync")
  async sync(@Param("gateId") gateId: string, @Headers("x-gate-token") token: string | undefined, @Headers("x-device-signature") signature: string | undefined, @Headers("x-device-counter") counter: string | undefined, @Headers("x-device-nonce") nonce: string | undefined, @Body() body: { events?: { event_id: string; tid?: string | null; qr_token?: string | null; used_at: string; result: "ACCEPTED" | "REJECTED"; reason?: string | null }[] }, @Req() req: Request) {
    await this.verifyProof(req, gateId, token, signature, counter, nonce, body);
    return this.devices.sync(token, gateId, body?.events as { event_id: string; tid?: string | null; qr_token?: string | null; used_at: string; result: "ACCEPTED" | "REJECTED"; reason?: string | null }[]);
  }

  @Post(":gateId/verify")
  async verify(@Param("gateId") gateId: string, @Headers("x-gate-token") token: string | undefined, @Headers("x-device-signature") signature: string | undefined, @Headers("x-device-counter") counter: string | undefined, @Headers("x-device-nonce") nonce: string | undefined, @Body() body: { qr_jwt?: string; ticket_code?: string; gate_id: string }, @Req() req: Request) {
    await this.verifyProof(req, gateId, token, signature, counter, nonce, body);
    if (body.gate_id !== gateId) throw new HttpException({ error: "gate_id_mismatch", message: "gate_id must match the assigned device" }, 403);
    const gateToken = body.qr_jwt ?? body.ticket_code ?? "";
    if (this.peekTokenType(gateToken) === "voucher") throw new HttpException({ error: "wrong_ticket_type", message: "Voucher QR codes cannot be used at gate devices" }, 403);
    const ticketServiceUrl = process.env.TICKET_SERVICE_URL ?? "http://localhost:3003";
    let response: Response;
    try {
      response = await fetch(`${ticketServiceUrl}/api/v1/tickets/verify-device`, { method: "POST", headers: { "content-type": "application/json", "x-gate-token": token ?? "" }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    } catch (error) {
      throw new ServiceUnavailableException({ error: "ticket_service_unavailable", message: "Ticket service is unavailable" }, { cause: error instanceof Error ? error : undefined });
    }
    const result = await response.json().catch(() => ({ error: "ticket_service_error" }));
    if (!response.ok) throw new HttpException(result, response.status);
    return result;
  }

  private verifyProof(req: Request, gateId: string, rawToken: string | undefined, signature: string | undefined, counter: string | undefined, nonce: string | undefined, body: unknown) {
    return this.devices.verifyDeviceRequest({ rawToken, gateId, method: req.method, path: req.originalUrl, body, signature, counter, nonce });
  }

  private peekTokenType(token: string) {
    if (token.length > 2048 || token.split(".").length !== 2 || !/^[A-Za-z0-9_-]+$/.test(token.split(".")[0])) return null;
    try { return (JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8")) as { typ?: string }).typ ?? null; } catch { return null; }
  }
}
