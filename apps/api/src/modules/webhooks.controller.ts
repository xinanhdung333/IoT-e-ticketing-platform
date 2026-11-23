import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, Post, Query, Req, Res, UnauthorizedException } from "@nestjs/common";
import crypto from "crypto";
import { Request, Response } from "express";
import { PayosWebhookDto } from "../dto";
import { PlatformService } from "../services/platform.service";
import { RedisService } from "../services/redis.service";

/** Paid orders go back to the browser (to show the one-time API key); never with the rental's stored secrets. */
function withoutSecrets<T>(order: T): T {
  if (!order || typeof order !== "object" || Array.isArray(order)) return order;
  const { signingSecret: _signing, webhookSecret: _webhook, ...rest } = order as Record<string, unknown>;
  return rest as T;
}

function publicTicketOrder(order: unknown) {
  if (!order || typeof order !== "object") return order;
  const value = order as Record<string, unknown>;
  const show = value.show && typeof value.show === "object" ? value.show as Record<string, unknown> : null;
  const tickets = Array.isArray(value.tickets) ? value.tickets : [];
  return {
    id: value.id,
    status: value.status,
    quantity: value.quantity,
    totalAmount: value.totalAmount,
    ticketTier: value.ticketTier,
    buyerName: value.buyerName,
    createdAt: value.createdAt,
    show: show ? { name: show.name, location: show.location, startAt: show.startAt } : undefined,
    tickets: tickets.map((item) => {
      const ticket = item && typeof item === "object" ? item as Record<string, unknown> : {};
      return {
      id: ticket.id,
      qrJwt: ticket.qrJwt,
      isUsed: ticket.isUsed
      };
    })
  };
}

function isTicketOrder(order: unknown): boolean {
  return Boolean(order && typeof order === "object" && "ticketTier" in order && "tickets" in order);
}

@Controller("webhooks")
export class WebhooksController {
  constructor(private readonly platform: PlatformService, private readonly redis: RedisService) {}

  @Get("payos-demo/qr")
  async paymentQr(
    @Query("order_id") orderId: string,
    @Query("kind") kind: "rental" | "ticket" | "api",
    @Query("payment_stage") stage: "initial" | "remaining" | "renewal" = "initial",
    @Query("expires") expires: string,
    @Query("signature") signature: string,
    @Res() response: Response
  ) {
    if (!orderId || !["rental", "ticket", "api"].includes(kind) || !["initial", "remaining", "renewal"].includes(stage) || !expires || !signature) {
      throw new BadRequestException({ error: "invalid_payment_qr", message: "Payment QR link is invalid." });
    }
    await this.verifyPaymentLink(orderId, kind, stage, expires, signature, false);
    const image = await this.platform.createPayosDemoQr(orderId, kind, stage);
    response.set({ "Content-Type": "image/png", "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff" });
    response.send(image);
  }

  @Get("payos-demo/info")
  async paymentInfo(@Query("order_id") orderId: string, @Query("kind") kind: "rental" | "ticket" | "api", @Query("payment_stage") stage: "initial" | "remaining" | "renewal" = "initial", @Query("expires") expires: string, @Query("signature") signature: string) {
    if (kind === "ticket") {
      const order = await this.platform.getTicketOrderAccess(orderId, expires, signature);
      if (order) return { order: publicTicketOrder(order) };
      await this.verifyPaymentLink(orderId, kind, stage, expires, signature, false);
      return this.platform.getPayosDemoInfo(orderId, kind, stage);
    }
    await this.verifyPaymentLink(orderId, kind, stage, expires, signature, false);
    return this.platform.getPayosDemoInfo(orderId, kind, stage);
  }

