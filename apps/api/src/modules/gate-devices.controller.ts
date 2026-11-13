import { Body, Controller, Get, Headers, HttpException, Param, Post, Query, ServiceUnavailableException } from "@nestjs/common";
import { GateDeviceService } from "../services/gate-device.service";

@Controller("api/v1/gates/devices")
export class GateDevicesController {
  constructor(private readonly devices: GateDeviceService) {}

  @Get(":gateId/bootstrap")
  bootstrap(@Param("gateId") gateId: string, @Headers("x-gate-token") token?: string, @Query("since") since?: string) {
    return this.devices.bootstrap(token, gateId, since);
  }

  @Get(":gateId/tickets")
  tickets(@Param("gateId") gateId: string, @Headers("x-gate-token") token?: string, @Query("since") since?: string) {
    return this.devices.tickets(token, gateId, since);
  }

  @Post(":gateId/sync")
  sync(@Param("gateId") gateId: string, @Headers("x-gate-token") token: string | undefined, @Body() body: { events?: { event_id: string; tid?: string | null; qr_token?: string | null; used_at: string; result: "ACCEPTED" | "REJECTED"; reason?: string | null }[] }) {
    return this.devices.sync(token, gateId, body?.events as { event_id: string; tid?: string | null; qr_token?: string | null; used_at: string; result: "ACCEPTED" | "REJECTED"; reason?: string | null }[]);
  }

  @Post(":gateId/verify")
  async verify(@Param("gateId") gateId: string, @Headers("x-gate-token") token: string | undefined, @Body() body: { qr_jwt?: string; ticket_code?: string; gate_id: string }) {
    if (body.gate_id !== gateId) throw new HttpException({ error: "gate_id_mismatch", message: "gate_id must match the assigned device" }, 403);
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
}
