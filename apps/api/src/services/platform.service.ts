import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { OrderType, Prisma, ProductType, RentalStatus, TicketOrderStatus, UserRole } from "@prisma/client";
import crypto from "crypto";
import QRCode from "qrcode";
import { AuthService, FULL_API_KEY_SCOPES } from "../security/auth.service";
import { ApiKeyScope } from "../security/api-key.decorator";
import { getGateKeyPairForTenant, signOfflineQrToken } from "../security/gate-signing";
import { gateRedisTenantId } from "../security/gate-tenant";
import { enableOfflineCapable, isOfflineCapable } from "../security/tenant";
import { ApiRentalDto, BuyProductDto, CreateExternalQrDto, ForgotPasswordDto, LoginDto, RegisterDto, RentalDto, ResetPasswordDto, ShowDto, UpdateApiKeyScopesDto, UpdateProfileDto, VerifyResetTokenDto, VerifyTicketDto } from "../dto";
import { MailService } from "./mail.service";
import { PayosMockService } from "./payos.mock";
import { ApiKeyIssuanceService } from "./api-key-issuance.service";
import { PrismaService } from "./prisma.service";
import { RedisService } from "./redis.service";
import { RealtimeGateway } from "./realtime.gateway";
import { parseCallbackUrl } from "./safe-http";
import { SystemSettingsService } from "./system-settings.service";
import { Signer } from "./show-ticket-signer.service";
import { getShowTicketPrice, isLegacyPromotion, validateEventTimes, validateStandardShowHasPaidTier } from "@smartqr/event-time-validation";

const INSTALL_FEE = 300000;
const PLATFORM_FEE_RATE = 0.05;
const API_PLAN_PRICES = { starter: 199000, business: 499000 };
const API_PLAN_QUOTAS = { starter: 5000, business: 30000 };
const API_PUBLIC_URL = process.env.API_PUBLIC_URL ?? `http://localhost:${process.env.PORT ?? 4000}`;
const GATE_USED_TTL_SECONDS = 60 * 60 * 24 * 400;
const TICKET_RESERVATION_MINUTES = 10;
const FREE_TICKET_ACCESS_SECONDS = 365 * 24 * 60 * 60;
const FREE_TICKET_CONTACT_LIMIT = 4;

function ticketAccessSignature(orderId: string, expires: number) {
  const secret = process.env.PAYMENT_LINK_SECRET ?? (process.env.NODE_ENV === "production" ? "" : "payment-link-dev-secret");
  if (!secret) throw new Error("PAYMENT_LINK_SECRET is required");
  return crypto.createHmac("sha256", secret).update(`free-ticket.${orderId}.${expires}`).digest("hex");
}

function freeTicketAccessUrl(orderId: string, showEndsAt: Date) {
  const expires = Math.floor((showEndsAt.getTime() + FREE_TICKET_ACCESS_SECONDS * 1000) / 1000);
  const query = new URLSearchParams({ order_id: orderId, kind: "ticket", free: "1", expires: String(expires), signature: ticketAccessSignature(orderId, expires) });
  return `${process.env.WEB_ORIGIN ?? "http://localhost:3000"}/thanh-toan-demo?${query}`;
}


function normalizeFreeEmail(value: string) {
  const email = value.trim().toLowerCase();
  const [local, domain] = email.split("@");
  return domain === "gmail.com" || domain === "googlemail.com" ? `${local.split("+")[0].replace(/\./g, "")}@gmail.com` : email;
}

function normalizeFreePhone(value: string) {
  const digits = value.replace(/\D/g, "");
  if (digits.startsWith("00")) return `+${digits.slice(2)}`;
  if (digits.startsWith("84")) return `+${digits}`;
  if (digits.startsWith("0")) return `+84${digits.slice(1)}`;
  return `+${digits}`;
}

function isValidEventImage(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2_100_000) return false;
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function toPublicLandingContent(value: Prisma.JsonValue | null) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const content: Record<string, unknown> = {};
  // @deprecated Keep reading the historical promotion model for existing shows.
  if (source.ticketModel === "show" || source.ticketModel === "promotion" || source.ticketModel === "free") content.ticketModel = source.ticketModel;
  // @deprecated Historical promotion landing content remains visible to buyers.
  if (source.ticketModel === "promotion" && typeof source.promotionDescription === "string") content.promotionDescription = source.promotionDescription.slice(0, 240);
  if (Array.isArray(source.banners)) content.banners = source.banners.filter(isValidEventImage).slice(0, 5);
  if (typeof source.heroOverlay === "number" && Number.isFinite(source.heroOverlay)) content.heroOverlay = Math.min(80, Math.max(15, source.heroOverlay));
  if (Array.isArray(source.highlights)) content.highlights = source.highlights
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
    .filter(item => typeof item.title === "string" && typeof item.description === "string")
    .slice(0, 4)
    .map(item => ({ title: (item.title as string).slice(0, 80), description: (item.description as string).slice(0, 180) }));
  for (const [key, limit] of [["lineup", 1000], ["organizer", 180], ["ctaLabel", 40], ["heroTagline", 100], ["experienceTitle", 80], ["galleryTitle", 80], ["ticketSectionTitle", 80]] as const) {
    if (typeof source[key] === "string") content[key] = (source[key] as string).slice(0, limit);
  }
  if (Array.isArray(source.ticketTiers)) content.ticketTiers = source.ticketTiers
    .filter((tier): tier is Record<string, unknown> => Boolean(tier) && typeof tier === "object" && !Array.isArray(tier))
    .filter(tier => typeof tier.id === "string" && typeof tier.name === "string" && Number.isSafeInteger(Number(tier.price)) && Number(tier.price) >= 0)
    .slice(0, 6)
    .map(tier => ({
      id: (tier.id as string).slice(0, 40),
      name: (tier.name as string).slice(0, 40),
      price: tier.price,
      ...(source.ticketModel !== "promotion" && Number.isSafeInteger(Number(tier.originalPrice)) && Number(tier.originalPrice) > Number(tier.price) ? { originalPrice: Number(tier.originalPrice) } : {}),
      ...(typeof tier.badge === "string" ? { badge: tier.badge.slice(0, 50) } : {}),
      benefits: Array.isArray(tier.benefits) ? tier.benefits.filter((benefit): benefit is string => typeof benefit === "string").slice(0, 8).map(benefit => benefit.slice(0, 120)) : []
    }));
  return content;
}

function validateShowContent(dto: ShowDto) {
  const name = dto.name.trim();
  const description = (dto.description ?? "").trim();
  const location = dto.location.trim();
  const payoutAccount = dto.payout_account?.account;
  if (name.length < 2 || name.length > 100) throw new BadRequestException("Show name must contain 2 to 100 characters");
  if (description.length < 10 || description.length > 600) throw new BadRequestException("Description must contain 10 to 600 characters");
  if (location.length < 2 || location.length > 180) throw new BadRequestException("Location must contain 2 to 180 characters");
  if (!/^#[0-9a-f]{6}$/i.test(dto.theme_color)) throw new BadRequestException("Theme color must be a six-digit hex color");
  if (!Number.isSafeInteger(dto.ticket_price) || dto.ticket_price < 0 || dto.ticket_price > 1_000_000_000) throw new BadRequestException("Ticket price is outside the allowed range");
  if (!Number.isSafeInteger(dto.total_tickets) || dto.total_tickets < 1 || dto.total_tickets > 1_000_000) throw new BadRequestException("Ticket quantity is outside the allowed range");
  const landing = dto.landing_content ?? {};
  const serializedLength = JSON.stringify(landing).length + (dto.banner?.length ?? 0);
  if (serializedLength > 7_500_000) throw new BadRequestException("Show content and images exceed the upload size limit");
  if (dto.banner && !isValidEventImage(dto.banner)) throw new BadRequestException("Banner must be an HTTP(S) image URL or PNG, JPG, or WebP image");
  if (landing.banners !== undefined) {
    if (!Array.isArray(landing.banners) || landing.banners.length > 5 || landing.banners.some(image => !isValidEventImage(image))) throw new BadRequestException("A show can have up to 5 valid banner images");
  }
  if (landing.heroOverlay !== undefined && (typeof landing.heroOverlay !== "number" || !Number.isInteger(landing.heroOverlay) || landing.heroOverlay < 15 || landing.heroOverlay > 80)) throw new BadRequestException("Hero overlay must be between 15 and 80 percent");
  if (landing.highlights !== undefined) {
    if (!Array.isArray(landing.highlights) || landing.highlights.length > 4 || landing.highlights.some(item => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return true;
      const highlight = item as Record<string, unknown>;
      return typeof highlight.title !== "string" || highlight.title.length > 80 || typeof highlight.description !== "string" || highlight.description.length > 180;
    })) throw new BadRequestException("Show highlights are invalid or exceed their limits");
  }
  for (const [field, limit] of [["promotionDescription", 240], ["lineup", 1000], ["organizer", 180], ["ctaLabel", 40], ["heroTagline", 100], ["experienceTitle", 80], ["galleryTitle", 80], ["ticketSectionTitle", 80]] as const) {
    const value = landing[field];
    if (value !== undefined && (typeof value !== "string" || value.length > limit)) throw new BadRequestException(`${field} is invalid or too long`);
  }
  if (landing.ticketModel !== undefined && !["show", "free"].includes(String(landing.ticketModel))) throw new BadRequestException("Ticket model is invalid");
  if (landing.ticketModel !== undefined && !Array.isArray(landing.ticketTiers)) throw new BadRequestException("Selected ticket models require at least one ticket tier");
  if (landing.ticketTiers !== undefined) {
    if (!Array.isArray(landing.ticketTiers) || landing.ticketTiers.length < 1 || landing.ticketTiers.length > 6) throw new BadRequestException("A show must have 1 to 6 ticket tiers");
    const ids = new Set<string>();
    for (const tier of landing.ticketTiers) {
      if (!tier || typeof tier !== "object" || Array.isArray(tier)) throw new BadRequestException("Ticket tier is invalid");
      const item = tier as Record<string, unknown>;
      if (typeof item.id !== "string" || !/^[a-z0-9-]{1,40}$/.test(item.id) || ids.has(item.id)) throw new BadRequestException("Ticket tier IDs must be unique lowercase identifiers");
      ids.add(item.id);
      if (typeof item.name !== "string" || item.name.trim().length < 1 || item.name.length > 40) throw new BadRequestException("Ticket tier name must contain 1 to 40 characters");
      if (typeof item.price !== "number" || !Number.isSafeInteger(item.price) || item.price < 0 || item.price > 1_000_000_000) throw new BadRequestException("Ticket tier price is outside the allowed range");
      if (item.originalPrice !== undefined && (typeof item.originalPrice !== "number" || !Number.isSafeInteger(item.originalPrice) || item.originalPrice <= item.price || item.originalPrice > 1_000_000_000)) throw new BadRequestException("Ticket tier original price must exceed its sale price");
      if (item.badge !== undefined && (typeof item.badge !== "string" || item.badge.length > 50)) throw new BadRequestException("Ticket tier badge is too long");
      if (!Array.isArray(item.benefits) || item.benefits.length > 8 || item.benefits.some(benefit => typeof benefit !== "string" || benefit.length > 120)) throw new BadRequestException("Ticket tier benefits are invalid");
    }
    const model = landing.ticketModel;
    const ticketTiers = landing.ticketTiers as Array<Record<string, unknown>>;
    if (model === "free" && (dto.ticket_price !== 0 || ticketTiers.some(tier => tier.price !== 0 || tier.originalPrice !== undefined))) throw new BadRequestException("Free ticket campaigns must have zero-priced tiers without original prices");
    if (model !== undefined && ticketTiers[0] && ticketTiers[0].price !== dto.ticket_price) throw new BadRequestException("Default ticket price must match the first ticket tier");
  }
  const paidTierValidation = validateStandardShowHasPaidTier((landing.ticketModel ?? "show") as "show" | "free", Array.isArray(landing.ticketTiers) ? landing.ticketTiers as Array<{ price?: unknown }> : undefined);
  if (!paidTierValidation.valid) throw new BadRequestException({ errors: paidTierValidation.errors });
  const hasPaidTicket = dto.ticket_price > 0 || (Array.isArray(landing.ticketTiers) && landing.ticketTiers.some((tier: unknown) => Boolean(tier) && typeof tier === "object" && Number((tier as Record<string, unknown>).price) > 0));
  if (hasPaidTicket && (typeof payoutAccount !== "string" || !/^\d{6,20}$/.test(payoutAccount.trim()))) throw new BadRequestException("Demo payout account must contain 6 to 20 digits");
}