  @Post("payos-demo")
  async webhook(@Body() dto: PayosWebhookDto, @Headers("x-payos-timestamp") timestamp?: string, @Headers("x-payos-nonce") nonce?: string, @Headers("x-payos-signature") signature?: string, @Headers("x-payment-expires") paymentExpires?: string, @Headers("x-payment-signature") paymentSignature?: string, @Req() req?: Request & { rawBody?: Buffer }) {
    if (paymentExpires && paymentSignature) {
      // A signed demo checkout URL is also the buyer's recovery link. Replays are safe here:
      // markTicketOrderPaid atomically claims PENDING orders and returns existing tickets on repeat.
      await this.verifyPaymentLink(dto.order_id, dto.kind, dto.payment_stage, paymentExpires, paymentSignature, false);
    } else {
      await this.verifyPayosDemo(timestamp, nonce, signature, req?.rawBody ?? Buffer.from(JSON.stringify(dto)));
    }
    const ticketOrder = dto.kind === "ticket" ? await this.platform.markTicketOrderPaid(dto.order_id) : null;
    const order = ticketOrder ?? await this.platform.webhook(dto.order_id, dto.kind, dto.payment_stage);
    return isTicketOrder(order) ? publicTicketOrder(order) : withoutSecrets(order);
  }

  @Post("momo")
  async momo(@Body() dto: Record<string, unknown>) {
    return this.handleMomoResult(dto);
  }

  /**
   * The browser comes back from MoMo with the same signed result fields as the IPN in the URL.
   * On localhost MoMo's IPN can never reach us, so the return page forwards them here; the HMAC
   * signature (MoMo secret key) proves they came from MoMo, exactly like the IPN.
   */
  @Post("momo/return")
  async momoReturn(@Body() dto: Record<string, unknown>) {
    return this.handleMomoResult(dto);
  }

  private async handleMomoResult(dto: Record<string, unknown>) {
    this.verifyMomoIpn(dto);
    // MoMo needs a new orderId per attempt: "<id>-remaining-<ts>", "<id>-renewal-<ts>", "<id>-retry-<ts>".
    const rawOrderId = String(dto.orderId ?? "");
    const [orderId, suffix] = rawOrderId.split(/-(remaining|renewal|retry)-/);
    if (!orderId) throw new BadRequestException({ error: "invalid_momo_order", message: "MoMo orderId is required" });
    if (Number(dto.resultCode) !== 0) {
      return { received: true, paid: false, order_id: orderId, result_code: dto.resultCode };
    }
    const isTicket = await this.platform.assertTicketPaymentAmount(orderId, dto.amount);
    const paid = suffix === "renewal"
      ? await this.platform.markApiRentalRenewed(orderId, Number(dto.amount))
      : isTicket
        ? await this.platform.markTicketOrderPaid(orderId)
        : await this.platform.webhook(orderId);
    return { received: true, paid: true, order_id: orderId, order: isTicket ? publicTicketOrder(paid) : withoutSecrets(paid) };
  }

