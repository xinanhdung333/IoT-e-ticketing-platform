import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req, Res, UnauthorizedException } from "@nestjs/common";
import { Request, Response } from "express";
import { BuyTicketDto, ShowDto, UpdateShowBannerDto } from "../dto";
import { PasswordDto } from "../settings-payment.dto";
import { AuthService } from "../security/auth.service";
import { ActivityLogService } from "../services/activity-log.service";
import { PlatformService } from "../services/platform.service";
import { Throttle } from "@nestjs/throttler";

@Controller()
export class ShowsController {
  constructor(private readonly platform: PlatformService, private readonly auth: AuthService, private readonly activity: ActivityLogService) {}

  @Post("shows")
  async create(@Body() dto: ShowDto, @Headers("authorization") authorization: string | undefined, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const session = await this.allowCustomerOnly(authorization, res);
    if (!session) return;
    const result = await this.platform.createShow(dto, session.sub);
    await this.activity.record({
      session,
      action: "CREATE_SHOW",
      targetType: "Show",
      targetId: result.show_id,
      metadata: { name: dto.name, location: dto.location, ticket_price: dto.ticket_price, total_tickets: dto.total_tickets },
      req
    });
    return result;
  }

  @Patch("shows/:id/banner")
  async updateBanner(@Param("id") id: string, @Body() dto: UpdateShowBannerDto, @Headers("authorization") authorization: string | undefined, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const session = await this.allowCustomerOnly(authorization, res);
    if (!session) return;
    const result = await this.platform.updateShowBanner(id, session.sub, dto.banner);
    await this.activity.record({ session, action: "UPDATE_SHOW_BANNER", targetType: "Show", targetId: id, metadata: {}, req });
    return result;
  }

  @Patch("shows/:id/end")
  async end(@Param("id") id: string, @Headers("authorization") authorization: string | undefined, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const session = await this.allowCustomerOnly(authorization, res);
    if (!session) return;
    const result = await this.platform.endShow(id, session.sub);
    await this.activity.record({ session, action: "END_SHOW", targetType: "Show", targetId: id, metadata: { status: result?.status }, req });
    return result;
  }

  @Post("shows/:showId/orders/:orderId/tickets/reveal")
  async revealTickets(@Param("showId") showId: string, @Param("orderId") orderId: string, @Body() dto: PasswordDto, @Headers("authorization") authorization: string | undefined, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const session = await this.allowCustomerOnly(authorization, res);
    if (!session) return;
    const result = await this.platform.revealShowTickets(session.sub, showId, orderId, dto.password);
    await this.activity.record({ session, action: "REVEAL_SHOW_TICKETS", targetType: "TicketOrder", targetId: orderId, metadata: { show_id: showId }, req });
    return result;
  }

  @Get("e/:slug")
  show(@Param("slug") slug: string) {
    return this.platform.getShow(slug);
  }

  @Get("e/orders/:orderId/free-ticket")
  freeTicketOrder(@Param("orderId") orderId: string, @Query("expires") expires: string, @Query("signature") signature: string) {
    return this.platform.getPublicFreeTicketOrder(orderId, expires, signature);
  }

  @Post("e/orders/:orderId/recover")
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  recover(@Param("orderId") orderId: string, @Body() body: { email?: string }) {
    return this.platform.resendTicketAccess(orderId, typeof body.email === "string" ? body.email : "");
  }

  @Post("e/:slug/buy")
  @Throttle({ default: { limit: Number(process.env.PUBLIC_TICKET_RATE_LIMIT ?? 10), ttl: 60_000 } })
  buy(@Param("slug") slug: string, @Body() dto: BuyTicketDto) {
    return this.platform.buyTickets(slug, dto);
  }

  private async allowCustomerOnly(authorization: string | undefined, res: Response) {
    const session = await this.auth.sessionFromAuthorization(authorization);
    if (!session) {
      throw new UnauthorizedException("Login required");
    }
    if (session.role === "ADMIN") {
      res.status(204).send();
      return null;
    }
    return session;
  }
}
