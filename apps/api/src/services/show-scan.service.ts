import { ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import crypto from "node:crypto";
import { AuthService } from "../security/auth.service";
import { PrismaService } from "./prisma.service";

export type ScannerPrincipal = { userId: string; showId: string; zone: string | null; deviceId: string; operatorId: string | null; token?: string };

@Injectable()
export class ShowScanService {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService) {}

  async issueAssignment(ownerId: string, showId: string, emailInput: string, zone?: string, ttlHours = 48) {
    if (!Number.isInteger(ttlHours) || ttlHours < 1 || ttlHours > 48) throw new ForbiddenException("Thời hạn tài khoản quét tối đa là 48 giờ");
    const show = await this.prisma.show.findUnique({ where: { id: showId }, select: { id: true, name: true, ownerId: true } });
    if (!show) throw new NotFoundException("Không tìm thấy sự kiện");
    if (show.ownerId !== ownerId) throw new ForbiddenException("Bạn không có quyền quản lý sự kiện này");
    const user = await this.prisma.user.findUnique({ where: { email: emailInput.trim().toLowerCase() }, select: { id: true } });
    if (!user) throw new NotFoundException("Nhân viên cần có tài khoản SmartQR trước khi được cấp quyền quét");
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
    const assignment = await this.prisma.scanAssignment.create({ data: { userId: user.id, showId, ownerId, zone: zone?.trim() || null, tokenHash: this.hash(token), expiresAt } });
    return { id: assignment.id, show_id: showId, show_name: show.name, zone: assignment.zone, expires_at: expiresAt.toISOString(), scan_token_once: token };
  }

  async revokeAssignment(ownerId: string, showId: string, assignmentId: string) {
    const assignment = await this.prisma.scanAssignment.findFirst({ where: { id: assignmentId, showId, ownerId } });
    if (!assignment) throw new NotFoundException("Không tìm thấy quyền quét");
    await this.prisma.scanAssignment.update({ where: { id: assignment.id }, data: { revokedAt: new Date() } });
    return { revoked: true };
  }

  async listAssignments(ownerId: string, showId: string) {
    const show = await this.prisma.show.findUnique({ where: { id: showId }, select: { ownerId: true } });
    if (!show) throw new NotFoundException("Không tìm thấy sự kiện");
    if (show.ownerId !== ownerId) throw new ForbiddenException("Bạn không có quyền quản lý sự kiện này");
    return this.prisma.scanAssignment.findMany({ where: { ownerId, showId }, orderBy: { createdAt: "desc" }, select: { id: true, zone: true, expiresAt: true, revokedAt: true, createdAt: true, user: { select: { email: true, fullName: true } } } });
  }

  async authorize(userToken: string | undefined, scanToken: string | undefined, showId: string): Promise<ScannerPrincipal> {
    const session = await this.auth.sessionFromAuthorization(userToken);
    if (!session) throw new UnauthorizedException("Vui lòng đăng nhập để quét vé");
    const show = await this.prisma.show.findUnique({ where: { id: showId }, select: { id: true, ownerId: true } });
    if (!show) throw new NotFoundException("Không tìm thấy sự kiện");
    if (session.role === "ADMIN" || show.ownerId === session.sub) return { userId: session.sub, showId, zone: null, deviceId: `online-${session.sub}`, operatorId: session.sub };
    if (!scanToken) throw new ForbiddenException("Bạn chưa được cấp quyền quét cho sự kiện này");
    const assignment = await this.prisma.scanAssignment.findUnique({ where: { tokenHash: this.hash(scanToken) } });
    if (!assignment || assignment.userId !== session.sub || assignment.showId !== showId || assignment.revokedAt || assignment.expiresAt <= new Date()) {
      throw new ForbiddenException("Quyền quét không hợp lệ hoặc đã hết hạn");
    }
    return { userId: session.sub, showId, zone: assignment.zone, deviceId: `online-${assignment.id}`, operatorId: session.sub, token: scanToken };
  }

  private hash(value: string) { return crypto.createHash("sha256").update(value).digest("hex"); }
}
