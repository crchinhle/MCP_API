// Khai báo dữ liệu HTTP dành cho cấu hình tích hợp, thiết bị và lần giao khóa.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/** Nhận dữ liệu dùng để xác định trạng thái kích hoạt phía nhà cung cấp. */
export class ProviderActivationQueryDto {
  @ApiProperty({ type: [String], maxItems: 100 })
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(100) @IsUUID(undefined, { each: true })
  licenseIds!: string[];
}

/** Ràng buộc dữ liệu đầu vào để gỡ thiết bị từ hệ thống đích. */
export class RemoveProviderDeviceDto {
  @ApiProperty() @IsInt() @Min(1) keyVersion!: number;
}

/** Biểu diễn thiết bị đã đăng ký ở hệ thống nhà cung cấp. */
export class ProviderRegisteredDeviceDto {
  @ApiProperty() id!: string;
  @ApiProperty() registeredAt!: string;
  @ApiPropertyOptional({ nullable: true, type: String }) deviceName?: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' }) lastSeenAt?: string | null;
}

/** Biểu diễn chi tiết kích hoạt khóa và các thiết bị liên quan. */
export class ProviderKeyActivationDto {
  @ApiProperty() licenseId!: string;
  @ApiProperty() keyVersion!: number;
  @ApiProperty({ nullable: true, type: String }) firstActivatedAt!: string | null;
  @ApiProperty({ nullable: true, type: Boolean }) trackingComplete!: boolean | null;
  @ApiProperty({ nullable: true, type: Number }) activeDevices!: number | null;
  @ApiProperty({ nullable: true, type: Number }) revision!: number | null;
  @ApiPropertyOptional({ type: [ProviderRegisteredDeviceDto] }) devices?: ProviderRegisteredDeviceDto[];
}

/** Ràng buộc cấu hình và thông tin xác thực của kết nối. */
export class SaveProviderIntegrationDto {
  @ApiProperty() @IsString() @MaxLength(2048) endpointUrl!: string;
  @ApiPropertyOptional({ writeOnly: true })
  @IsOptional()
  @IsString()
  @MinLength(24)
  @MaxLength(512)
  token?: string;
  @ApiProperty() @IsInt() @Min(0) configVersion!: number;
  @ApiProperty() @IsBoolean() authorized!: boolean;
}
/** Nhận trạng thái tích hợp mà nhà cung cấp muốn thiết lập. */
export class ProviderIntegrationStateDto {
  @ApiProperty({ enum: ['ENABLE', 'DISABLE'] })
  @IsIn(['ENABLE', 'DISABLE'])
  action!: 'ENABLE' | 'DISABLE';
  @ApiProperty() @IsInt() @Min(1) configVersion!: number;
}
/** Nhận lý do thử giao lại để lưu dấu vận hành. */
export class RetryProviderDeliveryDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(1000) reason!: string;
}

/** Mô tả cấu hình và trạng thái tích hợp trả qua API. */
export class ProviderIntegrationViewDto {
  @ApiProperty() endpointUrl!: string;
  @ApiProperty() configVersion!: number;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true, type: String }) verifiedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) authorizedAt!: string | null;
  @ApiProperty() hasCredential!: boolean;
}
/** Mô tả tiến độ, trạng thái và lỗi của lần giao khóa. */
export class ProviderDeliveryViewDto {
  @ApiProperty() id!: string;
  @ApiProperty() licenseId!: string;
  @ApiProperty() revision!: number;
  @ApiProperty() status!: string;
  @ApiProperty() attemptCount!: number;
  @ApiProperty({ nullable: true, type: String }) lastErrorCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) acceptedAt!: string | null;
  @ApiProperty() createdAt!: string;
}
