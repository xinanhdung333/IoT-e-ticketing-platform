import { Body, Controller, Delete, Get, Headers, Param, Post, Put, Query } from "@nestjs/common";
import { AccessAdminService } from "../services/access-admin.service";

type Json = Record<string, unknown>;

/** Premium access control (API rental). Reads need qr:read, changes need qr:create. */
@Controller("api/v1/access")
export class AccessController {
  constructor(private readonly access: AccessAdminService) {}

  @Get("zones") async zones(@Headers("x-api-key") k?: string) { return this.access.listZones(await this.access.scope(k, "qr:read")); }
  @Put("zones/:key") async putZone(@Param("key") key: string, @Body() body: Json, @Headers("x-api-key") k?: string) { return this.access.putZone(await this.access.scope(k, "qr:create"), key, body ?? {}); }
  @Delete("zones/:key") async deleteZone(@Param("key") key: string, @Headers("x-api-key") k?: string) { return this.access.deleteZone(await this.access.scope(k, "qr:create"), key); }
  @Post("zones/:key/reset") async resetZone(@Param("key") key: string, @Headers("x-api-key") k?: string) { return this.access.resetZone(await this.access.scope(k, "qr:create"), key); }

  @Get("gates") async gates(@Headers("x-api-key") k?: string) { return this.access.listGates(await this.access.scope(k, "qr:read")); }
  @Put("gates/:gateId") async putGate(@Param("gateId") id: string, @Body() body: Json, @Headers("x-api-key") k?: string) { return this.access.putGate(await this.access.scope(k, "qr:create"), id, body ?? {}); }
  @Delete("gates/:gateId") async deleteGate(@Param("gateId") id: string, @Headers("x-api-key") k?: string) { return this.access.deleteGate(await this.access.scope(k, "qr:create"), id); }

  @Get("policy") async policy(@Headers("x-api-key") k?: string) { return this.access.getPolicy(await this.access.scope(k, "qr:read")); }
  @Put("policy") async putPolicy(@Body() body: Json, @Headers("x-api-key") k?: string) { return this.access.putPolicy(await this.access.scope(k, "qr:create"), body ?? {}); }
  @Post("policy/widget") async widgetLink(@Headers("x-api-key") k?: string) { return this.access.rotateWidget(await this.access.scope(k, "qr:create")); }

  @Get("live") async live(@Query("minutes") minutes: string | undefined, @Headers("x-api-key") k?: string) { return this.access.live(await this.access.scope(k, "qr:read"), Number(minutes) || 60); }
  @Get("events") async events(@Query() query: Json, @Headers("x-api-key") k?: string) { return this.access.events(await this.access.scope(k, "qr:read"), query as never); }

  /** Laptop Gateway (LAN) sync with a ticket:verify key. */
  @Get("gateway/bootstrap") gatewayBootstrap(@Query("since") since: string | undefined, @Headers("x-api-key") k?: string) { return this.access.gatewayBootstrap(k, since); }
  @Post("gateway/events") gatewayEvents(@Body() body: Json, @Headers("x-api-key") k?: string) { return this.access.gatewayEvents(k, body as never); }

  /** Public, read-only: no names, only occupancy and flow. */
  @Get("widget/:token") widget(@Param("token") token: string) { return this.access.widget(token); }
}
