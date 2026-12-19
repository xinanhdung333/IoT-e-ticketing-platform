import { Body, Controller, ForbiddenException, Get, Headers, HttpException, Param, Post, UnauthorizedException } from "@nestjs/common";
import { AuthService } from "../security/auth.service";
import { GateDeviceService } from "../services/gate-device.service";
import { PrismaService } from "../services/prisma.service";

@Controller("shows/:showId/gates")
export class OwnerGatesController {
  constructor(private readonly devices: GateDeviceService, private readonly auth: AuthService, private readonly prisma: PrismaService) {}

  @Post("pairing-codes")
  async issuePairingCode(@Param("showId") showId: string, @Body() body: { gate_id?: string; ttl_minutes?: number }, @Headers("authorization") authorization?: string) {
    const ownerId = await this.adminOwnerId(authorization, showId);
    return this.devices.issuePairingCode(ownerId, showId, body.gate_id ?? "", body.ttl_minutes ?? 5);
  }

  @Get()
  async list(@Param("showId") showId: string, @Headers("authorization") authorization?: string) {
    await this.owner(authorization, showId);
    return this.devices.listForShow(showId);
  }

  @Post(":gateId/revoke")
  async revoke(@Param("showId") showId: string, @Param("gateId") gateId: string, @Headers("authorization") authorization?: string) {
    await this.adminOwnerId(authorization, showId);
    return this.devices.revoke(showId, gateId);
  }

  private async adminOwnerId(authorization: string | undefined, showId: string) {
    const session = await this.auth.sessionFromAuthorization(authorization);
    if (!session) throw new UnauthorizedException("Login required");
    if (session.role !== "ADMIN") throw new ForbiddenException("Chỉ quản trị viên mới được thay đổi thiết bị quét");
    const show = await this.prisma.show.findUnique({ where: { id: showId }, select: { ownerId: true } });
    if (!show) throw new HttpException("Show access denied", 403);
    return show.ownerId;
  }

  private async owner(authorization: string | undefined, showId: string) {
    const session = await this.auth.sessionFromAuthorization(authorization);
    if (!session) throw new UnauthorizedException("Login required");
    const show = await this.prisma.show.findUnique({ where: { id: showId }, select: { ownerId: true } });
    if (!show || (session.role !== "ADMIN" && show.ownerId !== session.sub)) throw new HttpException("Show access denied", 403);
    return session;
  }
}
