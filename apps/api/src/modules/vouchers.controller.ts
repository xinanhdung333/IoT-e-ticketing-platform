import { Body, Controller, Get, Headers, Param, Post, Query, Res, UnauthorizedException } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { Request, Response } from "express";
import { AuthService } from "../security/auth.service";
import { VoucherService } from "../services/voucher.service";

@Controller("api/v1/vouchers")
export class VouchersController {
  constructor(private readonly vouchers: VoucherService, private readonly auth: AuthService) {}

  private async session(authorization?: string) {
    const session = await this.auth.sessionFromAuthorization(authorization);
    if (!session) throw new UnauthorizedException("Hãy đăng nhập để quản lý voucher.");
    return session as { sub: string; role: string; email: string };
  }

  @Post("campaigns") create(@Headers("authorization") authorization: string | undefined, @Body() body: Record<string, unknown>) { return this.session(authorization).then(session => this.vouchers.createCampaign(session.sub, body)); }
  @Get("campaigns") list(@Headers("authorization") authorization: string | undefined) { return this.session(authorization).then(session => this.vouchers.listOwner(session)); }
  @Get("staff/campaigns") staffCampaigns(@Headers("authorization") authorization: string | undefined) { return this.session(authorization).then(session => this.vouchers.staffCampaigns(session)); }
  @Get("campaigns/:id") detail(@Headers("authorization") authorization: string | undefined, @Param("id") id: string) { return this.session(authorization).then(session => this.vouchers.detail(session, id)); }
  @Post("campaigns/:id/delete-draft") deleteDraft(@Headers("authorization") authorization: string | undefined, @Param("id") id: string) { return this.session(authorization).then(session => this.vouchers.deleteDraft(session, id)); }
  @Post("campaigns/:id/submit") submit(@Headers("authorization") authorization: string | undefined, @Param("id") id: string) { return this.session(authorization).then(session => this.vouchers.submitCampaign(session, id)); }
  @Post("campaigns/:id/:action") state(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Param("action") action: "pause" | "resume") { return this.session(authorization).then(session => this.vouchers.setCampaignState(session, id, action)); }
  @Post("campaigns/:id/review") review(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Body() body: { approved?: boolean }) { return this.session(authorization).then(session => this.vouchers.reviewCampaign(session, id, body.approved === true)); }
  @Post("campaigns/:id/stores") stores(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Body() body: { stores?: Array<{ name?: string; address?: string }> }) { return this.session(authorization).then(session => this.vouchers.updateStores(session, id, body.stores ?? [])); }
  @Post("campaigns/:id/stores/:storeId/staff") assign(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Param("storeId") storeId: string, @Body() body: { email: string }) { return this.session(authorization).then(session => this.vouchers.assignStaff(session, id, storeId, body.email)); }
  @Post("campaigns/:id/staff/:assignmentId/remove") removeStaff(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Param("assignmentId") assignmentId: string) { return this.session(authorization).then(session => this.vouchers.removeStaff(session, id, assignmentId)); }
  @Post("campaigns/:id/bulk") bulk(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Body() body: { contacts?: Array<{ email?: string; phone?: string }> }) { return this.session(authorization).then(session => this.vouchers.bulkSend(session, id, body.contacts ?? [])); }
  @Post("campaigns/:id/pre-generate") preGenerate(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Body() body: { count?: number }) { return this.session(authorization).then(session => this.vouchers.preGenerate(session, id, Number(body.count))); }
  @Post("campaigns/:id/codes/:codeId/revoke") revoke(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Param("codeId") codeId: string) { return this.session(authorization).then(session => this.vouchers.revokeCode(session, id, codeId)); }
  @Get("campaigns/:id/codes") codes(@Headers("authorization") authorization: string | undefined, @Param("id") id: string) { return this.session(authorization).then(session => this.vouchers.listCodes(session, id)); }
  @Get("campaigns/:id/report") report(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Query("from") from?: string, @Query("to") to?: string, @Query("storeId") storeId?: string) { return this.session(authorization).then(session => this.vouchers.report(session, id, from, to, storeId)); }
  @Get("campaigns/:id/report.csv") async csv(@Headers("authorization") authorization: string | undefined, @Param("id") id: string, @Query("from") from: string | undefined, @Query("to") to: string | undefined, @Query("storeId") storeId: string | undefined, @Res() response: Response) { const session = await this.session(authorization); const csv = await this.vouchers.exportReport(session, id, from, to, storeId); response.setHeader("Content-Type", "text/csv; charset=utf-8"); response.setHeader("Content-Disposition", `attachment; filename="voucher-report-${id}.csv"`); response.send(`\uFEFF${csv}`); }

  @Get("public/:slug") publicCampaign(@Param("slug") slug: string) { return this.vouchers.publicCampaign(slug); }
  @Post("public/:slug/claim") @Throttle({ default: { limit: 4, ttl: 60_000 } }) claim(@Param("slug") slug: string, @Body() body: { email?: string; phone?: string }) { return this.vouchers.claim(slug, body); }
  @Post("scan/check") check(@Headers("authorization") authorization: string | undefined, @Body() body: { token: string; storeId: string }) { return this.session(authorization).then(session => this.vouchers.checkVoucher(session, body)); }
  @Post("scan/hold") hold(@Headers("authorization") authorization: string | undefined, @Body() body: { token: string; storeId: string }) { return this.session(authorization).then(session => this.vouchers.holdVoucher(session, body)); }
  @Post("scan/confirm") confirm(@Headers("authorization") authorization: string | undefined, @Body() body: { codeId: string; storeId: string; orderTotal: number }) { return this.session(authorization).then(session => this.vouchers.confirmVoucher(session, body)); }
  @Post("scan/cancel") cancel(@Headers("authorization") authorization: string | undefined, @Body() body: { codeId: string; storeId: string }) { return this.session(authorization).then(session => this.vouchers.cancelVoucher(session, body.codeId, body.storeId)); }
  @Post("scan/consume") consume(@Headers("authorization") authorization: string | undefined, @Body() body: { token: string; storeId: string; orderTotal: number }) { return this.session(authorization).then(session => this.vouchers.consumeVoucher(session, body)); }
}
