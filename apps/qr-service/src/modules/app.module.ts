import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { PrismaService } from "../services/prisma.service";
import { RedisService } from "../services/redis.service";
import { AuthService } from "../security/auth.service";
import { QrPlatformService } from "../services/qr-platform.service";
import { WebhookDeliveryService } from "../services/webhook-delivery.service";
import { SystemSettingsService } from "../services/system-settings.service";
import { PassesController, QrCodesController } from "./qr-codes.controller";
import { AccessController } from "./access.controller";
import { AccessAdminService } from "../services/access-admin.service";

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: ["../../api/.env", ".env"] })],
  controllers: [QrCodesController, PassesController, AccessController],
  providers: [PrismaService, AccessAdminService, RedisService, AuthService, QrPlatformService, WebhookDeliveryService, SystemSettingsService]
})
export class AppModule {}
