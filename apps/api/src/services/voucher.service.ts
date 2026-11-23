import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from "@nestjs/common";
import { Prisma, VoucherCampaign } from "@prisma/client";
import crypto from "node:crypto";
import { computeDiscount, normalizeVoucherEmail, normalizeVoucherPhone, validateVoucherCampaign } from "@smartqr/event-time-validation";
import { AuthService } from "../security/auth.service";
import { PrismaService } from "./prisma.service";
import { MailService } from "./mail.service";

type Session = { sub: string; role: string; email: string };
type CampaignDraft = Record<string, unknown> & { stores?: Array<{ name?: string; address?: string }> };
type VoucherClaims = { v: 1; typ: "voucher"; kid: string; tid: string; cid: string; nbf: number; exp: number };
const HOLD_MINUTES = Math.max(1, Math.min(30, Number(process.env.VOUCHER_HOLD_MINUTES ?? 10)));
const WEB_ORIGIN = (process.env.WEB_ORIGIN ?? "http://localhost:3000").replace(/\/$/, "");

function signingMasterKey() {
  const raw = process.env.TICKET_MASTER_KEY;
  if (!raw) throw new ServiceUnavailableException("Chưa cấu hình khóa an toàn để phát hành voucher.");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new ServiceUnavailableException("Khóa ký voucher chưa được cấu hình đúng.");
  return key;
}

function signVoucherToken(payload: VoucherClaims, privateKey: crypto.KeyObject) {
  const bytes = Buffer.from(JSON.stringify(payload));
  const signature = crypto.sign(null, Buffer.concat([Buffer.from("VOUCHER-v1|"), bytes]), privateKey);
  return `${bytes.toString("base64url")}.${signature.toString("base64url")}`;
}

function parseVoucherToken(token: string) {
  try {
    const pieces = token.split(".");
    if (pieces.length !== 2 || token.length > 2048 || pieces.some(piece => !/^[A-Za-z0-9_-]+$/.test(piece))) return null;
    const payload = JSON.parse(Buffer.from(pieces[0], "base64url").toString("utf8")) as Partial<VoucherClaims>;
    if (payload.typ !== "voucher" || payload.v !== 1 || typeof payload.kid !== "string" || typeof payload.tid !== "string" || typeof payload.cid !== "string" || !Number.isFinite(payload.exp) || !Number.isFinite(payload.nbf)) return null;
    return { payload: payload as VoucherClaims, bytes: Buffer.from(pieces[0], "base64url"), signature: Buffer.from(pieces[1], "base64url") };
  } catch { return null; }
}

function campaignPublic(campaign: VoucherCampaign & { stores?: Array<{ id: string; name: string; address: string }> }) {
  return {
    id: campaign.id, slug: campaign.slug, name: campaign.name, description: campaign.description,
    imageUrl: campaign.imageUrl, themeColor: campaign.themeColor, discountType: campaign.discountType,
    discountValue: campaign.discountValue, maxDiscount: campaign.maxDiscount, minimumOrder: campaign.minimumOrder,
    giftDescription: campaign.giftDescription, includedCategories: campaign.includedCategories,
    excludedCategories: campaign.excludedCategories, allowCombine: campaign.allowCombine,
    startsAt: campaign.startsAt, endsAt: campaign.endsAt, expiryMode: campaign.expiryMode,
    validUntil: campaign.validUntil, validDays: campaign.validDays,
    dailyStartMinute: campaign.dailyStartMinute, dailyEndMinute: campaign.dailyEndMinute,
    totalCodes: campaign.totalCodes, issuedCount: campaign.issuedCount, maxPerPerson: campaign.maxPerPerson,
    usesPerCode: campaign.usesPerCode, issueMode: campaign.issueMode, status: campaign.status,
    stores: campaign.stores ?? []
  };
}