@Injectable()
export class PlatformService {
  private readonly logger = new Logger(PlatformService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly redis: RedisService,
    private readonly realtime: RealtimeGateway,
    private readonly payos: PayosMockService,
    private readonly settings: SystemSettingsService,
    private readonly keys: ApiKeyIssuanceService,
    private readonly mail: MailService,
    private readonly ticketSigner: Signer
  ) {}

  async register(dto: RegisterDto) {
    const existing = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (existing) throw new BadRequestException("Email da ton tai");
    const user = await this.prisma.user.create({
      data: { email: dto.email, passwordHash: await this.auth.hashPassword(dto.password), role: UserRole.CUSTOMER },
      select: { id: true, email: true, role: true }
    });
    const token = await this.auth.signJwt({ sub: user.id, email: user.email, role: user.role }, 60 * 60 * 24);
    return { user: this.authUser(user), access_token: token };
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email }, select: { id: true, email: true, role: true, passwordHash: true } });
    if (!user || !(await this.auth.comparePassword(dto.password, user.passwordHash))) {
      throw new UnauthorizedException("Email hoac mat khau khong dung");
    }
    const token = await this.auth.signJwt({ sub: user.id, email: user.email, role: user.role }, 60 * 60 * 24);
    return { user: this.authUser(user), access_token: token };
  }

  googleLoginUrl() {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) throw new BadRequestException("Google OAuth chÆ°a Ä‘Æ°á»£c cáº¥u hÃ¬nh");
    const redirectUri = process.env.GOOGLE_REDIRECT_URI ?? `${API_PUBLIC_URL}/auth/google/callback`;
    return `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${encodeURIComponent("openid email profile")}&access_type=offline&prompt=select_account`;
  }

  async googleCallback(code: string) {
    const clientId = process.env.GOOGLE_CLIENT_ID; const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    const redirectUri = process.env.GOOGLE_REDIRECT_URI ?? `${API_PUBLIC_URL}/auth/google/callback`;
    if (!clientId || !clientSecret) throw new BadRequestException("Thiáº¿u GOOGLE_CLIENT_ID hoáº·c GOOGLE_CLIENT_SECRET");
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" }) });
    if (!tokenResponse.ok) throw new UnauthorizedException("KhÃ´ng thá»ƒ xÃ¡c thá»±c Google");
    const tokens = await tokenResponse.json() as { access_token?: string }; if (!tokens.access_token) throw new UnauthorizedException("Google khÃ´ng tráº£ vá» access token");
    const response = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${tokens.access_token}` } });
    if (!response.ok) throw new UnauthorizedException("KhÃ´ng láº¥y Ä‘Æ°á»£c thÃ´ng tin tÃ i khoáº£n Google");
    const profile = await response.json() as { email?: string; name?: string; picture?: string; email_verified?: boolean };
    if (!profile.email || profile.email_verified === false) throw new UnauthorizedException("Email Google chÆ°a Ä‘Æ°á»£c xÃ¡c thá»±c");
    const email = profile.email.toLowerCase().trim();
    const user = await this.prisma.user.upsert({ where: { email }, update: { ...(profile.name ? { fullName: profile.name } : {}), ...(profile.picture ? { avatarUrl: profile.picture } : {}) }, create: { email, passwordHash: await this.auth.hashPassword(crypto.randomBytes(32).toString("hex")), fullName: profile.name, avatarUrl: profile.picture, role: UserRole.CUSTOMER }, select: { id: true, email: true, role: true } });
    return { user: this.authUser(user), access_token: await this.auth.signJwt({ sub: user.id, email: user.email, role: user.role }, 60 * 60 * 24) };
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const email = dto.email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      return { success: true, message: "Náº¿u Ä‘á»‹a chá»‰ email tá»“n táº¡i trong há»‡ thá»‘ng, hÆ°á»›ng dáº«n khÃ´i phá»¥c máº­t kháº©u Ä‘Ã£ Ä‘Æ°á»£c gá»­i Ä‘áº¿n há»™p thÆ° cá»§a báº¡n." };
    }
    const token = crypto.randomBytes(32).toString("hex");
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const ttlSeconds = 15 * 60;
    await this.redis.set(`auth:reset:token:${token}`, JSON.stringify({ userId: user.id, email }), ttlSeconds);
    await this.redis.set(`auth:reset:otp:${email}`, JSON.stringify({ token, otp, userId: user.id }), ttlSeconds);

    await this.mail.sendPasswordResetEmail(user.email, token, otp);
    return { success: true, message: "ÄÃ£ gá»­i liÃªn káº¿t vÃ  mÃ£ xÃ¡c thá»±c Ä‘áº·t láº¡i máº­t kháº©u Ä‘áº¿n email cá»§a báº¡n." };
  }

  async verifyResetToken(dto: VerifyResetTokenDto) {
    if (dto.token) {
      const dataStr = await this.redis.get(`auth:reset:token:${dto.token}`);
      if (dataStr) {
        const data = JSON.parse(dataStr) as { userId: string; email: string };
        return { valid: true, email: data.email };
      }
    }
    if (dto.email && dto.otp) {
      const email = dto.email.toLowerCase().trim();
      const dataStr = await this.redis.get(`auth:reset:otp:${email}`);
      if (dataStr) {
        const data = JSON.parse(dataStr) as { token: string; otp: string; userId: string };
        if (data.otp === dto.otp.trim()) {
          return { valid: true, email, token: data.token };
        }
      }
    }
    throw new BadRequestException("MÃ£ xÃ¡c thá»±c hoáº·c liÃªn káº¿t khÃ´i phá»¥c khÃ´ng há»£p lá»‡ hoáº·c Ä‘Ã£ háº¿t háº¡n (15 phÃºt).");
  }

  async resetPassword(dto: ResetPasswordDto) {
    let targetUserId: string | null = null;
    let targetEmail: string | null = null;

    if (dto.token) {
      const dataStr = await this.redis.get(`auth:reset:token:${dto.token}`);
      if (dataStr) {
        const data = JSON.parse(dataStr) as { userId: string; email: string };
        targetUserId = data.userId;
        targetEmail = data.email;
      }
    }

    if (!targetUserId && dto.email && dto.otp) {
      const email = dto.email.toLowerCase().trim();
      const dataStr = await this.redis.get(`auth:reset:otp:${email}`);
      if (dataStr) {
        const data = JSON.parse(dataStr) as { token: string; otp: string; userId: string };
        if (data.otp === dto.otp.trim()) {
          targetUserId = data.userId;
          targetEmail = email;
        }
      }
    }

    if (!targetUserId) {
      throw new BadRequestException("MÃ£ xÃ¡c thá»±c hoáº·c liÃªn káº¿t khÃ´i phá»¥c khÃ´ng há»£p lá»‡ hoáº·c Ä‘Ã£ háº¿t háº¡n (15 phÃºt).");
    }

    const passwordHash = await this.auth.hashPassword(dto.password);
    await this.prisma.user.update({
      where: { id: targetUserId },
      data: { passwordHash }
    });

    if (dto.token) await this.redis.del(`auth:reset:token:${dto.token}`);
    if (targetEmail) await this.redis.del(`auth:reset:otp:${targetEmail}`);

    if (targetEmail) {
      void this.mail.sendPasswordChangedSuccessEmail(targetEmail);
    }

    return { success: true, message: "Máº­t kháº©u cá»§a báº¡n Ä‘Ã£ Ä‘Æ°á»£c cáº­p nháº­t thÃ nh cÃ´ng. Vui lÃ²ng Ä‘Äƒng nháº­p vá»›i máº­t kháº©u má»›i." };
  }

  async me(token: string) {
    const decoded = await this.auth.verifyJwt<{ sub: string; email: string; role: string; jti: string }>(token);
    const user = await this.prisma.user.findUnique({
      where: { id: decoded.sub },
      select: { id: true, email: true, role: true, fullName: true, phone: true, addressLine: true, provinceName: true, provinceCode: true, districtName: true, districtCode: true, wardName: true, wardCode: true }
    });
    if (!user) throw new UnauthorizedException("Tai khoan khong con ton tai");
    return { user: this.profileUser(user) };
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    const profileFields: Array<keyof UpdateProfileDto> = [
      "email", "password", "fullName", "phone", "addressLine", "provinceName", "provinceCode",
      "districtName", "districtCode", "wardName", "wardCode"
    ];
    if (!profileFields.some((field) => dto[field] !== undefined)) {
      throw new BadRequestException("No profile changes provided");
    }
    const data: Prisma.UserUpdateInput = {};
    if (dto.email) {
      const existing = await this.prisma.user.findUnique({ where: { email: dto.email } });
      if (existing && existing.id !== userId) throw new BadRequestException("Email da ton tai");
      data.email = dto.email;
    }
    if (dto.password) data.passwordHash = await this.auth.hashPassword(dto.password);
    const addressFields = [
      "fullName", "phone", "addressLine", "provinceName", "provinceCode",
      "districtName", "districtCode", "wardName", "wardCode"
    ] as const;
    for (const field of addressFields) {
      if (dto[field] !== undefined) data[field] = dto[field]?.trim() || null;
    }
    const user = await this.prisma.user.update({
      where: { id: userId }, data,
      select: { id: true, email: true, role: true, fullName: true, phone: true, addressLine: true, provinceName: true, provinceCode: true, districtName: true, districtCode: true, wardName: true, wardCode: true }
    });
    const token = await this.auth.signJwt({ sub: user.id, email: user.email, role: user.role }, 60 * 60 * 24);
    return { user: this.profileUser(user), access_token: token };
  }

  async logout(token: string) {
    return this.auth.revokeJwt(token);
  }

  async products() {
    const cached = await this.redis.get("cache:products");
    if (cached) return JSON.parse(cached);
    const products = await this.prisma.product.findMany({ orderBy: { priceSell: "asc" } });
    await this.redis.set("cache:products", JSON.stringify(products), 60 * 5);
    return products;
  }

  async buyProduct(productId: string, dto: BuyProductDto, userId: string) {
    const result = await this.prisma.$transaction(async tx => {
      const product = await tx.product.findUnique({ where: { id: productId } });
      if (!product) throw new NotFoundException("Product not found");
      const reserved = await tx.product.updateMany({ where: { id: productId, stock: { gte: dto.quantity } }, data: { stock: { decrement: dto.quantity } } });
      if (!reserved.count) throw new BadRequestException("Khong du ton kho");
      const total = product.priceSell * dto.quantity;
      const order = await tx.rentalOrder.create({
        data: { userId, productId, type: OrderType.BUY, duration: 0, quantity: dto.quantity, rentFee: 0, depositFee: 0, installFee: 0, total, status: RentalStatus.PENDING, shippingAddress: dto.shipping_address as Prisma.InputJsonValue, gateIds: [] }
      });
      return { order, total, productName: product.name };
    });
    const { order, total, productName } = result;
    const paymentMethod = dto.payment_method ?? "payos_demo";
    const payment = await this.payos.createPaymentLink({ orderId: order.id, amount: total, kind: "rental", method: paymentMethod });
    if (paymentMethod === "payos_demo") setTimeout(() => void this.markRentalPaid(order.id).catch(error => this.logger.error("Demo rental payment failed", error)), 5000);
    await this.redis.del("cache:products");

    void this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } }).then(u => {
      if (u?.email) {
        void this.mail.sendOrderCreatedEmail({
          email: u.email,
          orderId: order.id,
          orderType: "BUY",
          productName,
          quantity: dto.quantity,
          total,
          paymentUrl: payment.paymentUrl,
          shippingAddress: dto.shipping_address as Record<string, unknown>
        });
      }
    });

    return { order_id: order.id, payment_demo_url: payment.paymentUrl, total };
  }

  async createRental(dto: RentalDto, userId: string) {
    if (!dto.agree_damage_terms) throw new BadRequestException("Must agree to damage terms");
    const isRent = dto.type === "rent";
    const startDate = isRent ? new Date(`${dto.start_date ?? ""}T00:00:00.000Z`) : null;
    if (isRent && (!dto.start_date || !startDate || Number.isNaN(startDate.getTime()) || startDate <= new Date())) {
      throw new BadRequestException("NgÃ y báº¯t Ä‘áº§u thuÃª pháº£i lÃ  ngÃ y trong tÆ°Æ¡ng lai");
    }
    if (isRent && ![1, 3, 12].includes(dto.duration)) throw new BadRequestException("Duration must be 1, 3, or 12 months");
    const depositPercent = isRent ? 10 : 0;
    const result = await this.prisma.$transaction(async tx => {
      const product = await tx.product.findUnique({ where: { id: dto.product_id } });
      if (!product) throw new NotFoundException("Product not found");
      if (isRent && (product.productType === "LINH_KIEN" || product.productType === "THIET_BI_BAN" || product.type === ProductType.COMPONENT)) {
        throw new BadRequestException("Only rental equipment can be rented");
      }
      if (isRent && product.priceRentMonth <= 0) throw new BadRequestException("Product is not available for rent");
      const reserved = await tx.product.updateMany({ where: { id: dto.product_id, stock: { gte: dto.quantity } }, data: { stock: { decrement: dto.quantity } } });
      if (!reserved.count) throw new BadRequestException("Khong du ton kho");
      const rentFee = isRent ? product.priceRentMonth * dto.duration * dto.quantity : 0;
      const sellFee = isRent ? 0 : product.priceSell * dto.quantity;
      const installFee = isRent ? INSTALL_FEE : 0;
      const total = rentFee + installFee + sellFee;
      const depositAmount = isRent ? Math.round(total * depositPercent / 100) : 0;
      const depositFee = depositAmount;
      const paymentDueAt = startDate ? new Date(startDate.getTime() - 24 * 60 * 60 * 1000) : null;
      const order = await tx.rentalOrder.create({
      data: { userId, productId: product.id, type: isRent ? OrderType.RENT : OrderType.BUY, duration: dto.duration, quantity: dto.quantity, rentFee, depositFee, installFee, total, startDate, paymentDueAt, depositAmount, depositPercent, remainingAmount: Math.max(0, total - depositAmount), remainingPaymentStatus: isRent && total > depositAmount ? "PENDING" : "NOT_REQUIRED", shippingAddress: dto.shipping_address as Prisma.InputJsonValue, gateIds: [], status: RentalStatus.PENDING }
      });
      return { order, rentFee, depositFee, sellFee, installFee, total, depositAmount, paymentDueAt, productName: product.name };
    });
    const { order, rentFee, depositFee, sellFee, installFee, total, depositAmount, paymentDueAt, productName } = result;
    await this.redis.del("cache:products");
    const paymentMethod = dto.payment_method ?? "payos_demo";
    const payment = await this.payos.createPaymentLink({ orderId: order.id, amount: isRent ? depositAmount : total, kind: "rental", method: paymentMethod, stage: "initial" });

    void this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } }).then(u => {
      if (u?.email) {
        void this.mail.sendOrderCreatedEmail({
          email: u.email,
          orderId: order.id,
          orderType: isRent ? "RENT" : "BUY",
          productName,
          quantity: dto.quantity,
          duration: isRent ? dto.duration : undefined,
          depositAmount: isRent ? depositAmount : undefined,
          total,
          paymentUrl: payment.paymentUrl,
          shippingAddress: dto.shipping_address as Record<string, unknown>
        });
      }
    });
    return {
      order_id: order.id,
      payment_demo_url: payment.paymentUrl,
      breakdown: {
        rent_fee: rentFee,
        deposit_fee: depositFee,
        install_fee: installFee,
        sell_fee: sellFee,
        total,
        deposit_amount: depositAmount,
        deposit_percent: depositPercent,
        payment_due_at: paymentDueAt?.toISOString() ?? null,
        start_date: startDate?.toISOString() ?? null
      }
    };
  }

  async listRentals(userId: string) {
    return this.prisma.rentalOrder.findMany({
      where: { userId },
      include: { product: true },
      orderBy: { createdAt: "desc" }
    });
  }

  async getRental(id: string, userId: string) {
    const order = await this.prisma.rentalOrder.findFirst({
      where: { id, userId },
      include: { product: true }
    });
    if (!order) throw new NotFoundException("Rental not found");
    return order;
  }

  async createPayosDemoQr(orderId: string, kind: "rental" | "ticket" | "api", stage: "initial" | "remaining" | "renewal") {
    let amount: number;
    if (kind === "rental") {
      const order = await this.prisma.rentalOrder.findUnique({ where: { id: orderId }, select: { type: true, total: true, depositAmount: true, remainingAmount: true } });
      if (!order) throw new NotFoundException("Payment order not found");
      amount = stage === "remaining" ? order.remainingAmount : order.type === OrderType.RENT ? order.depositAmount : order.total;
    } else if (kind === "ticket") {
      const order = await this.prisma.ticketOrder.findUnique({ where: { id: orderId }, select: { totalAmount: true } });
      if (!order) throw new NotFoundException("Payment order not found");
      amount = order.totalAmount;
    } else {
      const order = await this.prisma.apiRentalOrder.findUnique({ where: { id: orderId }, select: { total: true, pendingRenewalAmount: true } });
      if (!order) throw new NotFoundException("Payment order not found");
      amount = stage === "renewal" ? order.pendingRenewalAmount ?? 0 : order.total;
    }
    if (!Number.isInteger(amount) || amount < 1) throw new BadRequestException("Payment amount is invalid");

    const configuredBank = process.env.PAYOS_RECEIVER_BANK_NAME?.trim();
    const configuredAccountNumber = process.env.PAYOS_RECEIVER_ACCOUNT_NUMBER?.trim();
    if (Boolean(configuredBank) !== Boolean(configuredAccountNumber)) {
      throw new BadRequestException({ error: "payment_receiver_not_configured", message: "Cáº§n cáº¥u hÃ¬nh Ä‘á»“ng thá»i PAYOS_RECEIVER_BANK_NAME vÃ  PAYOS_RECEIVER_ACCOUNT_NUMBER." });
    }
    if (!configuredBank || !configuredAccountNumber) {
      throw new BadRequestException({ error: "payment_receiver_not_configured", message: "Cáº§n cáº¥u hÃ¬nh PAYOS_RECEIVER_BANK_NAME vÃ  PAYOS_RECEIVER_ACCOUNT_NUMBER trong apps/api/.env Ä‘á»ƒ táº¡o mÃ£ VietQR." });
    }

    return this.payos.createVietQrImage({
      bankName: configuredBank,
      accountNumber: configuredAccountNumber,
      accountName: process.env.PAYOS_RECEIVER_ACCOUNT_NAME?.trim() ?? "",
      amount,
      orderId
    });
  }

  async getPayosDemoInfo(orderId: string, kind: "rental" | "ticket" | "api", stage: "initial" | "remaining" | "renewal") {
    let amount = 0;
    if (kind === "rental") { const o = await this.prisma.rentalOrder.findUnique({ where: { id: orderId }, select: { type: true, total: true, depositAmount: true, remainingAmount: true } }); if (!o) throw new NotFoundException("Payment order not found"); amount = stage === "remaining" ? o.remainingAmount : o.type === OrderType.RENT ? o.depositAmount : o.total; }
    else if (kind === "ticket") { const o = await this.prisma.ticketOrder.findUnique({ where: { id: orderId }, select: { totalAmount: true } }); if (!o) throw new NotFoundException("Payment order not found"); amount = o.totalAmount; }
    else { const o = await this.prisma.apiRentalOrder.findUnique({ where: { id: orderId }, select: { total: true, pendingRenewalAmount: true } }); if (!o) throw new NotFoundException("Payment order not found"); amount = stage === "renewal" ? o.pendingRenewalAmount ?? 0 : o.total; }
    return { bank_name: process.env.PAYOS_RECEIVER_BANK_NAME?.trim() ?? "", account_number: process.env.PAYOS_RECEIVER_ACCOUNT_NUMBER?.trim() ?? "", account_name: process.env.PAYOS_RECEIVER_ACCOUNT_NAME?.trim() ?? "", amount };
  }

  async createRemainingRentalPayment(id: string, userId: string, method: "payos_demo" | "momo" = "payos_demo") {
    const order = await this.prisma.rentalOrder.findFirst({ where: { id, userId } });
    if (!order) throw new NotFoundException("Rental not found");
    if (order.type !== OrderType.RENT) throw new ForbiddenException("Only rental orders can pay remaining balance");
    const remaining = order.remainingAmount;
    if (!remaining) throw new BadRequestException("Rental has no remaining balance");
    const paymentWindow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    if (order.startDate && order.startDate > paymentWindow) {
      throw new BadRequestException("Chi duoc thanh toan phan con lai trong vong 24 gio truoc ngay thue");
    }
    const payment = await this.payos.createPaymentLink({ orderId: order.id, amount: remaining, kind: "rental", method, stage: "remaining", gatewayOrderId: method === "momo" ? `${order.id}-remaining-${Date.now()}` : undefined });
    if (payment) setTimeout(() => void this.markRentalPaid(order.id).catch(error => this.logger.error("Demo rental payment failed", error)), 5000);
    return { order_id: order.id, payment_demo_url: payment.paymentUrl, remaining_amount: remaining };
  }

  async confirmRemainingPaymentDemo(id: string, userId: string) {
    const order = await this.prisma.rentalOrder.findFirst({ where: { id, userId } });
    if (!order || order.type !== OrderType.RENT) throw new NotFoundException("Rental not found");
    return this.markRentalPaid(id, "remaining");
  }

  async createShow(dto: ShowDto, userId: string) {
    if (dto.landing_content?.ticketModel === "promotion") {
      throw new BadRequestException("Vé khuyến mãi đã chuyển sang mục Chiến dịch voucher.");
    }
    const tiers = Array.isArray(dto.landing_content?.ticketTiers) ? dto.landing_content.ticketTiers as Array<Record<string, unknown>> : [];
    const timeValidation = validateEventTimes({
      startAt: dto.start_at,
      endAt: dto.end_at,
      saleStartAt: dto.sale_start_at,
      saleEndAt: dto.sale_end_at,
      ticketModel: dto.landing_content?.ticketModel as "show" | "free" | undefined
    });
    if (!timeValidation.valid) throw new BadRequestException({ errors: timeValidation.errors });
    validateShowContent(dto);
    const name = dto.name.trim();
    const description = (dto.description ?? "").trim();
    const location = dto.location.trim();
    const slug = await this.uniqueSlug(name);
    const show = await this.prisma.show.create({
      data: {
        ownerId: userId,
        slug,
        name,
        description,
        bannerUrl: dto.banner || "https://images.unsplash.com/photo-1540039155733-5bb30b53aa14?auto=format&fit=crop&w=1600&q=80",
        landingContent: (dto.landing_content ?? undefined) as Prisma.InputJsonValue | undefined,
        themeColor: dto.theme_color,
        location,
        startAt: new Date(dto.start_at),
        endAt: new Date(dto.end_at),
        saleStartAt: dto.sale_start_at ? new Date(dto.sale_start_at) : null,
        saleEndAt: dto.sale_end_at ? new Date(dto.sale_end_at) : null,
        // @deprecated Legacy columns remain readable but are never set by new show creation.
        promoStartAt: null,
        promoEndAt: null,
        ticketPrice: dto.ticket_price,
        totalTickets: dto.total_tickets,
        payoutAccount: { account: String(dto.payout_account?.account ?? "0000000000").trim(), bank: "DEMO Bank" } as Prisma.InputJsonValue,
        status: "DRAFT",
        offlineKeyStatus: "PENDING"
      }
    });
    try {
      await enableOfflineCapable(this.prisma, userId, userId);
      await getGateKeyPairForTenant(this.prisma, userId);
      await this.prisma.show.update({ where: { id: show.id }, data: { offlineKeyStatus: "READY" } });
    } catch (error) {
      this.logger.warn(error instanceof Error ? error.message : "Cannot prepare offline gate keys for show");
      await this.prisma.show.update({ where: { id: show.id }, data: { offlineKeyStatus: "FAILED" } });
    }
    return {
      show_id: show.id,
      public_url: `/e/${show.slug}`,
      embed_code: `<iframe src="${process.env.WEB_ORIGIN ?? "http://localhost:3000"}/e/${show.slug}" width="100%" height="720"></iframe>`
    };
  }

  async retryShowOfflineKey(showId: string) {
    const show = await this.prisma.show.findUnique({ where: { id: showId }, select: { id: true, ownerId: true, offlineKeyStatus: true } });
    if (!show) throw new NotFoundException("Show not found");
    await this.prisma.show.update({ where: { id: showId }, data: { offlineKeyStatus: "PENDING" } });
    try {
      await enableOfflineCapable(this.prisma, show.ownerId, show.ownerId);
      await getGateKeyPairForTenant(this.prisma, show.ownerId);
      return await this.prisma.show.update({ where: { id: showId }, data: { offlineKeyStatus: "READY" } });
    } catch (error) {
      await this.prisma.show.update({ where: { id: showId }, data: { offlineKeyStatus: "FAILED" } });
      throw error;
    }
  }

  async updateShowBanner(id: string, userId: string, banner: string) {
    if (!isValidEventImage(banner)) throw new BadRequestException("Banner must be an HTTP(S) image URL or PNG, JPG, or WebP image");
    const show = await this.prisma.show.findFirst({ where: { id, ownerId: userId }, select: { id: true, slug: true, landingContent: true } });
    if (!show) throw new NotFoundException("Show not found");
    const current = show.landingContent && typeof show.landingContent === "object" && !Array.isArray(show.landingContent)
      ? show.landingContent as Record<string, unknown>
      : {};
    const banners = Array.isArray(current.banners) ? current.banners : [];
    const landingContent = { ...current, banners: [banner, ...banners.filter(item => item !== banner).slice(0, 4)] };
    await this.prisma.show.update({ where: { id: show.id }, data: { bannerUrl: banner, landingContent: landingContent as Prisma.InputJsonValue } });
    await this.redis.del(`cache:show:v2:${show.slug}`);
    return { show_id: show.id, banner_url: banner };
  }

  async endShow(id: string, userId: string) {
    const result = await this.prisma.show.updateMany({ where: { id, ownerId: userId }, data: { status: "ENDED" } });
    if (!result.count) throw new NotFoundException("Show not found");
    return this.prisma.show.findUnique({
      where: { id },
      select: { id: true, slug: true, name: true, status: true, soldTickets: true, totalTickets: true, startAt: true, endAt: true }
    });
  }

  async revealShowTickets(userId: string, showId: string, orderId: string, password: string) {
    const order = await this.prisma.ticketOrder.findFirst({
      where: { id: orderId, showId, show: { ownerId: userId } },
      select: {
        id: true,
        status: true,
        quantity: true,
        totalAmount: true,
        payoutAmount: true,
        buyerName: true,
        buyerEmail: true,
        buyerPhone: true,
        buyerNote: true,
        createdAt: true,
        show: { select: { id: true, name: true, slug: true, startAt: true, location: true } },
        tickets: { select: { id: true, qrJwt: true, qrOfflineJwt: true, isUsed: true } }
      }
    });
    if (!order) throw new NotFoundException({ error: "ticket_order_not_found", message: "Ticket order not found" });

    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
    if (!user || !(await this.auth.comparePassword(password, user.passwordHash))) {
      throw new ForbiddenException({ error: "reauth_failed", message: "Account password is invalid" });
    }

    return { order };
  }

  async createShowScanKey(showId: string, userId: string) {
    const issued = await this.prisma.$transaction(tx => this.keys.issueKey({
      userId,
      showId,
      scopes: ["ticket:verify"],
      source: "self",
      tx
    }));
    return { api_key_once: issued.api_key_once, show_id: showId, key_prefix: issued.key.prefix };
  }

  async returnRental(id: string, userId: string) {
    const order = await this.prisma.rentalOrder.findFirst({ where: { id, userId }, select: { id: true, productId: true, quantity: true, status: true, type: true } });
    if (!order) throw new NotFoundException("Rental not found");
    if (order.status !== RentalStatus.ACTIVE) throw new ForbiddenException({ error: "rental_not_active", message: "Only active rentals can be returned" });
    if (order.type !== OrderType.RENT) throw new ForbiddenException({ error: "not_rental_order", message: "Only rental orders can be returned" });
    const returned = await this.prisma.$transaction(async tx => {
      const result = await tx.rentalOrder.updateMany({ where: { id, userId, status: RentalStatus.ACTIVE }, data: { status: RentalStatus.RETURNED } });
      if (!result.count) throw new ForbiddenException({ error: "rental_not_active", message: "Only active rentals can be returned" });
      await tx.product.update({ where: { id: order.productId }, data: { stock: { increment: order.quantity } } });
      return tx.rentalOrder.findUnique({ where: { id } });
    });
    await this.redis.del("cache:products");
    return returned;
  }

  async getShow(slug: string) {
    const cacheKey = `cache:show:v2:${slug}`;
    const cached = await this.redis.get(cacheKey);
    if (cached) return JSON.parse(cached);
    const show = await this.prisma.show.findUnique({
      where: { slug },
      select: {
        slug: true, name: true, description: true, bannerUrl: true, themeColor: true, landingContent: true,
        location: true, startAt: true, endAt: true, saleStartAt: true, saleEndAt: true, promoStartAt: true, promoEndAt: true, approvedAt: true, createdAt: true, ticketPrice: true, totalTickets: true, soldTickets: true,
        status: true
      }
    });
    if (!show) throw new NotFoundException("Show not found");
    if (show.status === "DRAFT") throw new NotFoundException("Show is awaiting approval");
    const publicShow = {
      slug: show.slug,
      name: show.name,
      description: show.description,
      bannerUrl: show.bannerUrl,
      themeColor: show.themeColor,
      landingContent: toPublicLandingContent(show.landingContent),
      location: show.location,
      startAt: show.startAt,
      endAt: show.endAt,
      saleStartAt: show.saleStartAt ?? show.approvedAt ?? show.createdAt,
      saleEndAt: show.saleEndAt,
      promoStartAt: show.promoStartAt,
      promoEndAt: show.promoEndAt,
      /** @deprecated Compatibility field; active ticket amounts come from ticket tiers. */
      ticketPrice: show.ticketPrice,
      totalTickets: show.totalTickets,
      soldTickets: show.soldTickets
    };
    await this.redis.set(cacheKey, JSON.stringify(publicShow), 60 * 2);
    return publicShow;
  }

  async buyTickets(slug: string, buyer: { buyer_name: string; buyer_email: string; buyer_phone: string; buyer_note?: string; quantity: number; payment_method?: "payos_demo" | "momo" | "demo_no_gateway"; ticket_tier?: string }) {
    const paymentMethod = buyer.payment_method ?? "payos_demo";
    const buyerName = buyer.buyer_name.trim();
    const buyerEmail = buyer.buyer_email.trim().toLowerCase();
    const buyerPhone = buyer.buyer_phone.trim();
      const phoneDigits = buyerPhone.replace(/\D/g, "");
    if (buyerName.length < 2 || buyerName.length > 120 || buyerEmail.length > 254 || phoneDigits.length < 9 || phoneDigits.length > 15) throw new BadRequestException("Buyer contact details are invalid");
    if (buyer.buyer_note && buyer.buyer_note.length > 500) throw new BadRequestException("Buyer note is too long");
    if (!Number.isInteger(buyer.quantity) || buyer.quantity < 1 || buyer.quantity > 10) throw new BadRequestException("Quantity must be between 1 and 10");
    const reservation = await this.prisma.$transaction(async tx => {
      const initialShow = await tx.show.findUnique({ where: { slug } });
      if (!initialShow) throw new NotFoundException("Show not found");
      await tx.$queryRaw`SELECT id FROM "shows" WHERE id = ${initialShow.id} FOR UPDATE`;
      // Re-read after obtaining the row lock so availability uses the latest committed counters.
      const show = await tx.show.findUnique({ where: { id: initialShow.id } });
      if (!show) throw new NotFoundException("Show not found");
      const now = new Date();
      const effectiveSaleStart = show.saleStartAt ?? show.approvedAt ?? show.createdAt;
      const effectiveSaleEnd = show.saleEndAt ?? show.startAt;
      if (now >= show.endAt || show.status === "ENDED") throw new ForbiddenException({ error: "show_ended", message: "Sự kiện đã kết thúc, không thể đặt vé." });
      if (now >= effectiveSaleEnd) throw new ForbiddenException({ error: "ticket_sales_closed", message: "Đã đóng bán vé." });
      if (show.status !== "ACTIVE") throw new ForbiddenException("Show is not approved for ticket sales");
      if (now < effectiveSaleStart) throw new ForbiddenException({ error: "ticket_sales_not_open", message: "Chưa mở bán vé." });
      const expiredOrders = await tx.ticketOrder.findMany({ where: { showId: show.id, status: TicketOrderStatus.PENDING, totalAmount: { gt: 0 }, reservationExpiresAt: { lte: now } }, select: { id: true, quantity: true } });
      let released = 0;
      for (const expired of expiredOrders) {
        const expiredResult = await tx.ticketOrder.updateMany({ where: { id: expired.id, status: TicketOrderStatus.PENDING, reservationExpiresAt: { lte: now } }, data: { status: TicketOrderStatus.EXPIRED } });
        if (expiredResult.count) released += expired.quantity;
      }
      if (released) await tx.show.updateMany({ where: { id: show.id, reservedTickets: { gte: released } }, data: { reservedTickets: { decrement: released } } });
      const reservationExpiresAt = new Date(now.getTime() + TICKET_RESERVATION_MINUTES * 60 * 1000);
      const landing = show.landingContent && typeof show.landingContent === "object" && !Array.isArray(show.landingContent) ? show.landingContent as Record<string, unknown> : {};
      const tiers = Array.isArray(landing.ticketTiers) ? landing.ticketTiers as Array<{ id?: unknown; name?: unknown; price?: unknown; originalPrice?: unknown }> : [];
      const requestedTier = buyer.ticket_tier || "general";
      const selectedTier = tiers.find(tier => tier && tier.id === requestedTier);
      if (tiers.length && !selectedTier) throw new BadRequestException("Ticket tier is unavailable");
      // @deprecated Existing promotion shows retain their historical timed price behavior.
      const tierPrice = selectedTier
        ? getShowTicketPrice({ price: Number(selectedTier.price), originalPrice: Number(selectedTier.originalPrice) }, landing, show.promoStartAt, show.promoEndAt, now)
        : show.ticketPrice;
      const ticketTier = selectedTier && typeof selectedTier.name === "string" ? selectedTier.name : requestedTier;
      const totalAmount = tierPrice * buyer.quantity;
      const platformFee = Math.round(totalAmount * PLATFORM_FEE_RATE);
      if (totalAmount === 0) {
      const priorFreeOrders = await tx.ticketOrder.findMany({
          where: {
            showId: show.id,
            totalAmount: 0,
            status: { in: [TicketOrderStatus.PAID, TicketOrderStatus.PENDING] },
            OR: [{ buyerEmail: { contains: "@" } }, { buyerPhone: { not: "" } }]
          },
          select: { quantity: true, buyerPhone: true, buyerEmail: true }
        });
        const canonicalEmail = normalizeFreeEmail(buyerEmail);
        const canonicalPhone = normalizeFreePhone(buyerPhone);
        const emailCount = priorFreeOrders.filter(order => normalizeFreeEmail(order.buyerEmail) === canonicalEmail).reduce((sum, order) => sum + order.quantity, 0);
        const phoneCount = priorFreeOrders.filter(order => normalizeFreePhone(order.buyerPhone ?? "") === canonicalPhone).reduce((sum, order) => sum + order.quantity, 0);
        const alreadyReserved = Math.max(emailCount, phoneCount);
        if (alreadyReserved + buyer.quantity > FREE_TICKET_CONTACT_LIMIT) {
          throw new BadRequestException({ error: "free_ticket_contact_limit", message: `M\u1ed7i email ho\u1eb7c s\u1ed1 \u0111i\u1ec7n tho\u1ea1i nh\u1eadn t\u1ed1i \u0111a ${FREE_TICKET_CONTACT_LIMIT} v\u00e9 mi\u1ec5n ph\u00ed cho m\u1ed9t s\u1ef1 ki\u1ec7n.` });
        }
      }
      if (totalAmount === 0) {
        const freeInventory = await tx.$executeRaw`UPDATE "shows" SET "reserved_tickets" = "reserved_tickets" + ${buyer.quantity}, "updated_at" = NOW() WHERE "id" = ${show.id} AND "status" = 'ACTIVE' AND "sold_tickets" + "reserved_tickets" + ${buyer.quantity} <= "total_tickets"`;
        if (freeInventory !== 1) throw new BadRequestException("Sold out");
        const order = await tx.ticketOrder.create({
          data: { showId: show.id, buyerName, buyerEmail, buyerPhone, buyerNote: buyer.buyer_note?.trim() || null, ticketTier, quantity: buyer.quantity, totalAmount, platformFee, payoutAmount: totalAmount, status: TicketOrderStatus.PENDING, reservationExpiresAt: null }
        });
        return { order, totalAmount, showEndsAt: show.endAt };
      }
      // Conditional SQL is the inventory authority; no Redis lock participates in correctness.
      const reserved = await tx.$executeRaw`UPDATE "shows" SET "reserved_tickets" = "reserved_tickets" + ${buyer.quantity}, "updated_at" = NOW() WHERE "id" = ${show.id} AND "status" = 'ACTIVE' AND "sold_tickets" + "reserved_tickets" + ${buyer.quantity} <= "total_tickets"`;
      if (reserved !== 1) throw new BadRequestException("Sold out");
      const order = await tx.ticketOrder.create({
        data: { showId: show.id, buyerName, buyerEmail, buyerPhone, buyerNote: buyer.buyer_note?.trim() || null, ticketTier, quantity: buyer.quantity, totalAmount, platformFee, payoutAmount: totalAmount - platformFee, reservationExpiresAt }
      });
      return { order, totalAmount, showEndsAt: show.endAt };
    });
    if (reservation.totalAmount === 0) {
      await this.markTicketOrderPaid(reservation.order.id);
      return { payment_url: freeTicketAccessUrl(reservation.order.id, reservation.showEndsAt), order_id: reservation.order.id, status: "PAID" };
    }
    if (paymentMethod === "demo_no_gateway") {
      if (process.env.DEMO_TICKET_PURCHASE_ENABLED !== "true") {
        await this.releaseTicketReservation(reservation.order.id);
        throw new ForbiddenException("Demo ticket purchase is disabled");
      }
      const paidOrder = await this.markTicketOrderPaid(reservation.order.id);
      if (!paidOrder || paidOrder.status !== TicketOrderStatus.PAID) {
        throw new ForbiddenException("Demo ticket order could not be completed");
      }
      return { payment_url: await this.signedPaymentAccessUrl(reservation.order.id, "ticket"), order_id: reservation.order.id, status: "PAID" };
    }
    if (paymentMethod === "payos_demo" && (process.env.NODE_ENV === "production" || process.env.PAYMENT_DEMO_MODE !== "true")) {
      await this.releaseTicketReservation(reservation.order.id);
      throw new ForbiddenException("Demo payments are disabled");
    }
    let payment;
    try {
      payment = await this.payos.createPaymentLink({ orderId: reservation.order.id, amount: reservation.totalAmount, kind: "ticket", method: paymentMethod });
      await this.prisma.ticketOrder.update({ where: { id: reservation.order.id }, data: { payosPaymentId: payment.paymentId } });
    } catch (error) {
      await this.releaseTicketReservation(reservation.order.id);
      throw error;
    }
    const order = reservation.order;
    if (paymentMethod === "payos_demo") setTimeout(() => void this.markTicketOrderPaid(order.id).catch(error => this.logger.error("Demo ticket payment failed", error)), 5000);
    return { payment_url: payment.paymentUrl, order_id: order.id };
  }

  async assertTicketPaymentAmount(orderId: string, amount: unknown) {
    const order = await this.prisma.ticketOrder.findUnique({ where: { id: orderId }, select: { totalAmount: true } });
    if (!order) return false;
    if (!Number.isSafeInteger(Number(amount)) || Number(amount) !== order.totalAmount) throw new ForbiddenException("Payment amount does not match the ticket order");
    return true;
  }

  async getPublicFreeTicketOrder(orderId: string, expiresValue: string, signature: string) {
    const expires = Number(expiresValue);
    if (!Number.isSafeInteger(expires) || expires < Math.floor(Date.now() / 1000) || !/^[a-f0-9]{64}$/i.test(signature)) {
      throw new ForbiddenException("Ticket access link is invalid or expired");
    }
    const expected = ticketAccessSignature(orderId, expires);
    if (!crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(signature, "hex"))) throw new ForbiddenException("Ticket access link is invalid or expired");
    const order = await this.prisma.ticketOrder.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, quantity: true, totalAmount: true, ticketTier: true, show: { select: { name: true, location: true, startAt: true, endAt: true, status: true } }, tickets: { select: { id: true, jti: true, status: true, qrJwt: true, qrOfflineJwt: true, isUsed: true } } }
    });
    if (!order || order.totalAmount !== 0 || order.status !== TicketOrderStatus.PAID) throw new NotFoundException("Free ticket order not found");
    if (order.show.status !== "ACTIVE" || order.show.endAt <= new Date()) throw new ForbiddenException("Show has ended or is unavailable");
    const revoked = await this.prisma.revokedResource.findMany({ where: { resourceType: "ticket", jti: { in: order.tickets.map(ticket => ticket.jti) } }, select: { jti: true } });
    const revokedIds = new Set(revoked.map(ticket => ticket.jti));
    return { id: order.id, status: order.status, quantity: order.quantity, totalAmount: order.totalAmount, ticketTier: order.ticketTier, show: order.show, tickets: order.tickets.filter(ticket => ticket.status === "issued" && !revokedIds.has(ticket.jti)).map(ticket => ({ id: ticket.id, qrJwt: ticket.qrJwt, qrOfflineJwt: ticket.qrOfflineJwt, isUsed: ticket.isUsed })) };
  }

  async getTicketOrderAccess(orderId: string, expiresValue: string, signature: string) {
    const expires = Number(expiresValue);
    if (!Number.isSafeInteger(expires) || expires < Math.floor(Date.now() / 1000) || !/^[a-f0-9]{64}$/i.test(signature)) throw new ForbiddenException("Ticket access link is invalid or expired");
    const secret = process.env.PAYMENT_LINK_SECRET ?? (process.env.NODE_ENV === "production" ? "" : "payment-link-dev-secret");
    if (!secret) throw new Error("PAYMENT_LINK_SECRET is required");
    const expected = crypto.createHmac("sha256", secret).update(`${orderId}.ticket.initial.${expires}`).digest("hex");
    if (!crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(signature, "hex"))) throw new ForbiddenException("Ticket access link is invalid or expired");
    const order = await this.prisma.ticketOrder.findUnique({ where: { id: orderId }, include: { show: { select: { name: true, location: true, startAt: true, status: true, endAt: true } }, tickets: true } });
    if (!order || order.status !== TicketOrderStatus.PAID) return null;
    if (order.totalAmount === 0 && expires !== Math.floor((order.show.endAt.getTime() + FREE_TICKET_ACCESS_SECONDS * 1000) / 1000)) throw new ForbiddenException("Free ticket access link is invalid");
    if (order.totalAmount === 0 && (order.show.status !== "ACTIVE" || order.show.endAt <= new Date())) throw new ForbiddenException("Show has ended or is unavailable");
    const revoked = await this.prisma.revokedResource.findMany({ where: { resourceType: "ticket", jti: { in: order.tickets.map(ticket => ticket.jti) } }, select: { jti: true } });
    const revokedIds = new Set(revoked.map(ticket => ticket.jti));
    return { id: order.id, status: order.status, quantity: order.quantity, totalAmount: order.totalAmount, ticketTier: order.ticketTier, buyerName: order.buyerName, createdAt: order.createdAt, show: order.show, tickets: order.tickets.filter(ticket => ticket.status === "issued" && !revokedIds.has(ticket.jti)).map(ticket => ({ id: ticket.id, qrJwt: ticket.qrJwt, isUsed: ticket.isUsed })) };
  }

  async resendTicketAccess(orderId: string, emailValue: string) {
    const email = emailValue.trim().toLowerCase();
    const order = await this.prisma.ticketOrder.findUnique({ where: { id: orderId }, include: { show: { select: { name: true, endAt: true } } } });
    // Keep the response generic so this endpoint cannot confirm ticket ownership.
    if (order && order.buyerEmail.toLowerCase() === email && order.status === TicketOrderStatus.PAID) {
      const ticketUrl = order.totalAmount === 0
        ? freeTicketAccessUrl(order.id, order.show.endAt)
        : await this.signedPaymentAccessUrl(order.id, "ticket");
      await this.mail.sendTicketAccessRecoveryEmail({ buyerEmail: order.buyerEmail, showName: order.show.name, ticketUrl });
    }
    return { message: "Náº¿u thÃ´ng tin khá»›p vá»›i Ä‘Æ¡n vÃ© Ä‘Ã£ thanh toÃ¡n, link láº¥y vÃ© sáº½ Ä‘Æ°á»£c gá»­i Ä‘áº¿n email Ä‘Äƒng kÃ½." };
  }

  private async signedPaymentAccessUrl(orderId: string, kind: "rental" | "ticket" | "api", stage: "initial" | "remaining" | "renewal" = "initial") {
    const expires = Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60;
    const secret = process.env.PAYMENT_LINK_SECRET ?? (process.env.NODE_ENV === "production" ? "" : "payment-link-dev-secret");
    if (!secret) throw new Error("PAYMENT_LINK_SECRET is required");
    const signature = crypto.createHmac("sha256", secret).update(`${orderId}.${kind}.${stage}.${expires}`).digest("hex");
    const query = new URLSearchParams({ order_id: orderId, kind, payment_stage: stage, expires: String(expires), signature });
    return `${process.env.WEB_ORIGIN ?? "http://localhost:3000"}/thanh-toan-demo?${query}`;
  }

  async cancelRentalWithRefund(id: string, userId: string) {
    const order = await this.prisma.rentalOrder.findFirst({ where: { id, userId } });
    if (!order) throw new NotFoundException("Rental not found");
    if (order.type !== OrderType.RENT || order.status !== RentalStatus.DEPOSIT_PAID) throw new ForbiddenException("Only unpaid remaining rentals can be cancelled with refund");
    if (order.paymentDueAt && order.paymentDueAt <= new Date()) throw new ForbiddenException("Cancellation refund window has expired");
    return this.prisma.$transaction(async tx => {
      const updated = await tx.rentalOrder.updateMany({ where: { id, userId, status: RentalStatus.DEPOSIT_PAID }, data: { status: RentalStatus.CANCELLED, remainingPaymentStatus: "NOT_REQUIRED", depositRefundedAt: new Date() } });
      if (!updated.count) throw new ForbiddenException("Rental can no longer be cancelled");
      await tx.product.update({ where: { id: order.productId }, data: { stock: { increment: order.quantity } } });
      return tx.rentalOrder.findUnique({ where: { id } });
    });
  }

  private async releaseTicketReservation(orderId: string) {
    await this.prisma.$transaction(async tx => {
      const order = await tx.ticketOrder.findUnique({ where: { id: orderId }, select: { showId: true, quantity: true, status: true } });
    if (!order || order.status !== TicketOrderStatus.PENDING) return;
      await tx.$queryRaw`SELECT id FROM "shows" WHERE id = ${order.showId} FOR UPDATE`;
      const released = await tx.ticketOrder.updateMany({ where: { id: orderId, status: TicketOrderStatus.PENDING }, data: { status: TicketOrderStatus.EXPIRED } });
      if (released.count) await tx.show.updateMany({ where: { id: order.showId, reservedTickets: { gte: order.quantity } }, data: { reservedTickets: { decrement: order.quantity } } });
    });
  }


  async markRentalPaid(orderId: string, stage: "initial" | "remaining" = "initial") {
    const order = await this.prisma.rentalOrder.findUnique({ where: { id: orderId } });
    if (stage === "remaining") {
      if (!order || order.type !== OrderType.RENT) return order;
      const paidAt = new Date();
      const shouldActivate = order.status === RentalStatus.DEPOSIT_PAID || order.status === RentalStatus.PENDING;
      return this.prisma.rentalOrder.update({ where: { id: orderId }, data: { remainingPaidAmount: order.remainingAmount, remainingPaymentStatus: "PAID", remainingPaidAt: paidAt, ...(shouldActivate && order.status === RentalStatus.DEPOSIT_PAID ? { status: RentalStatus.ACTIVE } : {}) } });
    }
    if (!order || order.status !== RentalStatus.PENDING) return order;
    const nextStatus = order.type === OrderType.BUY ? RentalStatus.PAID : (order.startDate && order.startDate > new Date() ? RentalStatus.DEPOSIT_PAID : RentalStatus.ACTIVE);
    const claimed = await this.prisma.rentalOrder.updateMany({
      where: { id: orderId, status: RentalStatus.PENDING },
      data: {
        status: nextStatus,
        ...(order.type === OrderType.RENT ? { gateIds: Array.from({ length: order.quantity }, (_, index) => `gate-${order.id.slice(0, 5)}-${index + 1}`) } : {})
      }
    });
    if (!claimed.count) return this.prisma.rentalOrder.findUnique({ where: { id: orderId } });
    const paid = await this.prisma.rentalOrder.findUnique({ where: { id: orderId } });
    this.realtime.emitTicketVerified(order.userId, { type: order.type === OrderType.BUY ? "product:paid" : "rental:active", order_id: orderId });

    void this.prisma.rentalOrder.findUnique({
      where: { id: orderId },
      include: { product: true, user: { select: { email: true } } }
    }).then(p => {
      if (p?.user?.email && p.product) {
        void this.mail.sendOrderPaidEmail({
          email: p.user.email,
          orderId: p.id,
          orderType: p.type as "RENT" | "BUY",
          productName: p.product.name,
          quantity: p.quantity,
          total: p.total,
          gateIds: Array.isArray(p.gateIds) ? (p.gateIds as string[]) : undefined
        });
      }
    });

    return paid;
  }

  async listApiRentals(userId: string) {
    return this.prisma.apiRentalOrder.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
  }

  async createApiRental(dto: ApiRentalDto, userId: string) {
    const duration = [1, 3, 12].includes(dto.duration) ? dto.duration : 1;
    const platformSettings = await this.settings.apiPlatform();
    const plan = platformSettings.plan_limits[dto.plan];
    const monthlyPrice = plan?.price ?? API_PLAN_PRICES[dto.plan];
    const quota = plan?.quota ?? API_PLAN_QUOTAS[dto.plan];
    const scopes = dto.scopes?.length ? dto.scopes : [];
    if (!scopes.length) throw new BadRequestException({ error: "invalid_scopes", message: "Choose at least one API key scope" });
    const total = monthlyPrice * duration;
    const callbackUrl = dto.callback_url?.trim() || null;
    if (callbackUrl) {
      try { parseCallbackUrl(callbackUrl); }
      catch (error) { throw new BadRequestException({ error: "invalid_callback_url", message: error instanceof Error ? error.message : "Invalid callback URL" }); }
    }
    const order = await this.prisma.apiRentalOrder.create({
      data: {
        userId,
        appName: dto.app_name.trim(),
        website: dto.website?.trim() || null,
        callbackUrl,
        plan: dto.plan,
        duration,
        quota,
        scopes,
        total
      }
    });
    const payment = await this.payos.createPaymentLink({ orderId: order.id, amount: total, kind: "api", method: dto.payment_method ?? "payos_demo" });
    await this.prisma.apiRentalOrder.update({ where: { id: order.id }, data: { payosPaymentId: payment.paymentId } });

    void this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } }).then(u => {
      if (u?.email) {
        void this.mail.sendApiRentalPaidEmail({
          email: u.email,
          appName: dto.app_name.trim(),
          plan: dto.plan,
          quota,
          total
        });
      }
    });

    return {
      payment_url: payment.paymentUrl,
      order_id: order.id,
      breakdown: { monthly_price: monthlyPrice, duration, quota, total }
    };
  }

  async markApiRentalPaid(orderId: string) {
    const order = await this.prisma.apiRentalOrder.findUnique({ where: { id: orderId } });
    if (!order || order.status !== RentalStatus.PENDING) return order;
    const result = await this.prisma.$transaction(async tx => {
      // The paid period starts now: duration months from the payment.
      const claimed = await tx.apiRentalOrder.updateMany({ where: { id: orderId, status: RentalStatus.PENDING }, data: { status: RentalStatus.ACTIVE, activeUntil: addMonths(new Date(), order.duration) } });
      if (!claimed.count) return { claimed: false, paid: await tx.apiRentalOrder.findUnique({ where: { id: orderId } }), issued: null };
      const paid = await tx.apiRentalOrder.findUniqueOrThrow({ where: { id: orderId } });
      const issued = await this.keys.issueKey({
        userId: order.userId,
        rentalId: order.id,
        scopes: (Array.isArray(order.scopes) ? order.scopes : FULL_API_KEY_SCOPES) as never[],
        quota: order.quota,
        source: "self",
        tx
      });
      return { claimed: true, paid, issued };
    });
    if (!result.claimed || !result.issued) return result.paid;
    this.realtime.emitTicketVerified(order.userId, { type: "api_rental:active", order_id: orderId, api_key_prefix: result.issued.key.prefix });

    void this.prisma.user.findUnique({ where: { id: order.userId }, select: { email: true } }).then(u => {
      if (u?.email) {
        void this.mail.sendApiRentalPaidEmail({
          email: u.email,
          appName: order.appName,
          plan: order.plan,
          quota: order.quota,
          total: order.total,
          apiKeyPrefix: result.issued?.key?.prefix
        });
      }
    });

    return { ...result.paid, apiKeyPrefix: result.issued.key.prefix, api_key_once: result.issued.api_key_once };
  }

  /** Renewal paid: extend the period from its end (or from now if it already lapsed); same rental, same API key. */
  async markApiRentalRenewed(orderId: string, paidAmount?: number) {
    const order = await this.prisma.apiRentalOrder.findUnique({ where: { id: orderId } });
    if (!order || !order.pendingRenewalMonths) return order;
    // A gateway that reports the charged amount (MoMo) decides the months itself, so an older renewal link
    // that was paid after the customer picked a different length still grants exactly what was paid.
    const monthly = order.plan === "business" ? 499000 : 199000;
    const paidMonths = paidAmount && paidAmount % monthly === 0 ? paidAmount / monthly : null;
    const months = paidMonths && [1, 3, 12].includes(paidMonths) ? paidMonths : order.pendingRenewalMonths;
    const from = order.activeUntil && order.activeUntil.getTime() > Date.now() ? order.activeUntil : new Date();
    // Only the first confirmation applies the renewal (guarded on the pending value).
    const applied = await this.prisma.apiRentalOrder.updateMany({
      where: { id: orderId, pendingRenewalMonths: order.pendingRenewalMonths },
      data: { activeUntil: addMonths(from, months), duration: { increment: months }, total: { increment: monthly * months }, pendingRenewalMonths: null, pendingRenewalAmount: null }
    });
    const renewed = await this.prisma.apiRentalOrder.findUnique({ where: { id: orderId } });
    return applied.count ? { ...renewed, renewed_months: months } : renewed;
  }

  async updateApiKeyScopes(id: string, userId: string, dto: UpdateApiKeyScopesDto) {
    if (!dto.scopes.length) throw new BadRequestException({ error: "invalid_scopes", message: "API key must have at least one scope" });
    const key = await this.prisma.apiKey.findFirst({ where: { id, userId } });
    if (!key) throw new NotFoundException({ error: "api_key_not_found", message: "API key not found" });
    const updated = await this.prisma.apiKey.update({
      where: { id },
      data: { scopes: Array.from(new Set(dto.scopes)) }
    });
    return this.publicApiKey(updated);
  }

  async createExternalQrCode(dto: CreateExternalQrDto, apiKey?: string) {
    if (!apiKey) throw new UnauthorizedException("Missing API key");
    const key = await this.assertApiKey(apiKey);
    const ttlSeconds = Math.min(Math.max(dto.ttl_seconds ?? 60 * 60 * 24 * 30, 60), 60 * 60 * 24 * 365);
    const jti = crypto.randomBytes(18).toString("hex");
    const code = `SQR-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const qrJwt = await this.auth.signQrJwt({
      sub: `external:${dto.resource_type}:${dto.resource_id}`,
      type: "external_qr",
      owner_id: key.userId,
      resource_type: dto.resource_type,
      resource_id: dto.resource_id,
      customer_ref: dto.customer_ref,
      jti
    }, ttlSeconds);
    const created = await this.prisma.externalQrCode.create({
      data: {
        userId: key.userId,
        apiKeyId: key.id,
        jti,
        code,
        qrJwt,
        resourceType: dto.resource_type,
        resourceId: dto.resource_id,
        customerRef: dto.customer_ref?.trim() || null,
        payload: dto.payload ? dto.payload as Prisma.InputJsonValue : Prisma.JsonNull,
        expiresAt
      }
    });
    const imageUrl = `${API_PUBLIC_URL}/api/v1/qr-codes/${created.id}/svg`;
    return {
      id: created.id,
      type: "external_qr",
      qr_jwt: created.qrJwt,
      ticket_code: created.code,
      qr: {
        value: created.qrJwt,
        format: "jwt",
        code: created.code,
        image_url: imageUrl
      },
      resource: {
        type: created.resourceType,
        id: created.resourceId,
        customer_ref: created.customerRef
      },
      expires_at: created.expiresAt
    };
  }

  async getExternalQrSvg(id: string, apiKey?: string) {
    if (!apiKey) throw new UnauthorizedException("Missing API key");
    const key = await this.assertApiKey(apiKey, "qr:read");
    const code = await this.prisma.externalQrCode.findUnique({ where: { id } });
    if (!code || code.userId !== key.userId) throw new NotFoundException("QR code not found");
    return QRCode.toString(code.qrJwt, {
      type: "svg",
      errorCorrectionLevel: "H",
      margin: 2,
      width: 256,
      color: {
        dark: "#18181b",
        light: "#ffffff"
      }
    });
  }

  async markTicketOrderPaid(orderId: string) {
    const order = await this.prisma.ticketOrder.findUnique({ where: { id: orderId }, include: { show: true, tickets: true } });
    if (!order || order.status === TicketOrderStatus.PAID) return order;
    if (order.status !== TicketOrderStatus.PENDING || (order.reservationExpiresAt && order.reservationExpiresAt <= new Date())) {
      this.logger.warn(`Late payment received for expired ticket order ${order.id}; no tickets issued. Refund/reconciliation required.`);
      if (order.status === TicketOrderStatus.PENDING && order.reservationExpiresAt && order.reservationExpiresAt <= new Date()) await this.releaseTicketReservation(order.id);
      return this.prisma.ticketOrder.findUnique({ where: { id: order.id }, include: { show: true, tickets: true } });
    }
    const tenantId = order.show.ownerId;
    const offlineCapable = await isOfflineCapable(this.prisma, tenantId);
    const preparedTickets: Array<{ showId: string; ticketOrderId: string; tier: string; jti: string; qrJwt: string; qrOfflineJwt: string | null; kid?: string; nbf?: Date; expiresAt?: Date }> = [];
    for (let i = 0; i < order.quantity; i += 1) {
      const legacyJti = crypto.randomBytes(18).toString("hex");
      const showEndAt = order.show.endAt ?? order.show.startAt;
      const expiresAt = new Date(showEndAt.getTime() + 24 * 60 * 60 * 1000);
      const ttlSeconds = Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 1000));
      const signed = await this.ticketSigner.sign(order.showId);
      const jti = signed?.tid ?? legacyJti;
      const qrJwt = signed?.token ?? await this.auth.signQrJwt({ sub: `ticket:${order.id}:${i + 1}`, show_id: order.showId, buyer: order.buyerEmail, type: "ticket", jti }, ttlSeconds);
      const qrOfflineJwt = signed?.token ?? (offlineCapable
        ? await signOfflineQrToken(this.prisma, {
          jti,
          resourceType: "ticket",
          resourceId: `${order.id}:${i + 1}`,
          expiresAt,
          notBefore: null,
          isTest: false,
          subjectPrefix: "ticket",
          type: "ticket_offline"
        }, tenantId)
        : null);
      preparedTickets.push({ showId: order.showId, ticketOrderId: order.id, tier: order.ticketTier, jti, qrJwt, qrOfflineJwt, ...(signed ? { kid: signed.kid, nbf: signed.nbf, expiresAt: signed.exp } : {}) });
    }
    const result = await this.prisma.$transaction(async tx => {
      const now = new Date();
      // Claim the order atomically so duplicate payment webhooks cannot issue tickets twice.
      await tx.$queryRaw`SELECT id FROM "shows" WHERE id = ${order.showId} FOR UPDATE`;
      const lockedShow = await tx.show.findUnique({ where: { id: order.showId }, select: { status: true, endAt: true } });
      if (!lockedShow || lockedShow.status !== "ACTIVE" || lockedShow.endAt <= now) {
        const expiredForShowEnd = await tx.ticketOrder.updateMany({ where: { id: orderId, status: TicketOrderStatus.PENDING }, data: { status: TicketOrderStatus.EXPIRED } });
        if (expiredForShowEnd.count) await tx.show.updateMany({ where: { id: order.showId, reservedTickets: { gte: order.quantity } }, data: { reservedTickets: { decrement: order.quantity } } });
        return { claimed: false, order: await tx.ticketOrder.findUnique({ where: { id: orderId }, include: { show: true, tickets: true } }) };
      }
      const claimed = await tx.ticketOrder.updateMany({
        where: { id: orderId, status: TicketOrderStatus.PENDING, OR: [{ reservationExpiresAt: null }, { reservationExpiresAt: { gt: now } }] },
        data: { status: TicketOrderStatus.PAID }
      });
      if (!claimed.count) {
        const expired = await tx.ticketOrder.updateMany({ where: { id: orderId, status: TicketOrderStatus.PENDING, reservationExpiresAt: { lte: now } }, data: { status: TicketOrderStatus.EXPIRED } });
        if (expired.count) await tx.show.updateMany({ where: { id: order.showId, reservedTickets: { gte: order.quantity } }, data: { reservedTickets: { decrement: order.quantity } } });
        return { claimed: false, order: await tx.ticketOrder.findUnique({ where: { id: orderId }, include: { show: true, tickets: true } }) };
      }
      await tx.ticket.createMany({ data: preparedTickets });
      const inventory = await tx.$executeRaw`UPDATE "shows" SET "reserved_tickets" = "reserved_tickets" - ${order.quantity}, "sold_tickets" = "sold_tickets" + ${order.quantity}, "updated_at" = NOW() WHERE "id" = ${order.showId} AND "reserved_tickets" >= ${order.quantity} AND "sold_tickets" + ${order.quantity} <= "total_tickets"`;
      if (inventory !== 1) throw new BadRequestException("Ticket reservation is no longer available");
      const show = await tx.show.findUniqueOrThrow({ where: { id: order.showId }, select: { soldTickets: true } });
      await tx.payout.create({ data: { showOwnerId: order.show.ownerId, ticketOrderId: order.id, amount: order.payoutAmount } });
      return {
        claimed: true,
        soldTickets: show.soldTickets,
        order: await tx.ticketOrder.findUnique({ where: { id: orderId }, include: { show: true, tickets: true } })
      };
    });
    if (!result.order) return null;
    if (!result.claimed) {
      if (result.order?.status === TicketOrderStatus.EXPIRED) this.logger.warn(`Late payment received for expired ticket order ${order.id}; no tickets issued. Refund/reconciliation required.`);
      return result.order;
    }
    await this.redis.del(`cache:show:v2:${order.show.slug}`);
    this.realtime.emitTicketSold(order.showId, { order_id: orderId, quantity: order.quantity, sold_tickets: result.soldTickets, payout_amount: order.payoutAmount });

    if (result.order.buyerEmail) {
      void this.mail.sendTicketOrderPaidEmail({
        buyerEmail: result.order.buyerEmail,
        buyerName: result.order.buyerName,
        showName: order.show.name,
        ticketTier: result.order.ticketTier,
        quantity: result.order.quantity,
        totalAmount: result.order.totalAmount,
        orderId: result.order.id,
        ...(result.order.totalAmount === 0 ? { ticketUrl: freeTicketAccessUrl(result.order.id, order.show.endAt ?? order.show.startAt) } : {})
      });
    }

    return result.order;
  }

  async webhook(orderId: string, kind?: "rental" | "ticket" | "api", stage: "initial" | "remaining" | "renewal" = "initial") {
    if (stage === "renewal") return this.markApiRentalRenewed(orderId);
    if (kind === "rental") return this.markRentalPaid(orderId, stage);
    if (kind === "ticket") return this.markTicketOrderPaid(orderId);
    if (kind === "api") return this.markApiRentalPaid(orderId);
    const ticket = await this.prisma.ticketOrder.findUnique({ where: { id: orderId } });
    if (ticket) return this.markTicketOrderPaid(orderId);
    const apiRental = await this.prisma.apiRentalOrder.findUnique({ where: { id: orderId } });
    if (apiRental) return this.markApiRentalPaid(orderId);
    return this.markRentalPaid(orderId);
  }

  async verifyTicket(dto: VerifyTicketDto, apiKey?: string, requestMeta?: { ip?: string; userAgent?: string }) {
    const key = apiKey ? await this.assertApiKey(apiKey) : null;
    let ticketToken = dto.qr_jwt ?? dto.ticket_code;
    if (!ticketToken) throw new BadRequestException("qr_jwt or ticket_code is required");
    if (dto.ticket_code && !dto.ticket_code.includes(".")) {
      const external = await this.prisma.externalQrCode.findUnique({ where: { code: dto.ticket_code }, include: { apiKey: true } });
      if (!external) throw new UnauthorizedException("Code not found");
      if (key?.showId) throw new ForbiddenException({ error: "show_key_external_qr", message: "Show scanner keys can only verify tickets for their show" });
      if (key && external.userId !== key.userId) throw new UnauthorizedException("API key cannot verify this QR code");
      if (await this.redis.get(`gate:used:${gateRedisTenantId(external.apiKey, "external_qr")}:${external.jti}`)) {
        await this.recordExternalQrScan(external.id, external.userId, dto.gate_id, false, "QR code already used", requestMeta);
        return { valid: false, reason: "QR code already used" };
      }
      if (external.expiresAt.getTime() < Date.now()) {
        await this.recordExternalQrScan(external.id, external.userId, dto.gate_id, false, "QR code expired", requestMeta);
        return { valid: false, reason: "QR code expired" };
      }
      if (external.isUsed) {
        await this.recordExternalQrScan(external.id, external.userId, dto.gate_id, false, "QR code already used", requestMeta);
        return { valid: false, reason: "QR code already used" };
      }
      ticketToken = external.qrJwt;
    }
    const decoded = await this.auth.verifyQrJwt<{ jti: string; show_id?: string; buyer?: string; type?: string; owner_id?: string; resource_type?: string; resource_id?: string; customer_ref?: string }>(ticketToken);
    if (decoded.type === "external_qr") {
      const external = await this.prisma.externalQrCode.findFirst({ where: { qrJwt: ticketToken }, include: { apiKey: true } });
      if (!external || external.jti !== decoded.jti) throw new UnauthorizedException("QR code not found");
      if (key?.showId) throw new ForbiddenException({ error: "show_key_external_qr", message: "Show scanner keys can only verify tickets for their show" });
      if (external.revokedAt || await this.prisma.revokedResource.findUnique({ where: { resourceType_jti: { resourceType: "external_qr", jti: external.jti } } })) {
        return { valid: false, reason: "QR code revoked" };
      }
      if (key && external.userId !== key.userId) throw new UnauthorizedException("API key cannot verify this QR code");
      const externalGateUsedKey = `gate:used:${gateRedisTenantId(external.apiKey, "external_qr")}:${decoded.jti}`;
      if (await this.redis.get(externalGateUsedKey)) {
        await this.recordExternalQrScan(external.id, external.userId, dto.gate_id, false, "QR code already used", requestMeta);
        return { valid: false, reason: "QR code already used" };
      }
      if (external.expiresAt.getTime() < Date.now()) {
        await this.recordExternalQrScan(external.id, external.userId, dto.gate_id, false, "QR code expired", requestMeta);
        return { valid: false, reason: "QR code expired" };
      }
      if (external.isUsed) {
        await this.recordExternalQrScan(external.id, external.userId, dto.gate_id, false, "QR code already used", requestMeta);
        return { valid: false, reason: "QR code already used" };
      }
      const now = new Date();
      const marked = await this.prisma.externalQrCode.updateMany({ where: { id: external.id, isUsed: false }, data: { isUsed: true, usedAt: now, useCount: { increment: 1 } } });
      if (!marked.count) {
        await this.recordExternalQrScan(external.id, external.userId, dto.gate_id, false, "QR code already used", requestMeta);
        return { valid: false, reason: "QR code already used" };
      }
      await this.recordExternalQrScan(external.id, external.userId, dto.gate_id, true, null, requestMeta);
      await this.redis.set(externalGateUsedKey, `${dto.gate_id}|${now.toISOString()}`, GATE_USED_TTL_SECONDS);
      await this.redis.del(`jwt:jti:${decoded.jti}`);
      const result = {
        valid: true,
        type: "external_qr",
        qr_id: external.id,
        gate_id: dto.gate_id,
        resource_type: external.resourceType,
        resource_id: external.resourceId,
        customer_ref: external.customerRef,
        payload: external.payload
      };
      void this.notifyExternalQrWebhook(external.userId, external.apiKey.prefix, result);
      this.realtime.emitTicketVerified(external.userId, { type: "external_qr:verified", qr_id: external.id, gate_id: dto.gate_id, resource_id: external.resourceId });
      return result;
    }
    const ticket = await this.prisma.ticket.findFirst({ where: { qrJwt: ticketToken }, include: { show: true } });
    if (!ticket || ticket.jti !== decoded.jti) throw new UnauthorizedException("Ticket not found");
    const now = new Date();
    if (ticket.status !== "issued" || ticket.show.status !== "ACTIVE" || ticket.show.endAt <= now) return { valid: false, reason: "Show has ended or ticket is not active" };
    if (key && key.showId && key.showId !== ticket.showId) {
      throw new ForbiddenException({ error: "show_key_mismatch", message: "This scanner key is not authorized for this show" });
    }
    if (key && !key.showId && key.rentalId) {
      throw new ForbiddenException({ error: "show_key_required", message: "Show tickets require the scanner key issued for that show" });
    }
    if (await this.prisma.revokedResource.findUnique({ where: { resourceType_jti: { resourceType: "ticket", jti: ticket.jti } } })) {
      return { valid: false, reason: "Ticket revoked" };
    }
    const ticketGateUsedKey = `gate:used:${gateRedisTenantId({ userId: ticket.show.ownerId }, "ticket")}:${decoded.jti}`;
    if (await this.redis.get(ticketGateUsedKey)) return { valid: false, reason: "Ticket already used" };
    if (ticket.isUsed) return { valid: false, reason: "Ticket already used" };
    const marked = await this.prisma.ticket.updateMany({ where: { id: ticket.id, status: "issued", isUsed: false }, data: { status: "used", isUsed: true, usedAt: now, useCount: { increment: 1 } } });
    if (!marked.count) return { valid: false, reason: "Ticket already used" };
    await this.redis.set(ticketGateUsedKey, `${dto.gate_id}|${now.toISOString()}`, GATE_USED_TTL_SECONDS);
    await this.redis.del(`jwt:jti:${decoded.jti}`);
    this.realtime.emitTicketVerified(ticket.show.ownerId, { ticket_id: ticket.id, gate_id: dto.gate_id, show_id: ticket.showId });
    return { valid: true, ticket_id: ticket.id, show_id: ticket.showId, gate_id: dto.gate_id, buyer: decoded.buyer };
  }

  async revokeTicket(id: string, apiKey?: string) {
    if (!apiKey) throw new UnauthorizedException("Missing API key");
    const key = await this.assertApiKey(apiKey, "qr:create");
    const ticket = await this.prisma.ticket.findUnique({ where: { id }, include: { show: true } });
    if (!ticket || ticket.show.ownerId !== key.userId) throw new NotFoundException("Ticket not found");
    const revokedAt = new Date();
    await this.prisma.revokedResource.upsert({
      where: { resourceType_jti: { resourceType: "ticket", jti: ticket.jti } },
      create: { resourceType: "ticket", jti: ticket.jti, revokedAt, tenantId: ticket.show.ownerId, showId: ticket.showId, userId: ticket.show.ownerId, isTest: false },
      update: { revokedAt, showId: ticket.showId }
    });
    return { revoked: true, ticket_id: ticket.id, jti: ticket.jti, revoked_at: revokedAt.toISOString() };
  }

  async dashboard(userId: string, requestedView?: string) {
    const view = requestedView ?? "overview";
    const user = view === "tickets"
      ? await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } })
      : { email: "" };
    if (view === "tickets" && !user) throw new NotFoundException("User not found");

    const empty = { rentals: [], apiRentals: [], shows: [], apiKeys: [], ticketOrders: [], purchasedTicketOrders: [], payouts: [], tickets: [], externalQrCodes: [] };
    if (view === "rentals") {
      return { ...empty, rentals: await this.prisma.rentalOrder.findMany({ where: { userId }, select: { id: true, type: true, status: true, total: true, quantity: true, duration: true, startDate: true, paymentDueAt: true, depositAmount: true, remainingAmount: true, remainingPaidAmount: true, remainingPaymentStatus: true, gateIds: true, createdAt: true, product: { select: { name: true, type: true } } }, orderBy: { createdAt: "desc" } }) };
    }
    if (view === "api-rentals") {
      return { ...empty, apiRentals: await this.prisma.apiRentalOrder.findMany({ where: { userId }, select: { id: true, appName: true, website: true, callbackUrl: true, activeUntil: true, pendingRenewalMonths: true, hardwareGates: true, hardwareUnitPrice: true, shipping: true, plan: true, duration: true, quota: true, scopes: true, total: true, status: true, apiKeyPrefix: true, createdAt: true }, orderBy: { createdAt: "desc" } }) };
    }
    if (view === "tickets") {
      const purchasedTicketOrders = await this.prisma.ticketOrder.findMany({
        where: { buyerEmail: user!.email }, orderBy: { createdAt: "desc" },
        select: { id: true, status: true, quantity: true, totalAmount: true, buyerName: true, buyerEmail: true, createdAt: true, show: { select: { id: true, name: true, startAt: true } }, tickets: { select: { id: true, qrJwt: true, qrOfflineJwt: true, isUsed: true } } }
      });
      return { ...empty, purchasedTicketOrders };
    }
    if (view === "shows") {
      const [shows, apiKeys, ticketOrders] = await Promise.all([
        this.prisma.show.findMany({ where: { ownerId: userId }, select: { id: true, slug: true, name: true, status: true, installationStatus: true, scannerCount: true, installationNote: true, soldTickets: true, reservedTickets: true, totalTickets: true, ticketPrice: true, landingContent: true, promoStartAt: true, promoEndAt: true, saleStartAt: true, saleEndAt: true, location: true, startAt: true, createdAt: true }, orderBy: { createdAt: "desc" } }),
        this.prisma.apiKey.findMany({ where: { userId }, select: { id: true, prefix: true, quota: true, scopes: true, rentalId: true, showId: true, status: true, isTest: true, allowedIps: true, rateLimit: true, revokeAt: true, suspendUntil: true, createdAt: true }, orderBy: { createdAt: "desc" } }),
        this.prisma.ticketOrder.findMany({ where: { show: { ownerId: userId } }, orderBy: { createdAt: "desc" }, select: { id: true, status: true, quantity: true, totalAmount: true, payoutAmount: true, buyerName: true, buyerEmail: true, buyerPhone: true, buyerNote: true, createdAt: true, show: { select: { id: true, name: true, slug: true, startAt: true, location: true } }, tickets: { select: { id: true, isUsed: true } } } })
      ]);
      const now = new Date();
      const pricedShows = shows.map(show => {
        const landing = show.landingContent && typeof show.landingContent === "object" && !Array.isArray(show.landingContent) ? show.landingContent as Record<string, unknown> : {};
        const legacyPromotion = isLegacyPromotion(landing, show.promoStartAt, show.promoEndAt);
        const tiers = Array.isArray(landing.ticketTiers) ? landing.ticketTiers.filter((tier): tier is { price: number; originalPrice?: number } => Boolean(tier) && typeof tier === "object" && Number.isSafeInteger((tier as { price?: unknown }).price)) : [];
        const effectivePrices = tiers.map(tier => legacyPromotion ? getShowTicketPrice(tier, landing, show.promoStartAt, show.promoEndAt, now) : tier.price);
        const effectivePriceFrom = effectivePrices.length ? Math.min(...effectivePrices) : show.ticketPrice;
        return { ...show, effectivePriceFrom, availableTickets: Math.max(0, show.totalTickets - show.soldTickets - show.reservedTickets) };
      });
      return { ...empty, shows: pricedShows, apiKeys: apiKeys.map(key => this.publicApiKey(key)), ticketOrders };
    }

    const [rentals, apiRentals, shows, apiKeys, ticketOrders, payouts, tickets, externalQrCodes] = await Promise.all([
      this.prisma.rentalOrder.findMany({ where: { userId }, select: { id: true, type: true, status: true, total: true, quantity: true, duration: true, gateIds: true, createdAt: true, product: { select: { name: true, type: true } } }, orderBy: { createdAt: "desc" } }),
      this.prisma.apiRentalOrder.findMany({ where: { userId }, select: { id: true, appName: true, plan: true, duration: true, quota: true, total: true, status: true, createdAt: true }, orderBy: { createdAt: "desc" } }),
      this.prisma.show.findMany({ where: { ownerId: userId }, select: { id: true, slug: true, name: true, status: true, soldTickets: true, totalTickets: true, ticketPrice: true, createdAt: true }, orderBy: { createdAt: "desc" } }),
      this.prisma.apiKey.findMany({ where: { userId }, select: { id: true, prefix: true, quota: true, scopes: true, rentalId: true, showId: true, status: true, isTest: true, createdAt: true }, orderBy: { createdAt: "desc" } }),
      this.prisma.ticketOrder.findMany({ where: { show: { ownerId: userId } }, select: { id: true, status: true, quantity: true, totalAmount: true, buyerName: true, buyerEmail: true, createdAt: true, show: { select: { id: true, name: true } }, tickets: { select: { isUsed: true } } }, orderBy: { createdAt: "desc" } }),
      this.prisma.payout.findMany({ where: { showOwnerId: userId }, select: { id: true, amount: true, status: true }, orderBy: { createdAt: "desc" } }),
      this.prisma.ticket.findMany({ where: { show: { ownerId: userId } }, select: { id: true, isUsed: true, qrOfflineJwt: true, show: { select: { name: true } } }, orderBy: { createdAt: "desc" }, take: 20 }),
      this.prisma.externalQrCode.findMany({ where: { userId }, select: { id: true, code: true, resourceType: true, resourceId: true, customerRef: true, isUsed: true, expiresAt: true, createdAt: true, scanLogs: { select: { id: true, gateId: true, valid: true, reason: true, ip: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 3 } }, orderBy: { createdAt: "desc" }, take: 20 })
    ]);
    return {
      rentals,
      apiRentals,
      shows,
      apiKeys: apiKeys.map(key => this.publicApiKey(key)),
      ticketOrders,
      purchasedTicketOrders: [],
      payouts,
      tickets: tickets.map(({ qrOfflineJwt, ...ticket }) => ({ ...ticket, hasOfflineQr: Boolean(qrOfflineJwt) })),
      externalQrCodes
    };
  }

  private async assertApiKey(raw: string, requiredScope?: ApiKeyScope) {
    const keyHash = this.auth.hashApiKey(raw);
    const key = await this.prisma.apiKey.findUnique({ where: { keyHash } });
    if (!key) throw new UnauthorizedException("Invalid API key");
    if (requiredScope && !this.auth.apiKeyHasScope(key.scopes, requiredScope)) {
      throw new ForbiddenException({
        error: "forbidden_scope",
        message: `API key does not have '${requiredScope}' permission`
      });
    }
    return key;
  }

  private async recordExternalQrScan(externalQrId: string, userId: string, gateId: string, valid: boolean, reason: string | null, requestMeta?: { ip?: string; userAgent?: string }) {
    await this.prisma.externalQrScanLog.create({
      data: {
        externalQrId,
        userId,
        gateId,
        valid,
        reason,
        ip: requestMeta?.ip,
        userAgent: requestMeta?.userAgent
      }
    });
  }

  private async notifyExternalQrWebhook(userId: string, apiKeyPrefix: string, payload: Record<string, unknown>) {
    const apiRental = await this.prisma.apiRentalOrder.findFirst({
      where: { userId, apiKeyPrefix, status: RentalStatus.ACTIVE, callbackUrl: { not: null } },
      orderBy: { createdAt: "desc" }
    });
    if (!apiRental?.callbackUrl) return;
    try {
      await fetch(apiRental.callbackUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SMARTQR-EVENT": "qr.verified" },
        body: JSON.stringify({ event: "qr.verified", created_at: new Date().toISOString(), ...payload })
      });
    } catch {
      // Webhook delivery is best-effort in the Phase 1 demo.
    }
  }

  private publicApiKey(key: { id: string; userId?: string; prefix: string; quota: number; scopes: unknown; rentalId?: string | null; showId?: string | null; status?: string; isTest?: boolean; allowedIps?: unknown; rateLimit?: number; revokeAt?: Date | null; suspendUntil?: Date | null; createdAt: Date }) {
    return {
      id: key.id,
      prefix: key.prefix,
      quota: key.quota,
      scopes: Array.isArray(key.scopes) ? key.scopes : FULL_API_KEY_SCOPES,
      rentalId: key.rentalId ?? null,
      showId: key.showId ?? null,
      status: key.status ?? "active",
      isTest: key.isTest ?? false,
      allowedIps: Array.isArray(key.allowedIps) ? key.allowedIps : [],
      rateLimit: key.rateLimit ?? 60,
      revokeAt: key.revokeAt ?? null,
      suspendUntil: key.suspendUntil ?? null,
      createdAt: key.createdAt
    };
  }

  private async ensureDemoUser() {
    const existing = await this.prisma.user.findUnique({ where: { email: "demo@smartqr.vn" } });
    if (existing) return existing.id;
    const passwordHash = await this.auth.hashPassword("demo123456");
    const user = await this.prisma.user.create({ data: { email: "demo@smartqr.vn", passwordHash } });
    return user.id;
  }

  private authUser(user: { id: string; email: string; role: string }) {
    return { id: user.id, email: user.email, role: user.role };
  }

  private profileUser(user: {
    id: string;
    email: string;
    role: string;
    fullName?: string | null;
    phone?: string | null;
    addressLine?: string | null;
    provinceName?: string | null;
    provinceCode?: string | null;
    districtName?: string | null;
    districtCode?: string | null;
    wardName?: string | null;
    wardCode?: string | null;
  }) {
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName ?? null,
      phone: user.phone ?? null,
      addressLine: user.addressLine ?? null,
      provinceName: user.provinceName ?? null,
      provinceCode: user.provinceCode ?? null,
      districtName: user.districtName ?? null,
      districtCode: user.districtCode ?? null,
      wardName: user.wardName ?? null,
      wardCode: user.wardCode ?? null
    };
  }

  private async uniqueSlug(name: string) {
    const base = name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || `show-${crypto.randomBytes(4).toString("hex")}`;
    let slug = base;
    let index = 1;
    while (await this.prisma.show.findUnique({ where: { slug } })) {
      slug = `${base}-${index}`;
      index += 1;
    }
    return slug;
  }
}

/** Calendar months (31 Jan + 1 month = 28/29 Feb, not 3 Mar). */
function addMonths(date: Date, months: number) {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}
