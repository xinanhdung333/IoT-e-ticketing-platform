import { Body, Controller, ForbiddenException, Headers, HttpException, Param, Post, ServiceUnavailableException, UnauthorizedException, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { AuthService } from "../security/auth.service";
import { PrismaService } from "../services/prisma.service";
import { ShowScanService } from "../services/show-scan.service";

@Controller("shows/:showId/scanner")
export class ShowScansController {
  constructor(private readonly scans: ShowScanService, private readonly auth: AuthService, private readonly prisma: PrismaService) {}

  @Post("session")
  async session(@Param("showId") showId: string, @Headers("authorization") authorization: string | undefined, @Headers("x-scan-token") scanToken: string | undefined) {
    const principal = await this.scans.authorize(authorization, scanToken, showId);
    const show = await this.prisma.show.findUniqueOrThrow({ where: { id: showId }, select: { id: true, name: true, location: true, startAt: true, endAt: true } });
    return { show: { id: show.id, name: show.name, location: show.location, start_at: show.startAt.toISOString(), end_at: show.endAt.toISOString() }, zone: principal.zone, operator_id: principal.operatorId };
  }

  @Post("assignments")
  async assign(@Param("showId") showId: string, @Body() body: { email?: string; zone?: string; ttl_hours?: number }, @Headers("authorization") authorization?: string) {
    const ownerId = await this.adminOwnerId(authorization, showId);
    if (!body.email) throw new HttpException("Email nhân viên là bắt buộc", 400);
    return this.scans.issueAssignment(ownerId, showId, body.email, body.zone, body.ttl_hours);
  }

  @Post("assignments/list")
  async listAssignments(@Param("showId") showId: string, @Headers("authorization") authorization?: string) {
    const session = await this.ownerSession(authorization, showId);
    return this.scans.listAssignments(session.sub, showId);
  }

  @Post("assignments/:assignmentId/revoke")
  async revoke(@Param("showId") showId: string, @Param("assignmentId") assignmentId: string, @Headers("authorization") authorization?: string) {
    const ownerId = await this.adminOwnerId(authorization, showId);
    return this.scans.revokeAssignment(ownerId, showId, assignmentId);
  }


  @Post("check")
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: Number(process.env.SHOW_SCAN_RATE_LIMIT ?? 30), ttl: 60_000 } })
  check(@Param("showId") showId: string, @Body() body: { qr_jwt?: string; ticket_code?: string; gate_id?: string }, @Headers("authorization") authorization: string | undefined, @Headers("x-scan-token") scanToken: string | undefined) {
    return this.scan(showId, body, authorization, scanToken, "check");
  }

  @Post("consume")
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: Number(process.env.SHOW_SCAN_RATE_LIMIT ?? 30), ttl: 60_000 } })
  consume(@Param("showId") showId: string, @Body() body: { qr_jwt?: string; ticket_code?: string; gate_id?: string }, @Headers("authorization") authorization: string | undefined, @Headers("x-scan-token") scanToken: string | undefined) {
    return this.scan(showId, body, authorization, scanToken, "consume");
  }

  private async scan(showId: string, body: { qr_jwt?: string; ticket_code?: string; gate_id?: string }, authorization: string | undefined, scanToken: string | undefined, mode: "check" | "consume") {
    const started = Date.now();
    const principal = await this.scans.authorize(authorization, scanToken, showId);
    if (!process.env.SCANNER_INTERNAL_SECRET || process.env.SCANNER_INTERNAL_SECRET.length < 32) throw new ServiceUnavailableException({ error: "scanner_not_configured", message: "Quét online chưa được cấu hình an toàn trên máy chủ" });
    const token = body.qr_jwt ?? body.ticket_code ?? "";
    if (!token.trim()) throw new HttpException("Thiếu mã vé", 400);
    const gateId = (principal.zone ?? body.gate_id ?? "online").trim().slice(0, 64);
    const ticketServiceUrl = process.env.TICKET_SERVICE_URL ?? "http://localhost:3003";
    let response: Response;
    try {
      response = await fetch(`${ticketServiceUrl}/api/v1/tickets/verify`, {
        method: "POST", headers: { "content-type": "application/json", ...(process.env.SCANNER_INTERNAL_API_KEY ? { "x-api-key": process.env.SCANNER_INTERNAL_API_KEY } : {}), "x-internal-scan-secret": process.env.SCANNER_INTERNAL_SECRET ?? "" },
        body: JSON.stringify({ qr_jwt: token, gate_id: gateId, mode }), signal: AbortSignal.timeout(5000)
      });
    } catch (error) {
      throw new ServiceUnavailableException({ error: "ticket_service_unavailable", message: "Mất kết nối máy chủ, chưa thể xác nhận vé" }, { cause: error instanceof Error ? error : undefined });
    }
    const result = await response.json().catch(() => ({ valid: false, reason: "ticket_service_error" })) as { valid?: boolean; code?: string; reason?: string; ticket_id?: string; show_id?: string; tier?: string; mode?: string };
    if (!response.ok) throw new HttpException(result, response.status);
    const wrongShow = Boolean(result.show_id && result.show_id !== showId);
    const finalResult = wrongShow ? { valid: false, code: "WRONG_EVENT", reason: "Vé thuộc sự kiện khác", show_id: result.show_id } : result;
    const tid = result.ticket_id ? (await this.prisma.ticket.findUnique({ where: { id: result.ticket_id }, select: { jti: true } }))?.jti : this.extractTid(token);
    await this.prisma.ticketScanLog.create({ data: {
      tid: tid ?? "unknown", showId, gateId: `${gateId}:${principal.deviceId}`, deviceId: principal.deviceId, operatorId: principal.operatorId, channel: "online_page", lane: principal.zone,
      scannedAt: new Date(), result: mode === "check" ? (finalResult.valid ? "checked" : "rejected") : (finalResult.valid ? "accepted" : "rejected"), reason: finalResult.reason ?? (finalResult.valid ? mode : finalResult.code), latencyMs: Date.now() - started
    } });
    return { ...finalResult, mode, zone: principal.zone, latency_ms: Date.now() - started };
  }

  private extractTid(token: string) {
    try {
      const part = token.split(".")[0];
      if (token.split(".").length === 2 && token.length <= 512) return (JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { tid?: string }).tid;
      if (token.split(".").length === 3) return (JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as { jti?: string }).jti;
    } catch { /* Malformed tokens are logged with an unknown ticket id. */ }
    return undefined;
  }

  private async ownerSession(authorization: string | undefined, showId: string) {
    const session = await this.auth.sessionFromAuthorization(authorization);
    if (!session) throw new UnauthorizedException("Login required");
    const show = await this.prisma.show.findUnique({ where: { id: showId }, select: { ownerId: true } });
    if (!show || (session.role !== "ADMIN" && show.ownerId !== session.sub)) throw new HttpException("Bạn không có quyền quản lý máy quét cho sự kiện này", 403);
    return session;
  }

  private async adminOwnerId(authorization: string | undefined, showId: string) {
    const session = await this.auth.sessionFromAuthorization(authorization);
    if (!session) throw new UnauthorizedException("Login required");
    if (session.role !== "ADMIN") throw new ForbiddenException("Chỉ quản trị viên mới được thay đổi quyền quét");
    const show = await this.prisma.show.findUnique({ where: { id: showId }, select: { ownerId: true } });
    if (!show) throw new HttpException("Show not found", 404);
    return show.ownerId;
  }
}