@Injectable()
export class VoucherService implements OnModuleInit, OnModuleDestroy {
  private releaseTimer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService, private readonly mail: MailService) {}

  onModuleInit() {
    this.releaseTimer = setInterval(() => void this.releaseExpiredHolds().catch(error => console.error("Voucher hold cleanup failed", error)), 30_000);
    this.releaseTimer.unref?.();
  }
  onModuleDestroy() { if (this.releaseTimer) clearInterval(this.releaseTimer); }

  async createCampaign(ownerId: string, draft: CampaignDraft) {
    const owner = await this.prisma.user.findUnique({ where: { id: ownerId }, select: { id: true } });
    if (!owner) throw new NotFoundException("Không tìm thấy tài khoản.");
    
    const normalized = this.normalizeDraft(draft);
    const validation = validateVoucherCampaign({ ...normalized, discountValue: normalized.discountValue === "" ? null : normalized.discountValue === undefined ? null : Number(normalized.discountValue), maxDiscount: normalized.maxDiscount === "" ? null : normalized.maxDiscount === undefined ? null : Number(normalized.maxDiscount), minimumOrder: normalized.minimumOrder === "" ? null : normalized.minimumOrder === undefined ? null : Number(normalized.minimumOrder), totalCodes: Number(normalized.totalCodes), maxPerPerson: Number(normalized.maxPerPerson), usesPerCode: Number(normalized.usesPerCode), validDays: normalized.validDays == null || normalized.validDays === "" ? null : Number(normalized.validDays) });
    if (!validation.valid) throw new BadRequestException({ error: "voucher_invalid", message: "Một số thông tin chiến dịch chưa hợp lệ.", fields: validation.errors });
    const stores = Array.isArray(draft.stores) ? draft.stores : [];
    if (!stores.length || stores.length > 100 || stores.some(store => !store?.name?.trim() || !store?.address?.trim())) throw new BadRequestException({ error: "voucher_stores_invalid", message: "Thêm từ 1 đến 100 cửa hàng, mỗi cửa hàng cần tên và địa chỉ." });
    const slug = await this.uniqueSlug(String(normalized.name));
    const campaign = await this.prisma.$transaction(async tx => {
      const created = await tx.voucherCampaign.create({ data: {
        id: crypto.randomUUID(), ownerId, slug, name: String(normalized.name).trim(), description: String(normalized.description).trim(),
        imageUrl: typeof normalized.imageUrl === "string" ? normalized.imageUrl.slice(0, 500_000) : null,
        themeColor: String(normalized.themeColor), discountType: String(normalized.discountType),
        discountValue: normalized.discountValue == null || normalized.discountValue === "" ? null : Number(normalized.discountValue),
        maxDiscount: normalized.maxDiscount == null || normalized.maxDiscount === "" ? null : Number(normalized.maxDiscount),
        minimumOrder: normalized.minimumOrder == null || normalized.minimumOrder === "" ? null : Number(normalized.minimumOrder),
        giftDescription: typeof normalized.giftDescription === "string" ? normalized.giftDescription.trim() : null,
        includedCategories: Array.isArray(normalized.includedCategories) ? normalized.includedCategories as Prisma.InputJsonValue : undefined,
        excludedCategories: Array.isArray(normalized.excludedCategories) ? normalized.excludedCategories as Prisma.InputJsonValue : undefined,
        allowCombine: normalized.allowCombine === true, startsAt: new Date(String(normalized.startsAt)), endsAt: new Date(String(normalized.endsAt)),
        expiryMode: String(normalized.expiryMode), validUntil: normalized.validUntil ? new Date(String(normalized.validUntil)) : null,
        validDays: normalized.validDays == null || normalized.validDays === "" ? null : Number(normalized.validDays),
        dailyStartMinute: normalized.dailyStartMinute == null || normalized.dailyStartMinute === "" ? null : Number(normalized.dailyStartMinute),
        dailyEndMinute: normalized.dailyEndMinute == null || normalized.dailyEndMinute === "" ? null : Number(normalized.dailyEndMinute),
        totalCodes: Number(normalized.totalCodes), maxPerPerson: Number(normalized.maxPerPerson), usesPerCode: Number(normalized.usesPerCode),
        issueMode: String(normalized.issueMode), status: "PENDING_REVIEW",
        stores: { create: stores.map(store => ({ id: crypto.randomUUID(), name: store.name!.trim().slice(0, 120), address: store.address!.trim().slice(0, 300) })) }
      } });
      await this.createSigningKey(tx, created.id);
      return created;
    });
    return { ...campaignPublic({ ...campaign, stores: stores.map((store, index) => ({ id: `pending-${index}`, name: store.name!.trim(), address: store.address!.trim() })) }), message: "Đã gửi chiến dịch để duyệt. Hiện chưa có mục lưu nháp riêng." };
  }

  async listOwner(session: Session) {
    const where = session.role === "ADMIN" ? {} : { ownerId: session.sub };
    const rows = await this.prisma.voucherCampaign.findMany({ where, include: { stores: true }, orderBy: { createdAt: "desc" } });
    return rows.map(campaignPublic);
  }

  async detail(session: Session, campaignId: string) {
    const campaign = await this.requireCampaign(session, campaignId);
    return campaignPublic({ ...campaign, stores: campaign.stores });
  }

  async publicCampaign(slug: string) {
    const campaign = await this.prisma.voucherCampaign.findUnique({ where: { slug }, include: { stores: { select: { id: true, name: true, address: true } } } });
    if (!campaign || !["ACTIVE", "PAUSED", "ENDED"].includes(campaign.status)) throw new NotFoundException("Không tìm thấy chiến dịch voucher.");
    return campaignPublic(campaign);
  }

  async submitCampaign(session: Session, campaignId: string) {
    const campaign = await this.requireCampaign(session, campaignId);
    if (campaign.status !== "DRAFT") throw new ConflictException("Chiến dịch này đã được gửi duyệt.");
    return this.prisma.voucherCampaign.update({ where: { id: campaign.id }, data: { status: "PENDING_REVIEW" } });
  }

  async deleteDraft(session: Session, campaignId: string) {
    const campaign = await this.requireCampaign(session, campaignId);
    if (campaign.status !== "DRAFT") throw new ConflictException("Chỉ có thể xóa bản nháp chưa gửi duyệt.");
    await this.prisma.voucherCampaign.delete({ where: { id: campaignId } });
    return { deleted: true };
  }

  async setCampaignState(session: Session, campaignId: string, action: "pause" | "resume") {
    const campaign = await this.requireCampaign(session, campaignId);
    if (action === "pause" && campaign.status !== "ACTIVE") throw new ConflictException("Chỉ chiến dịch đang hoạt động mới tạm dừng được.");
    if (action === "resume" && campaign.status !== "PAUSED") throw new ConflictException("Chiến dịch này hiện không ở trạng thái tạm dừng.");
    return this.prisma.voucherCampaign.update({ where: { id: campaign.id }, data: { status: action === "pause" ? "PAUSED" : "ACTIVE" } });
  }

  async reviewCampaign(session: Session, campaignId: string, approved: boolean) {
    if (session.role !== "ADMIN") throw new ForbiddenException("Chỉ quản trị viên mới duyệt được chiến dịch.");
    const campaign = await this.prisma.voucherCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new NotFoundException("Không tìm thấy chiến dịch.");
    if (campaign.status !== "PENDING_REVIEW") throw new ConflictException("Chiến dịch không chờ duyệt.");
    return this.prisma.voucherCampaign.update({ where: { id: campaignId }, data: { status: approved ? "ACTIVE" : "REJECTED" } });
  }

  async listPendingForAdmin() {
    const rows = await this.prisma.voucherCampaign.findMany({ where: { status: "PENDING_REVIEW" }, include: { stores: true, owner: { select: { email: true, fullName: true } } }, orderBy: { createdAt: "asc" } });
    return rows.map(row => ({ ...campaignPublic(row), owner: row.owner }));
  }

  async reviewAsAdmin(campaignId: string, approved: boolean) {
    const campaign = await this.prisma.voucherCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new NotFoundException("Không tìm thấy chiến dịch.");
    if (campaign.status !== "PENDING_REVIEW") throw new ConflictException("Chiến dịch không chờ duyệt.");
    return this.prisma.voucherCampaign.update({ where: { id: campaignId }, data: { status: approved ? "ACTIVE" : "REJECTED" } });
  }

  async updateStores(session: Session, campaignId: string, stores: Array<{ name?: string; address?: string }>) {
    const campaign = await this.requireCampaign(session, campaignId);
    if (campaign.status !== "DRAFT" && campaign.status !== "PENDING_REVIEW") throw new ConflictException("Không thể sửa cửa hàng sau khi chiến dịch được duyệt.");
    if (!Array.isArray(stores) || stores.length < 1 || stores.length > 100 || stores.some(store => !store.name?.trim() || !store.address?.trim())) throw new BadRequestException("Thêm từ 1 đến 100 cửa hàng, mỗi cửa hàng cần tên và địa chỉ.");
    await this.prisma.$transaction(async tx => {
      await tx.voucherStore.deleteMany({ where: { campaignId } });
      await tx.voucherStore.createMany({ data: stores.map(store => ({ id: crypto.randomUUID(), campaignId, name: store.name!.trim().slice(0, 120), address: store.address!.trim().slice(0, 300) })) });
    });
    return this.detail(session, campaignId);
  }

  async assignStaff(session: Session, campaignId: string, storeId: string, email: string) {
    const campaign = await this.requireCampaign(session, campaignId);
    const store = await this.prisma.voucherStore.findFirst({ where: { id: storeId, campaignId, campaign: { ownerId: campaign.ownerId } } });
    if (!store) throw new NotFoundException("Không tìm thấy cửa hàng trong chiến dịch.");
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() }, select: { id: true } });
    if (!user) throw new NotFoundException("Nhân viên cần có tài khoản SmartQR trước khi được cấp quyền.");
    await this.prisma.voucherStoreStaff.upsert({ where: { storeId_userId: { storeId, userId: user.id } }, create: { id: crypto.randomUUID(), storeId, userId: user.id }, update: {} });
    return { assigned: true };
  }

  async removeStaff(session: Session, campaignId: string, assignmentId: string) {
    const campaign = await this.requireCampaign(session, campaignId);
    const assignment = await this.prisma.voucherStoreStaff.findFirst({ where: { id: assignmentId, store: { campaignId, campaign: { ownerId: campaign.ownerId } } } });
    if (!assignment) throw new NotFoundException("Không tìm thấy nhân viên được gán.");
    await this.prisma.voucherStoreStaff.delete({ where: { id: assignment.id } });
    return { removed: true };
  }

  async claim(slug: string, input: { email?: string; phone?: string }) {
    const campaign = await this.prisma.voucherCampaign.findUnique({ where: { slug } });
    if (!campaign || campaign.status !== "ACTIVE") throw new NotFoundException("Chiến dịch voucher chưa tồn tại hoặc chưa được mở.");
    if (campaign.issueMode !== "PUBLIC_LINK") throw new ForbiddenException("Chiến dịch này không nhận mã qua liên kết công khai.");
    const contact = this.normalizeContact(input.email, input.phone);
    const code = await this.issueCode(campaign.id, contact, true);
    const link = this.codeLink(campaign.slug, code.qrToken);
    if (contact.email) await this.mail.sendVoucherEmail({ to: contact.email, campaignName: campaign.name, description: campaign.description, expiresAt: code.expiresAt, link, minimumOrder: campaign.minimumOrder, maxDiscount: campaign.maxDiscount });
    return { voucher_url: link, expires_at: code.expiresAt.toISOString(), message: "Voucher của bạn đã sẵn sàng. Hãy lưu liên kết hoặc mở mã QR tại quầy." };
  }

  async bulkSend(session: Session, campaignId: string, contacts: Array<{ email?: string; phone?: string }>) {
    const campaign = await this.requireCampaign(session, campaignId);
    if (campaign.status !== "ACTIVE") throw new ConflictException("Chỉ chiến dịch đang hoạt động mới phát mã được.");
    if (campaign.issueMode !== "BULK_SEND") throw new ConflictException("Cách phát mã của chiến dịch không phải gửi danh sách.");
    if (!Array.isArray(contacts) || contacts.length < 1 || contacts.length > 500) throw new BadRequestException("Mỗi lần có thể gửi từ 1 đến 500 địa chỉ.");
    const rows: Array<{ contact: string; result: string; link?: string }> = [];
    for (const raw of contacts) {
      let contact: { email?: string; phone?: string };
      try { contact = this.normalizeContact(raw.email, raw.phone); }
      catch (error) { rows.push({ contact: raw.email ?? raw.phone ?? "", result: error instanceof Error ? error.message : "Địa chỉ không hợp lệ" }); continue; }
      try {
        const code = await this.issueCode(campaignId, contact, true);
        const link = this.codeLink(campaign.slug, code.qrToken);
        const emailSent = contact.email ? await this.mail.sendVoucherEmail({ to: contact.email, campaignName: campaign.name, description: campaign.description, expiresAt: code.expiresAt, link, minimumOrder: campaign.minimumOrder, maxDiscount: campaign.maxDiscount }) : false;
        rows.push({ contact: contact.email ?? contact.phone ?? "", result: contact.email ? (emailSent ? "Đã gửi email" : "Đã tạo mã, gửi email thất bại") : "Đã tạo mã; gửi liên kết SMS thủ công", link });
      } catch (error) { rows.push({ contact: contact.email ?? contact.phone ?? "", result: error instanceof Error ? error.message : "Không tạo được mã" }); }
    }
    return { rows, created: rows.filter(row => row.link).length, failed: rows.filter(row => !row.link).length };
  }

  async listCodes(session: Session, campaignId: string) {
    const campaign = await this.requireCampaign(session, campaignId);
    return this.prisma.voucherCode.findMany({ where: { campaignId, campaign: { ownerId: campaign.ownerId } }, select: { id: true, status: true, recipientEmail: true, recipientPhone: true, expiresAt: true, useCount: true, maxUses: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 2000 });
  }

  async preGenerate(session: Session, campaignId: string, count: number) {
    const campaign = await this.requireCampaign(session, campaignId);
    if (campaign.status !== "ACTIVE" || campaign.issueMode !== "PRE_GENERATED") throw new ConflictException("Chiến dịch chưa mở hoặc không dùng cách phát mã tạo sẵn.");
    if (!Number.isInteger(count) || count < 1 || count > 2000) throw new BadRequestException("Có thể tạo trước từ 1 đến 2.000 mã mỗi lần.");
    const rows = [];
    for (let index = 0; index < count; index++) {
      const code = await this.issueCode(campaignId, {});
      rows.push({ code_id: code.id, link: this.codeLink(campaign.slug, code.qrToken), expires_at: code.expiresAt.toISOString() });
    }
    return rows;
  }

  async checkVoucher(session: Session, input: { token: string; storeId: string }) {
    const { code, campaign, store } = await this.authorizeVoucher(session, input.token, input.storeId);
    const check = this.checkEligibility(campaign, code);
    if (!check.valid) return { valid: false, reason: check.reason, code_id: code.id };
    return { valid: true, mode: "check", campaign: this.summaryForScanner(campaign), code_id: code.id, store: store.name, expires_at: code.expiresAt.toISOString() };
  }

  async holdVoucher(session: Session, input: { token: string; storeId: string }) {
    const { code, campaign, store } = await this.authorizeVoucher(session, input.token, input.storeId);
    const eligibility = this.checkEligibility(campaign, code);
    if (!eligibility.valid) throw new ConflictException({ error: "voucher_invalid", message: eligibility.reason });
    const now = new Date();
    if (code.status === "HELD" && code.holdExpiresAt && code.holdExpiresAt <= now) await this.prisma.voucherCode.updateMany({ where: { id: code.id, status: "HELD", holdExpiresAt: { lte: now } }, data: { status: "ISSUED", holdExpiresAt: null, heldByUserId: null, heldStoreId: null } });
    const claimed = await this.prisma.voucherCode.updateMany({
      where: { id: code.id, status: "ISSUED" },
      data: { status: "HELD", holdExpiresAt: new Date(now.getTime() + HOLD_MINUTES * 60_000), heldByUserId: session.sub, heldStoreId: store.id }
    });
    if (!claimed.count) throw new ConflictException("Mã này đang được quầy khác giữ hoặc đã sử dụng.");
    return { held: true, code_id: code.id, hold_expires_at: new Date(now.getTime() + HOLD_MINUTES * 60_000).toISOString(), hold_minutes: HOLD_MINUTES, campaign: this.summaryForScanner(campaign), store: store.name };
  }

  async confirmVoucher(session: Session, input: { codeId: string; storeId: string; orderTotal: number }) {
    if (!Number.isSafeInteger(input.orderTotal) || input.orderTotal < 0) throw new BadRequestException("Nhập tổng tiền hóa đơn bằng số nguyên đồng.");
    const storeAccess = await this.authorizeStore(session, input.storeId);
    return this.prisma.$transaction(async tx => {
      const now = new Date();
      const code = await tx.voucherCode.findUnique({ where: { id: input.codeId }, include: { campaign: true } });
      if (!code || code.heldStoreId !== storeAccess.store.id || code.heldByUserId !== session.sub || code.status !== "HELD" || !code.holdExpiresAt || code.holdExpiresAt <= now) throw new ConflictException("Lượt giữ mã đã hết hạn. Hãy quét lại voucher.");
      const eligibility = this.checkEligibility(code.campaign, code);
      if (!eligibility.valid) throw new ConflictException({ error: "voucher_invalid", message: eligibility.reason });
      const computed = computeDiscount(code.campaign as Parameters<typeof computeDiscount>[0], input.orderTotal);
      if (!computed.eligible) throw new BadRequestException(computed.reason ?? "Hóa đơn chưa đủ điều kiện.");
      const nextUseCount = code.useCount + 1;
      const status = nextUseCount >= code.maxUses ? "USED" : "ISSUED";
      const claimed = await tx.voucherCode.updateMany({ where: { id: code.id, status: "HELD", heldByUserId: session.sub, heldStoreId: storeAccess.store.id, holdExpiresAt: { gt: now }, useCount: code.useCount }, data: { status, useCount: { increment: 1 }, holdExpiresAt: null, heldByUserId: null, heldStoreId: null } });
      if (!claimed.count) throw new ConflictException("Mã voucher vừa được một quầy khác xác nhận.");
      await tx.voucherRedemption.create({ data: { id: crypto.randomUUID(), campaignId: code.campaignId, codeId: code.id, storeId: storeAccess.store.id, staffId: session.sub, orderTotal: input.orderTotal, discount: computed.discount, result: "CONFIRMED" } });
      await tx.voucherCampaign.update({ where: { id: code.campaignId }, data: { usedCount: { increment: 1 } } });
      return { confirmed: true, discount: computed.discount, amountDue: input.orderTotal - computed.discount, gift: computed.gift, usesRemaining: Math.max(0, code.maxUses - nextUseCount) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async cancelVoucher(session: Session, codeId: string, storeId: string) {
    const access = await this.authorizeStore(session, storeId);
    const result = await this.prisma.voucherCode.updateMany({ where: { id: codeId, status: "HELD", heldStoreId: access.store.id, heldByUserId: session.sub }, data: { status: "ISSUED", holdExpiresAt: null, heldByUserId: null, heldStoreId: null } });
    if (!result.count) throw new ConflictException("Không tìm thấy lượt giữ mã còn hiệu lực tại quầy này.");
    return { cancelled: true };
  }

  async consumeVoucher(session: Session, input: { token: string; storeId: string; orderTotal: number }) {
    const held = await this.holdVoucher(session, input);
    try { return await this.confirmVoucher(session, { codeId: held.code_id, storeId: input.storeId, orderTotal: input.orderTotal }); }
    catch (error) { await this.cancelVoucher(session, held.code_id, input.storeId).catch(() => undefined); throw error; }
  }

  async revokeCode(session: Session, campaignId: string, codeId: string) {
    const campaign = await this.requireCampaign(session, campaignId);
    const code = await this.prisma.voucherCode.findFirst({ where: { id: codeId, campaignId, campaign: { ownerId: campaign.ownerId } } });
    if (!code) throw new NotFoundException("Không tìm thấy mã voucher.");
    if (["USED", "REVOKED"].includes(code.status)) throw new ConflictException("Mã đã dùng hoặc đã bị thu hồi.");
    await this.prisma.voucherCode.update({ where: { id: codeId }, data: { status: "REVOKED", holdExpiresAt: null, heldByUserId: null, heldStoreId: null } });
    return { revoked: true };
  }

  async report(session: Session, campaignId: string, from?: string, to?: string, storeId?: string) {
    const campaignAccess = await this.requireCampaign(session, campaignId);
    const fromDate = from ? new Date(from) : undefined;
    const toDate = to ? new Date(to) : undefined;
    if ((fromDate && !Number.isFinite(fromDate.getTime())) || (toDate && !Number.isFinite(toDate.getTime()))) throw new BadRequestException("Khoảng ngày báo cáo không hợp lệ.");
    const store = storeId ? await this.prisma.voucherStore.findFirst({ where: { id: storeId, campaignId }, select: { id: true } }) : null;
    if (storeId && !store) throw new NotFoundException("Cửa hàng không thuộc chiến dịch này.");
    const where: Prisma.VoucherRedemptionWhereInput = { campaignId, ...(storeId ? { storeId } : {}), ...(fromDate || toDate ? { createdAt: { ...(fromDate ? { gte: fromDate } : {}), ...(toDate ? { lte: toDate } : {}) } } : {}) };
    const [campaign, codes, redemptions, byStore, byDate] = await Promise.all([
      this.prisma.voucherCampaign.findUniqueOrThrow({ where: { id: campaignId } }),
      this.prisma.voucherCode.groupBy({ by: ["status"], where: { campaignId, campaign: { ownerId: campaignAccess.ownerId } }, _count: { _all: true } }),
      this.prisma.voucherRedemption.findMany({ where, include: { store: { select: { name: true } }, staff: { select: { email: true, fullName: true } } }, orderBy: { createdAt: "desc" }, take: 5000 }),
      this.prisma.voucherRedemption.groupBy({ by: ["storeId"], where, _count: { _all: true }, _sum: { discount: true, orderTotal: true } }),
      this.prisma.voucherRedemption.findMany({ where, select: { createdAt: true, discount: true }, orderBy: { createdAt: "asc" }, take: 10000 })
    ]);
    const stores = await this.prisma.voucherStore.findMany({ where: { campaignId, campaign: { ownerId: campaignAccess.ownerId } }, select: { id: true, name: true, address: true } });
    const statusCounts = Object.fromEntries(codes.map(row => [row.status, row._count._all]));
    const dateTotals = new Map<string, { uses: number; discount: number }>();
    for (const row of byDate) { const day = row.createdAt.toISOString().slice(0, 10); const total = dateTotals.get(day) ?? { uses: 0, discount: 0 }; total.uses++; total.discount += row.discount; dateTotals.set(day, total); }
    return {
      campaign: campaignPublic({ ...campaign, stores }),
      totals: { issued: campaign.issuedCount, used: statusCounts.USED ?? 0, remaining: Math.max(0, campaign.issuedCount - (statusCounts.USED ?? 0) - (statusCounts.HELD ?? 0)), expired: statusCounts.EXPIRED ?? 0, revoked: statusCounts.REVOKED ?? 0, totalDiscount: redemptions.reduce((sum, row) => sum + row.discount, 0) },
      byStore: byStore.map(row => ({ storeId: row.storeId, name: stores.find(store => store.id === row.storeId)?.name ?? "Cửa hàng", uses: row._count._all, totalDiscount: row._sum.discount ?? 0, orderTotal: row._sum.orderTotal ?? 0 })),
      byDate: [...dateTotals.entries()].map(([date, total]) => ({ date, ...total })),
      redemptions: redemptions.map(row => ({ id: row.id, createdAt: row.createdAt, store: row.store.name, staff: row.staff?.fullName || row.staff?.email || "—", orderTotal: row.orderTotal, discount: row.discount, result: row.result, reason: row.reason }))
    };
  }

  async exportReport(session: Session, campaignId: string, from?: string, to?: string, storeId?: string) {
    const report = await this.report(session, campaignId, from, to, storeId);
    const lines = [["Thời gian", "Cửa hàng", "Nhân viên", "Tổng đơn", "Tiền giảm", "Kết quả"], ...report.redemptions.map(row => [row.createdAt.toISOString(), row.store, row.staff, String(row.orderTotal), String(row.discount), row.result])];
    return lines.map(line => line.map(value => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  }

  async staffCampaigns(session: Session) {
    if (session.role === "ADMIN") return this.listOwner(session);
    const assignments = await this.prisma.voucherStoreStaff.findMany({ where: { userId: session.sub }, include: { store: { include: { campaign: { include: { stores: true } } } } } });
    const campaigns = new Map<string, ReturnType<typeof campaignPublic>>();
    for (const assignment of assignments) campaigns.set(assignment.store.campaignId, campaignPublic(assignment.store.campaign));
    return [...campaigns.values()];
  }

  private normalizeDraft(draft: CampaignDraft) {
    const value = { ...draft } as Record<string, any>;
    if (typeof value.startsAt === "string" && !value.startsAt.includes("Z") && !/[+-]\d\d:\d\d$/.test(value.startsAt)) value.startsAt = `${value.startsAt}:00+07:00`;
    if (typeof value.endsAt === "string" && !value.endsAt.includes("Z") && !/[+-]\d\d:\d\d$/.test(value.endsAt)) value.endsAt = `${value.endsAt}:00+07:00`;
    if (typeof value.validUntil === "string" && value.validUntil && !value.validUntil.includes("Z") && !/[+-]\d\d:\d\d$/.test(value.validUntil)) value.validUntil = `${value.validUntil}:00+07:00`;
    if (!/^#[0-9a-f]{6}$/i.test(String(value.themeColor ?? "#18181b"))) value.themeColor = "#18181b";
    return value;
  }

  private async uniqueSlug(name: string) {
    const base = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70) || "voucher";
    let slug = base;
    while (await this.prisma.voucherCampaign.findUnique({ where: { slug }, select: { id: true } })) slug = `${base}-${crypto.randomBytes(3).toString("hex")}`;
    return slug;
  }

  private async createSigningKey(tx: Prisma.TransactionClient, campaignId: string) {
    const pair = crypto.generateKeyPairSync("ed25519");
    const privateDer = pair.privateKey.export({ type: "pkcs8", format: "der" }) as Buffer;
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", signingMasterKey(), nonce);
    cipher.setAAD(Buffer.from(campaignId));
    const encrypted = Buffer.concat([cipher.update(privateDer), cipher.final(), cipher.getAuthTag()]);
    privateDer.fill(0);
    await tx.voucherSigningKey.create({ data: { id: crypto.randomUUID(), campaignId, kid: `vch-${campaignId}-1`, version: 1, publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(), privateKeyEnc: encrypted.toString("base64"), nonce: nonce.toString("base64") } });
  }

  private async issueCode(campaignId: string, contact: { email?: string; phone?: string }, checkPersonLimit = false) {
    const campaign = await this.prisma.voucherCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new NotFoundException("Không tìm thấy chiến dịch.");
    if (campaign.status !== "ACTIVE") throw new ConflictException("Chỉ chiến dịch đang hoạt động mới phát mã được.");
    const now = new Date();
    if (now < campaign.startsAt) throw new ConflictException("Chiến dịch chưa bắt đầu.");
    if (now >= campaign.endsAt) throw new ConflictException("Chiến dịch đã kết thúc.");
    const signingKey = await this.prisma.voucherSigningKey.findFirst({ where: { campaignId, status: "ACTIVE" }, orderBy: { version: "desc" } });
    if (!signingKey) throw new ServiceUnavailableException("Chiến dịch chưa có khóa phát hành voucher.");
    const campaignEnd = campaign.endsAt.getTime();
    const expiresAt = campaign.expiryMode === "FIXED_DATE" ? campaign.validUntil! : new Date(Math.min(now.getTime() + campaign.validDays! * 86_400_000, campaignEnd));
    const effectiveExpiry = new Date(Math.min(expiresAt.getTime(), campaign.endsAt.getTime()));
    if (effectiveExpiry <= now) throw new ConflictException("Thời hạn nhận voucher đã kết thúc.");
    const jti = crypto.randomBytes(18).toString("base64url");
    const payload: VoucherClaims = { v: 1, typ: "voucher", kid: signingKey.kid, tid: jti, cid: campaignId, nbf: Math.floor(now.getTime() / 1000), exp: Math.floor(effectiveExpiry.getTime() / 1000) };
    const combined = Buffer.from(signingKey.privateKeyEnc, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", signingMasterKey(), Buffer.from(signingKey.nonce, "base64"));
    decipher.setAAD(Buffer.from(campaignId)); decipher.setAuthTag(combined.subarray(combined.length - 16));
    const privateDer = Buffer.concat([decipher.update(combined.subarray(0, -16)), decipher.final()]);
    const privateKey = crypto.createPrivateKey({ key: privateDer, format: "der", type: "pkcs8" }); privateDer.fill(0);
    const qrToken = signVoucherToken(payload, privateKey);
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "voucher_campaigns" WHERE id = ${campaignId} FOR UPDATE`;
      const current = await tx.voucherCampaign.findUniqueOrThrow({ where: { id: campaignId } });
      if (current.status !== "ACTIVE" || now < current.startsAt || now >= current.endsAt) throw new ConflictException("Chiến dịch hiện không nhận voucher.");
      const used = await tx.voucherCode.count({ where: { campaignId, OR: [...(contact.email ? [{ recipientEmail: contact.email }] : []), ...(contact.phone ? [{ recipientPhone: contact.phone }] : [])] } });
      if (checkPersonLimit && (contact.email || contact.phone) && used >= current.maxPerPerson) throw new ConflictException("Bạn đã nhận đủ số voucher được phép trong chiến dịch này.");
      const quota = await tx.voucherCampaign.updateMany({ where: { id: campaignId, status: "ACTIVE", issuedCount: { lt: current.totalCodes } }, data: { issuedCount: { increment: 1 } } });
      if (!quota.count) throw new ConflictException("Đã phát hết số voucher của chiến dịch.");
      return tx.voucherCode.create({ data: { id: crypto.randomUUID(), campaignId, jti, kid: signingKey.kid, qrToken, recipientEmail: contact.email ?? null, recipientPhone: contact.phone ?? null, expiresAt: effectiveExpiry, maxUses: current.usesPerCode } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  private normalizeContact(email?: string, phone?: string) {
    const normalizedEmail = email ? normalizeVoucherEmail(email) : "";
    const normalizedPhone = phone ? normalizeVoucherPhone(phone) : "";
    if (Boolean(normalizedEmail) === Boolean(normalizedPhone)) throw new BadRequestException("Nhập một email hoặc một số điện thoại để nhận voucher.");
    if (normalizedEmail && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 254)) throw new BadRequestException("Email chưa đúng định dạng.");
    if (normalizedPhone && !/^\+[1-9]\d{7,14}$/.test(normalizedPhone)) throw new BadRequestException("Số điện thoại chưa đúng định dạng.");
    return normalizedEmail ? { email: normalizedEmail } : { phone: normalizedPhone };
  }

  private codeLink(slug: string, token: string) { return `${WEB_ORIGIN}/v/${encodeURIComponent(slug)}?voucher=${encodeURIComponent(token)}`; }

  private async verifyToken(token: string) {
    const parsed = parseVoucherToken(token);
    if (!parsed) throw new BadRequestException("Mã QR voucher không hợp lệ.");
    const { payload, bytes, signature } = parsed;
    const signingKey = await this.prisma.voucherSigningKey.findUnique({ where: { kid: payload.kid } });
    if (!signingKey || signingKey.campaignId !== payload.cid || signingKey.status !== "ACTIVE" || signature.length !== 64 || !crypto.verify(null, Buffer.concat([Buffer.from("VOUCHER-v1|"), bytes]), signingKey.publicKey, signature)) throw new ForbiddenException("Chữ ký mã voucher không hợp lệ.");
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (payload.nbf > nowSeconds || payload.exp <= nowSeconds) throw new ConflictException("Voucher chưa có hiệu lực hoặc đã hết hạn.");
    const code = await this.prisma.voucherCode.findUnique({ where: { jti: payload.tid }, include: { campaign: { include: { stores: true } } } });
    if (!code || code.campaignId !== payload.cid || code.qrToken !== token) throw new NotFoundException("Không tìm thấy voucher.");
    return { code, campaign: code.campaign };
  }

  private async authorizeStore(session: Session, storeId: string) {
    const store = await this.prisma.voucherStore.findUnique({ where: { id: storeId }, include: { campaign: true } });
    if (!store) throw new NotFoundException("Không tìm thấy cửa hàng.");
    const owner = session.role === "ADMIN" || store.campaign.ownerId === session.sub;
    if (!owner) {
      const assignment = await this.prisma.voucherStoreStaff.findUnique({ where: { storeId_userId: { storeId, userId: session.sub } } });
      if (!assignment) throw new ForbiddenException("Tài khoản này chưa được cấp quyền quét tại cửa hàng.");
    }
    return { store, owner };
  }

  private async authorizeVoucher(session: Session, token: string, storeId: string) {
    const access = await this.authorizeStore(session, storeId);
    const { code, campaign } = await this.verifyToken(token);
    if (code.campaignId !== access.store.campaignId) throw new ForbiddenException("Voucher không áp dụng cho cửa hàng này.");
    return { code, campaign, store: access.store };
  }

  private checkEligibility(campaign: VoucherCampaign, code: { status: string; expiresAt: Date; useCount: number; maxUses: number }) {
    const now = new Date();
    if (campaign.status !== "ACTIVE") return { valid: false, reason: campaign.status === "PAUSED" ? "Chiến dịch đang tạm dừng." : "Chiến dịch chưa hoạt động." };
    if (now < campaign.startsAt || now >= campaign.endsAt) return { valid: false, reason: now < campaign.startsAt ? "Chưa tới thời gian áp dụng." : "Chiến dịch đã kết thúc." };
    if (now >= code.expiresAt) return { valid: false, reason: "Voucher đã hết hạn." };
    if (["USED", "REVOKED", "EXPIRED"].includes(code.status) || (code.status !== "ISSUED" && code.status !== "HELD") || code.useCount >= code.maxUses) return { valid: false, reason: code.status === "REVOKED" ? "Voucher đã bị thu hồi." : "Voucher đã dùng hết lượt." };
    if (campaign.dailyStartMinute != null && campaign.dailyEndMinute != null) {
      const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
      const minute = Number(parts.find(part => part.type === "hour")?.value ?? 0) * 60 + Number(parts.find(part => part.type === "minute")?.value ?? 0);
      if (minute < campaign.dailyStartMinute || minute >= campaign.dailyEndMinute) return { valid: false, reason: "Chưa tới khung giờ áp dụng tại cửa hàng." };
    }
    return { valid: true, reason: null };
  }

  private summaryForScanner(campaign: VoucherCampaign) { return { name: campaign.name, description: campaign.description, discountType: campaign.discountType, discountValue: campaign.discountValue, maxDiscount: campaign.maxDiscount, minimumOrder: campaign.minimumOrder, giftDescription: campaign.giftDescription, allowCombine: campaign.allowCombine }; }

  private async requireCampaign(session: Session, campaignId: string) {
    const campaign = await this.prisma.voucherCampaign.findUnique({ where: { id: campaignId }, include: { stores: true } });
    if (!campaign) throw new NotFoundException("Không tìm thấy chiến dịch voucher.");
    if (session.role !== "ADMIN" && campaign.ownerId !== session.sub) throw new ForbiddenException("Bạn không có quyền quản lý chiến dịch này.");
    return campaign;
  }

  private async releaseExpiredHolds() {
    const now = new Date();
    await this.prisma.voucherCode.updateMany({ where: { status: "HELD", holdExpiresAt: { lte: now } }, data: { status: "ISSUED", holdExpiresAt: null, heldByUserId: null, heldStoreId: null } });
    await this.prisma.voucherCode.updateMany({ where: { status: "ISSUED", expiresAt: { lte: now } }, data: { status: "EXPIRED" } });
    await this.prisma.voucherCampaign.updateMany({ where: { status: { in: ["ACTIVE", "PAUSED"] }, endsAt: { lte: now } }, data: { status: "ENDED" } });
  }
}


