  private async verifyPaymentLink(orderId: string, kind: PayosWebhookDto["kind"], stage: PayosWebhookDto["payment_stage"], expires: string, signature: string, consume = true) {
    if (process.env.PAYMENT_DEMO_MODE !== "true" || process.env.NODE_ENV === "production") {
      throw new ForbiddenException({ error: "demo_payment_disabled", message: "Demo payment callbacks are disabled" });
    }
    const expiry = Number(expires);
    if (!Number.isInteger(expiry) || expiry < Math.floor(Date.now() / 1000)) {
      throw new UnauthorizedException({ error: "payment_link_expired", message: "Payment link has expired" });
    }
    const secret = process.env.PAYMENT_LINK_SECRET ?? (process.env.NODE_ENV === "production" ? "" : "payment-link-dev-secret");
    if (!secret) throw new UnauthorizedException({ error: "payment_link_secret_required", message: "PAYMENT_LINK_SECRET is required" });
    const expected = crypto.createHmac("sha256", secret).update(`${orderId}.${kind ?? "ticket"}.${stage ?? "initial"}.${expiry}`).digest("hex");
    const left = Buffer.from(signature);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
      throw new UnauthorizedException({ error: "invalid_payment_link", message: "Payment link signature is invalid" });
    }
    if (consume) {
      const ttlSeconds = Math.max(1, expiry - Math.floor(Date.now() / 1000));
      if (!(await this.redis.setIfAbsent(`payment:link:${signature}`, "1", ttlSeconds))) {
        throw new UnauthorizedException({ error: "payment_link_replayed", message: "Payment link has already been used" });
      }
    }
  }

  private async verifyPayosDemo(timestamp?: string, nonce?: string, signature?: string, rawBody: Buffer = Buffer.alloc(0)) {
    const secret = process.env.PAYOS_WEBHOOK_SECRET ?? (process.env.NODE_ENV === "production" ? "" : "payos-demo-dev-secret");
    if (!secret) throw new UnauthorizedException({ error: "payos_secret_required", message: "PAYOS_WEBHOOK_SECRET is required" });
    const ts = Number(timestamp);
    if (!timestamp || !Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) {
      throw new UnauthorizedException({ error: "invalid_timestamp", message: "Webhook timestamp is invalid or expired" });
    }
    if (!nonce || !/^[a-zA-Z0-9_-]{12,80}$/.test(nonce)) throw new BadRequestException({ error: "invalid_nonce", message: "Webhook nonce is invalid" });
    const replayKey = `payos:webhook:nonce:${nonce}`;
    const expected = `sha256=${crypto.createHmac("sha256", secret).update(`${timestamp}.${nonce}.`).update(rawBody).digest("hex")}`;
    const left = Buffer.from(signature ?? "");
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
      throw new UnauthorizedException({ error: "invalid_signature", message: "Webhook signature is invalid" });
    }
    if (!(await this.redis.setIfAbsent(replayKey, "1", 600))) {
      throw new UnauthorizedException({ error: "replay_detected", message: "Webhook nonce was already used" });
    }
  }

  private verifyMomoIpn(dto: Record<string, unknown>) {
    const isProduction = process.env.NODE_ENV === "production";
    const accessKey = process.env.MOMO_ACCESS_KEY ?? (isProduction ? "" : "F8BBA842ECF85");
    const secretKey = process.env.MOMO_SECRET_KEY ?? (isProduction ? "" : "K951B6PE1waDMi640xX08PD3vg6EkVlz");
    if (!accessKey || !secretKey) throw new UnauthorizedException({ error: "momo_not_configured", message: "MoMo signature verification is not configured" });
    if (typeof dto.orderId !== "string" || !dto.orderId || !Number.isSafeInteger(Number(dto.amount)) || !Number.isSafeInteger(Number(dto.resultCode))) {
      throw new BadRequestException({ error: "invalid_momo_result", message: "MoMo payment result is invalid" });
    }
    const signature = String(dto.signature ?? "");
    if (!signature) throw new UnauthorizedException({ error: "missing_momo_signature", message: "Missing MoMo signature" });
    const rawSignature = [
      `accessKey=${accessKey}`,
      `amount=${dto.amount ?? ""}`,
      `extraData=${dto.extraData ?? ""}`,
      `message=${dto.message ?? ""}`,
      `orderId=${dto.orderId ?? ""}`,
      `orderInfo=${dto.orderInfo ?? ""}`,
      `orderType=${dto.orderType ?? ""}`,
      `partnerCode=${dto.partnerCode ?? ""}`,
      `payType=${dto.payType ?? ""}`,
      `requestId=${dto.requestId ?? ""}`,
      `responseTime=${dto.responseTime ?? ""}`,
      `resultCode=${dto.resultCode ?? ""}`,
      `transId=${dto.transId ?? ""}`
    ].join("&");
    const expected = crypto.createHmac("sha256", secretKey).update(rawSignature).digest("hex");
    const left = Buffer.from(signature);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
      throw new UnauthorizedException({ error: "invalid_momo_signature", message: "MoMo signature is invalid" });
    }
  }
}
