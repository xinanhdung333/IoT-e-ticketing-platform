import { Body, Controller, Get, Headers, Param, Patch, Post, UnauthorizedException } from "@nestjs/common";
import { RentalQueryService } from "../services/rental-query.service";

@Controller("api-rentals")
export class ApiRentalsController {
  constructor(private readonly rentals: RentalQueryService) {}

  @Get()
  list(@Headers("x-user-id") userId?: string) {
    if (!userId) throw new UnauthorizedException("Login required");
    return this.rentals.list(userId);
  }

  @Post()
  create(@Headers("x-user-id") userId: string | undefined, @Body() body: {
    app_name?: string;
    website?: string;
    callback_url?: string;
    plan?: "starter" | "business";
    duration?: number;
    scopes?: string[];
    payment_method?: "payos_demo" | "momo";
    hardware_gates?: number;
    shipping?: { name?: string; phone?: string; address?: string; note?: string };
  }) {
    if (!userId) throw new UnauthorizedException("Login required");
    return this.rentals.create(userId, body);
  }

  @Patch(":id")
  update(@Headers("x-user-id") userId: string | undefined, @Param("id") id: string, @Body() body: { app_name?: string; website?: string | null; callback_url?: string | null }) {
    if (!userId) throw new UnauthorizedException("Login required");
    return this.rentals.update(userId, id, body ?? {});
  }

  @Post(":id/renew")
  renew(@Headers("x-user-id") userId: string | undefined, @Param("id") id: string, @Body() body: { duration?: number; payment_method?: "payos_demo" | "momo" }) {
    if (!userId) throw new UnauthorizedException("Login required");
    return this.rentals.renew(userId, id, body?.duration, body?.payment_method);
  }

  @Post(":id/pay")
  pay(@Headers("x-user-id") userId: string | undefined, @Param("id") id: string, @Body() body: { payment_method?: "payos_demo" | "momo" }) {
    if (!userId) throw new UnauthorizedException("Login required");
    return this.rentals.pay(userId, id, body?.payment_method);
  }
}
