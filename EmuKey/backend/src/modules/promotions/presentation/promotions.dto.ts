// Định nghĩa dữ liệu nhập, dữ liệu công khai và báo giá khuyến mãi.
import { ApiProperty, ApiPropertyOptional, OmitType, PartialType, PickType } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { CreateOrderDto } from '../../commerce-payment/presentation/commerce.dto.js';
import { DISCOUNT_TYPES, PROMOTION_APPLIES_TO, PROMOTION_STATUSES, type PromotionOffer } from '../domain/promotion-pricing.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const codePattern = /^\s*[A-Za-z0-9_-]{1,32}\s*$/;
const dateOptions = { strict: true, strictSeparator: true };
const zonedDateTime = /T.*(?:Z|[+-]\d{2}:\d{2})$/;

/** Định nghĩa dữ liệu nhập, dữ liệu công khai và báo giá khuyến mãi. */
export class CreatePromotionDto {
  @ApiProperty({ maxLength: 32, pattern: '^[A-Za-z0-9_-]{1,32}$' })
  @IsString() @Matches(codePattern)
  code!: string;

  @ApiProperty({ maxLength: 120 })
  @IsString() @MaxLength(120) @Matches(/\S/)
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional() @IsString()
  description?: string | null;

  @ApiProperty({ enum: DISCOUNT_TYPES })
  @IsIn(DISCOUNT_TYPES)
  discountType!: PromotionOffer['discountType'];

  @ApiProperty({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'Percentage from 1 to 100 or VND for a fixed discount.' })
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER)
  discountValue!: number;

  @ApiPropertyOptional({ type: Number, minimum: 1, nullable: true })
  @IsOptional() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER)
  maxDiscountVnd?: number | null;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER)
  minOrderVnd?: number;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional() @Matches(uuidPattern)
  productId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional() @Matches(uuidPattern)
  planId?: string | null;

  @ApiPropertyOptional({ enum: PROMOTION_APPLIES_TO, default: 'ALL' })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsIn(PROMOTION_APPLIES_TO)
  appliesTo?: PromotionOffer['appliesTo'];

  @ApiPropertyOptional({ format: 'date-time' })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsISO8601(dateOptions) @Matches(zonedDateTime)
  startsAt?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  @IsOptional() @IsISO8601(dateOptions) @Matches(zonedDateTime)
  endsAt?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 1, maximum: 2147483647 })
  @IsOptional() @IsInt() @Min(1) @Max(2147483647)
  usageLimit?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 1, maximum: 2147483647 })
  @IsOptional() @IsInt() @Min(1) @Max(2147483647)
  perCustomerLimit?: number | null;

  @ApiPropertyOptional({ default: false })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  isPublic?: boolean;

  @ApiPropertyOptional({ enum: PROMOTION_STATUSES, default: 'ACTIVE' })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsIn(PROMOTION_STATUSES)
  status?: PromotionOffer['status'];
}

export class UpdatePromotionDto extends PartialType(CreatePromotionDto, { skipNullProperties: false }) {}

const ADMIN_STATUSES = ['ACTIVE', 'PAUSED'] as const;

export class UpdatePromotionStatusDto {
  @ApiProperty({ enum: ADMIN_STATUSES })
  @IsIn(ADMIN_STATUSES)
  status!: (typeof ADMIN_STATUSES)[number];
}

export class QuotePromotionDto extends OmitType(CreateOrderDto, ['promotionCode'] as const) {
  @ApiProperty({ maxLength: 32 })
  @IsString()
  code!: string;
}

export class PublicPromotionDto extends PickType(CreatePromotionDto, [
  'code', 'name', 'description', 'discountType', 'discountValue', 'maxDiscountVnd', 'minOrderVnd',
  'planId', 'appliesTo', 'endsAt',
] as const) {}

export class PromotionDto extends CreatePromotionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) providerUserId!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty() usedCount!: number;
  @ApiProperty() discountTotalVnd!: number;
}

export class AdminPromotionDto extends PromotionDto {
  @ApiProperty() providerName!: string;
}

class QuotedPromotionDto extends PickType(CreatePromotionDto, ['name', 'discountType', 'discountValue'] as const) {}

export class PromotionQuoteDto {
  @ApiProperty() code!: string;
  @ApiProperty() listPriceVnd!: number;
  @ApiProperty() discountVnd!: number;
  @ApiProperty() payableVnd!: number;
  @ApiProperty({ type: QuotedPromotionDto }) promotion!: QuotedPromotionDto;
}
