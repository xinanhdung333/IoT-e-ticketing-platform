import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { PrismaService } from "../services/prisma.service";
import { TicketVerificationService } from "../services/ticket-verification.service";
import { AccessControlService } from "../services/access-control.service";
import { TicketsController } from "./tickets.controller";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import crypto from "node:crypto";

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: ["../../api/.env", ".env"] }), ThrottlerModule.forRoot([{
    ttl: 60_000,
    limit: 600,
    getTracker: (request: { headers?: Record<string, string | string[] | undefined>; ip?: string }) => {
      const token = request.headers?.["x-gate-token"];
      if (typeof token === "string" && token) return crypto.createHash("sha256").update(token).digest("hex");
      return request.ip ?? "unknown";
    }
  }])],
  controllers: [TicketsController],
  providers: [PrismaService, AccessControlService, TicketVerificationService, { provide: APP_GUARD, useClass: ThrottlerGuard }]
})
export class AppModule {}
