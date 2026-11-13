import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { RentalStatus } from "@prisma/client";
import crypto from "crypto";
import { PrismaService } from "./prisma.service";

type PaymentMethod = "payos_demo" | "momo";
type Shipping = { name?: string; phone?: string; address?: string; note?: string };

// Must match the pricing page (apps/web/.../thue-api/plans.ts).
const PLAN_PRICES = { starter: { price: 199000, quota: 5000 }, business: { price: 499000, quota: 30000 } } as const;
/** Gate Kit: per-gate hardware price, sold only with the Business plan. */
export const GATE_KIT_UNIT_PRICE = 1490000;
export const GATE_KIT_MAX_GATES = 20;

@Injectable()
export class RentalQueryService {
  constructor(private readonly prisma: PrismaService) {}
  list(userId: string) {
    return this.prisma.apiRentalOrder.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
  }

  async create(userId: string, body: { app_name?: string; website?: string; callback_url?: string; plan?: "starter" | "business"; duration?: number; scopes?: string[]; payment_method?: PaymentMethod; hardware_gates?: number; shipping?: Shipping }) {
    if (!body.app_name?.trim()) throw new BadRequestException({ error: "invalid_app_name", message: "app_name is required" });
    if (body.plan !== "starter" && body.plan !== "business") throw new BadRequestException({ error: "invalid_plan", message: "plan must be starter or business" });
    if (!Array.isArray(body.scopes) || !body.scopes.length) throw new BadRequestException({ error: "invalid_scopes", message: "Choose at least one API key scope" });
    const duration = [1, 3, 12].includes(body.duration ?? 0) ? body.duration! : 1;
    const plan = PLAN_PRICES[body.plan];
    const gates = body.hardware_gates ?? 0;
    if (!Number.isInteger(gates) || gates < 0 || gates > GATE_KIT_MAX_GATES) throw new BadRequestException({ error: "invalid_hardware_gates", message: `hardware_gates must be 0-${GATE_KIT_MAX_GATES}` });
    if (gates && body.plan !== "business") throw new BadRequestException({ error: "gate_kit_requires_business", message: "Gate Kit is sold with the Business plan" });
    const shipping = gates ? this.shipping(body.shipping) : null;
    const total = plan.price * duration + gates * GATE_KIT_UNIT_PRICE;
    const order = await this.prisma.apiRentalOrder.create({
      data: {
        userId,
        appName: body.app_name.trim(),
        website: body.website?.trim() || null,
        callbackUrl: body.callback_url?.trim() || null,
        plan: body.plan,
        duration,
        quota: plan.quota,
        scopes: body.scopes,
        total,
        status: RentalStatus.PENDING,
        hardwareGates: gates,
        hardwareUnitPrice: gates ? GATE_KIT_UNIT_PRICE : 0,
        ...(shipping ? { shipping } : {})
      }
    });
    const paymentUrl = body.payment_method === "momo"
      ? await this.createMomoPaymentUrl(order.id, total)
      : this.createPayosDemoUrl(order.id);
    return {
      payment_url: paymentUrl,
      order_id: order.id,
      breakdown: { monthly_price: plan.price, duration, quota: plan.quota, hardware_gates: gates, hardware_unit_price: gates ? GATE_KIT_UNIT_PRICE : 0, total }
    };
  }

  /** Edit the integration setup after purchase: display name, website and webhook URL. */
  async update(userId: string, id: string, body: { app_name?: string; website?: string | null; callback_url?: string | null }) {
    const order = await this.prisma.apiRentalOrder.findFirst({ where: { id, userId } });
    if (!order) throw new NotFoundException({ error: "rental_not_found", message: "API rental not found" });
    const data: { appName?: string; website?: string | null; callbackUrl?: string | null } = {};
    if (body.app_name !== undefined) {
      const name = String(body.app_name).trim();
      if (!name || name.length > 120) throw new BadRequestException({ error: "invalid_app_name", message: "app_name must be 1-120 characters" });
      data.appName = name;
    }
    if (body.website !== undefined) data.website = this.optionalUrl(body.website, "website");
    if (body.callback_url !== undefined) data.callbackUrl = this.optionalUrl(body.callback_url, "callback_url");
    // Only public fields: never send signing or webhook secrets back to the browser.
    return this.prisma.apiRentalOrder.update({
      where: { id }, data,
      select: { id: true, appName: true, website: true, callbackUrl: true, activeUntil: true, pendingRenewalMonths: true, hardwareGates: true, hardwareUnitPrice: true, shipping: true, plan: true, duration: true, quota: true, scopes: true, total: true, status: true, apiKeyPrefix: true, signingEnabled: true, billingMode: true, createdAt: true, updatedAt: true }
    });
  }

  /** New payment link for an order that is still waiting for payment. */
  async pay(userId: string, id: string, method?: PaymentMethod) {
    const order = await this.prisma.apiRentalOrder.findFirst({ where: { id, userId } });
    if (!order) throw new NotFoundException({ error: "rental_not_found", message: "API rental not found" });
    if (order.status !== RentalStatus.PENDING) throw new ConflictException({ error: "already_paid", message: "This order is not waiting for payment" });
    const paymentUrl = method === "momo" ? await this.createMomoPaymentUrl(order.id, order.total, "retry") : this.createPayosDemoUrl(order.id);
    return { payment_url: paymentUrl, order_id: order.id, total: order.total };
  }

