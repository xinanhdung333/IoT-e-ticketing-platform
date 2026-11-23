import { Body, Controller, Headers, Post, UnauthorizedException } from "@nestjs/common";
import { ApiVerifyQrDto } from "../dto";
import { TicketVerificationService } from "../services/ticket-verification.service";

@Controller("api/v1/tickets")
export class TicketsController {
  constructor(private readonly ticketVerification: TicketVerificationService) {}

  @Post("verify")
  async verify(@Body() dto: ApiVerifyQrDto, @Headers("x-api-key") apiKey?: string, @Headers("x-internal-scan-secret") internalSecret?: string) {
    if (process.env.SCANNER_INTERNAL_SECRET && internalSecret === process.env.SCANNER_INTERNAL_SECRET) {
      return this.ticketVerification.verifyInternalShowTicket(dto);
    }
    if (internalSecret) throw new UnauthorizedException("Invalid internal scanner credential");
    return this.ticketVerification.verify(dto, apiKey);
  }

  @Post("verify-device")
  async verifyDevice(@Body() dto: ApiVerifyQrDto, @Headers("x-gate-token") gateToken?: string) {
    return this.ticketVerification.verifyDevice(dto, gateToken);
  }
}
