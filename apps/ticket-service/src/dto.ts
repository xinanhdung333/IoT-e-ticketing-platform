import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";

export class ApiVerifyQrDto {
  @IsOptional()
  @IsString()
  @MaxLength(8192)
  qr_jwt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8192)
  ticket_code?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  gate_id!: string;

  /** API-rental access control: "in" (default) or "out" at a two-way gate. */
  @IsOptional()
  @IsIn(["in", "out"])
  direction?: "in" | "out";

  /** A non-consuming validation pass used when a guard only needs to inspect a ticket. */
  @IsOptional()
  @IsIn(["check", "consume"])
  mode?: "check" | "consume";
}