  /** Renew an active (or lapsed) rental: same rental, same API key; the period is extended once paid. */
  async renew(userId: string, id: string, months?: number, method?: PaymentMethod) {
    const order = await this.prisma.apiRentalOrder.findFirst({ where: { id, userId } });
    if (!order) throw new NotFoundException({ error: "rental_not_found", message: "API rental not found" });
    if (order.status !== RentalStatus.ACTIVE) throw new ConflictException({ error: "rental_not_active", message: "Only a paid rental can be renewed; pay the pending order first" });
    if (!months || ![1, 3, 12].includes(months)) throw new BadRequestException({ error: "invalid_duration", message: "duration must be 1, 3 or 12 months" });
    const plan = PLAN_PRICES[order.plan === "business" ? "business" : "starter"];
    const amount = plan.price * months;
    await this.prisma.apiRentalOrder.update({ where: { id }, data: { pendingRenewalMonths: months, pendingRenewalAmount: amount } });
    const paymentUrl = method === "momo" ? await this.createMomoPaymentUrl(order.id, amount, "renewal") : this.createPayosDemoUrl(order.id, "renewal");
    return { payment_url: paymentUrl, order_id: order.id, months, amount };
  }

  private shipping(input?: Shipping) {
    const name = String(input?.name ?? "").trim();
    const phone = String(input?.phone ?? "").replace(/[\s.]/g, "");
    const address = String(input?.address ?? "").trim();
    const note = String(input?.note ?? "").trim();
    if (!name || name.length > 120) throw new BadRequestException({ error: "invalid_shipping", message: "shipping.name is required (max 120)" });
    if (!/^(\+84|0)\d{9,10}$/.test(phone)) throw new BadRequestException({ error: "invalid_shipping", message: "shipping.phone must be a Vietnamese phone number" });
    if (address.length < 10 || address.length > 300) throw new BadRequestException({ error: "invalid_shipping", message: "shipping.address must be 10-300 characters" });
    return { name, phone, address, ...(note ? { note: note.slice(0, 300) } : {}) };
  }

  private optionalUrl(value: string | null, field: string) {
    const text = value === null ? "" : String(value).trim();
    if (!text) return null;
    let url: URL;
    try { url = new URL(text); } catch { throw new BadRequestException({ error: `invalid_${field}`, message: `${field} must be a full URL (https://...)` }); }
    if (!["http:", "https:"].includes(url.protocol) || text.length > 2048) throw new BadRequestException({ error: `invalid_${field}`, message: `${field} must start with http:// or https://` });
    return text;
  }

  private createPayosDemoUrl(orderId: string, stage: "initial" | "renewal" = "initial") {
    const expires = Math.floor(Date.now() / 1000) + 1800;
    const secret = process.env.PAYMENT_LINK_SECRET ?? "payment-link-dev-secret";
    const signature = crypto.createHmac("sha256", secret).update(`${orderId}.api.${stage}.${expires}`).digest("hex");
    return `${process.env.WEB_ORIGIN ?? "http://localhost:3000"}/thanh-toan-demo?order_id=${encodeURIComponent(orderId)}&kind=api&payment_stage=${stage}&expires=${expires}&signature=${signature}`;
  }

  /** attempt: MoMo rejects a reused orderId, so retries and renewals get "<id>-<attempt>-<ts>". */
  private async createMomoPaymentUrl(orderId: string, total: number, attempt?: "retry" | "renewal") {
    const partnerCode = process.env.MOMO_PARTNER_CODE?.trim() || "MOMO";
    const accessKey = process.env.MOMO_ACCESS_KEY?.trim() || "F8BBA842ECF85";
    const secretKey = process.env.MOMO_SECRET_KEY?.trim() || "K951B6PE1waDMi640xX08PD3vg6EkVlz";
    const endpoint = process.env.MOMO_ENDPOINT?.trim() || "https://test-payment.momo.vn/v2/gateway/api/create";
    const baseUrl = process.env.WEB_ORIGIN?.trim() || "http://localhost:3000";
    const apiUrl = process.env.API_PUBLIC_URL?.trim() || "http://localhost:4000";
    const requestId = `${partnerCode}${Date.now()}`;
    const orderInfo = `SmartQR api ${orderId}`;
    const redirectUrl = `${baseUrl}/thanh-toan-demo?order_id=${encodeURIComponent(orderId)}&kind=api&gateway=momo${attempt === "renewal" ? "&payment_stage=renewal" : ""}`;
    const ipnUrl = process.env.MOMO_IPN_URL?.trim() || `${apiUrl}/webhooks/momo`;
    const requestType = "payWithATM";
    const gatewayOrderId = attempt ? `${orderId}-${attempt}-${Date.now()}` : orderId;
    const extraData = "";
    const amount = String(Math.max(1000, Math.round(total)));
    const rawSignature = `accessKey=${accessKey}&amount=${amount}&extraData=${extraData}&ipnUrl=${ipnUrl}&orderId=${gatewayOrderId}&orderInfo=${orderInfo}&partnerCode=${partnerCode}&redirectUrl=${redirectUrl}&requestId=${requestId}&requestType=${requestType}`;
    const signature = crypto.createHmac("sha256", secretKey).update(rawSignature).digest("hex");
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ partnerCode, accessKey, requestId, amount, orderId: gatewayOrderId, orderInfo, redirectUrl, ipnUrl, extraData, requestType, signature, lang: "vi" }),
      signal: AbortSignal.timeout(10000)
    });
    const body = await response.json().catch(() => null) as { payUrl?: string; message?: string } | null;
    if (!response.ok || !body?.payUrl) throw new BadRequestException({ error: "momo_payment_failed", message: body?.message ?? "MoMo sandbox did not return a payment URL" });
    return body.payUrl;
  }
}
