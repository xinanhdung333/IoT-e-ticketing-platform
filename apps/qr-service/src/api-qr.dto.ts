import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsUrl, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from "class-validator";

/** v1 accepts arbitrary resource types: integrations do not need server plugins. */
export class ApiCreateQrDto {
  @IsString() @IsNotEmpty() @MaxLength(100) resource_type!: string;
  @IsString() @IsNotEmpty() @MaxLength(255) resource_id!: string;
  @IsOptional() @IsString() @MaxLength(255) customer_ref?: string;
  @IsOptional() @IsObject() payload?: Record<string, unknown>;
  @IsOptional() @IsObject() metadata?: Record<string, unknown>;
  @IsOptional() @IsInt() @Min(60) ttl_seconds?: number;
  @IsOptional() @IsInt() @Min(1) @Max(1000000) max_uses?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) @MaxLength(128, { each: true }) allowed_gate_ids?: string[];
  @IsOptional() @IsDateString() not_before?: string;
  // Smart Pass
  @IsOptional() @IsString() @MaxLength(120) holder_name?: string;
  @IsOptional() @IsUrl({ protocols: ["https", "http"], require_tld: false }) @MaxLength(2048) holder_photo_url?: string;
  /** true: the gate only accepts the rotating code shown on the pass page (anti-screenshot). */
  @IsOptional() @IsBoolean() dynamic?: boolean;
  // Access rules
  /** Zone keys this code may enter; omit for all zones. */
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(64, { each: true }) zones?: string[];
  /** Weekly time windows: { tz, windows: [{ days: [1,3,5], from: "06:00", to: "22:00" }] } */
  @IsOptional() @IsObject() schedule?: Record<string, unknown>;
  /** Validity counted from the first accepted scan, e.g. 7200 = 2 hours from arrival (ttl_seconds stays the latest end). */
  @IsOptional() @IsInt() @Min(60) @Max(31536000) valid_for_seconds?: number;
}

/** Renew a pass in place: same id, same pass_url, same printed QR. */
export class ApiExtendQrDto {
  /** Adds this many seconds to the current expiry (or to now, if it already expired). */
  @IsOptional() @IsInt() @Min(60) @Max(31536000) extend_seconds?: number;
  /** Or set the new expiry directly. */
  @IsOptional() @IsDateString() expires_at?: string;
  /** Adds uses, e.g. a renewed monthly pass gets another 1000 entries. */
  @IsOptional() @IsInt() @Min(1) @Max(1000000) add_uses?: number;
}

export class ApiBulkCreateQrDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => ApiCreateQrDto)
  resources!: ApiCreateQrDto[];
}

export class ApiVerifyQrDto {
  @IsOptional() @IsString() @MaxLength(8192) qr_jwt?: string;
  @IsOptional() @IsString() @MaxLength(8192) ticket_code?: string;
  @IsString() @IsNotEmpty() @MaxLength(128) gate_id!: string;
  /** Access control: "in" (default) or "out" at a two-way gate. */
  @IsOptional() @IsIn(["in", "out"]) direction?: "in" | "out";
}
