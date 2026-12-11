// Khai báo hợp đồng HTTP cho kích hoạt, quản lý thiết bị, vòng đời và entitlement.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Allow,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  ValidateIf,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  CHAIN_COMMAND_STATUSES,
  LICENSE_LIFECYCLE_COMMANDS,
  type LicenseLifecycleCommand,
  type LicenseLifecycleHistoryItem,
} from './licensing.types.js';

/** Nhận dữ liệu kích hoạt và bằng chứng từ thiết bị. */
export class ActivateDeviceDto {
  /** Deprecated client hint retained for one compatibility window; authorization always resolves from activationKey. */
  @ApiPropertyOptional({ format: 'uuid', deprecated: true })
  @IsOptional()
  @IsUUID()
  licenseId?: string;
  @ApiProperty({ pattern: '^0x[0-9a-fA-F]{64}$', description: 'Bearer activation credential supplied by the enterprise administrator' })
  @IsString()
  @Matches(/^0x[0-9a-fA-F]{64}$/)
  activationKey!: `0x${string}`;

  @ApiProperty({ minLength: 16, maxLength: 512 })
  @IsString()
  @MinLength(16)
  @MaxLength(512)
  challenge!: string;

  @ApiProperty({ minLength: 1, maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  deviceRef!: string;

  @ApiProperty({ description: 'EVM address corresponding to the device signing key' })
  @IsString()
  @Matches(/^0x[0-9a-fA-F]{40}$/)
  devicePublicKey!: `0x${string}`;

  @ApiProperty({ description: 'EIP-191 signature over the activation challenge' })
  @IsString()
  @Matches(/^0x[0-9a-fA-F]{130}$/)
  proof!: `0x${string}`;
}

/** Nhận bằng chứng cần để gỡ thiết bị trong luồng cục bộ. */
export class RevokeDeviceDto {
  @ApiProperty({ minLength: 32 })
  @IsString()
  @MinLength(32)
  actionToken!: string;

  @ApiProperty({ pattern: '^0x[0-9a-fA-F]{64}$' })
  @IsString()
  @Matches(/^0x[0-9a-fA-F]{64}$/)
  activationKey!: `0x${string}`;

  @ApiProperty()
  @IsString()
  @MinLength(16)
  @MaxLength(128)
  challenge!: string;

  @ApiProperty({ description: 'EIP-191 signature over the revoke challenge' })
  @IsString()
  @Matches(/^0x[0-9a-fA-F]{130}$/)
  proof!: `0x${string}`;
}

/** Nhận yêu cầu gỡ thiết bị từ xa có xác minh bổ sung. */
export class RemoteRevokeDeviceDto {
  @ApiProperty({ minLength: 32 })
  @IsString()
  @MinLength(32)
  actionToken!: string;

  @ApiProperty({ minLength: 1 })
  @IsString()
  @MinLength(1)
  currentPassword!: string;
}

/** Ràng buộc dữ liệu xác minh để khôi phục khóa kích hoạt. */
export class ActivationKeyRecoveryDto {
  @ApiProperty({ minLength: 32 })
  @IsString()
  @MinLength(32)
  actionToken!: string;

  @ApiProperty({ minLength: 1 })
  @IsString()
  @MinLength(1)
  currentPassword!: string;
}

/** Nhận xác minh cần thiết để yêu cầu xoay khóa. */
export class RotateActivationKeyDto {
  @ApiProperty({ minLength: 32 })
  @IsString()
  @MinLength(32)
  actionToken!: string;

  @ApiProperty({ pattern: '^0x[0-9a-fA-F]{64}$' })
  @IsString()
  @Matches(/^0x[0-9a-fA-F]{64}$/)
  currentKey!: `0x${string}`;
}

/** Ràng buộc dữ liệu mô tả thiết bị có thể cập nhật. */
export class UpdateDeviceMetadataDto {
  @ApiPropertyOptional({ maxLength: 80 }) @IsOptional() @IsString() @MaxLength(80) displayName?: string;
  @ApiPropertyOptional({ enum: ['ANDROID','IOS','WINDOWS','MACOS','LINUX','WEB','UNKNOWN'] })
  @IsOptional() @IsIn(['ANDROID','IOS','WINDOWS','MACOS','LINUX','WEB','UNKNOWN']) platform?: string;
}

/** Nhận dữ liệu xác minh cho thao tác nhạy cảm trên license. */
export class ResolveLicensingActionDto {
  @ApiProperty({ minLength: 20 })
  @IsString()
  @MinLength(20)
  actionToken!: string;
}

/** Mô tả kết quả đổi bằng chứng xác minh lấy quyền thao tác. */
export class LicensingActionResolutionDto {
  @ApiProperty({ enum: ['ROTATE_KEY', 'REVOKE_DEVICE', 'REMOTE_REVOKE_DEVICE', 'KEY_RECOVERY'] })
  action!: string;
  @ApiProperty({ format: 'uuid' })
  licenseId!: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String })
  deviceId!: string | null;
  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'Existing recovery command to track after the email token has been used' })
  recoveryCommandId?: string;
}

/** Mô tả phản hồi của yêu cầu xác minh thao tác license. */
export class LicensingActionVerificationDto {
  @ApiProperty({ enum: ['ROTATE_KEY', 'REVOKE_DEVICE', 'REMOTE_REVOKE_DEVICE', 'KEY_RECOVERY'] })
  @IsIn(['ROTATE_KEY', 'REVOKE_DEVICE', 'REMOTE_REVOKE_DEVICE', 'KEY_RECOVERY'])
  action!: 'ROTATE_KEY' | 'REVOKE_DEVICE' | 'REMOTE_REVOKE_DEVICE' | 'KEY_RECOVERY';

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  licenseId!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Required for device-scoped revoke actions' })
  @ValidateIf((value: LicensingActionVerificationDto) => value.action === 'REVOKE_DEVICE' || value.action === 'REMOTE_REVOKE_DEVICE')
  @IsUUID()
  deviceId?: string;
}

/** Nhận thông tin dùng để khởi tạo challenge kích hoạt. */
export class ActivationChallengeDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'License id for device-bound entitlement or revoke challenges; not required for activation.' })
  @IsOptional()
  @IsUUID()
  licenseId?: string;

  @ApiPropertyOptional({ pattern: '^0x[0-9a-fA-F]{64}$', description: 'Required for activation challenges; used to resolve the license without customer ownership.' })
  @IsOptional()
  @IsString()
  @Matches(/^0x[0-9a-fA-F]{64}$/)
  activationKey?: `0x${string}`;

  @ApiProperty({ enum: ['ACTIVATE_DEVICE', 'SELF_REVOKE_DEVICE', 'ISSUE_ENTITLEMENT', 'REFRESH_ENTITLEMENT'] })
  @IsIn(['ACTIVATE_DEVICE', 'SELF_REVOKE_DEVICE', 'ISSUE_ENTITLEMENT', 'REFRESH_ENTITLEMENT'])
  purpose!: 'ACTIVATE_DEVICE' | 'SELF_REVOKE_DEVICE' | 'ISSUE_ENTITLEMENT' | 'REFRESH_ENTITLEMENT';

  @ApiProperty({ minLength: 1, maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  deviceRef!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Set when requesting a challenge to revoke an existing device' })
  @IsOptional()
  @IsUUID()
  deviceId?: string;
}

/** Ràng buộc yêu cầu thay đổi vòng đời license. */
export class LicenseLifecycleDto {
  @ApiProperty({ enum: LICENSE_LIFECYCLE_COMMANDS })
  @IsIn(LICENSE_LIFECYCLE_COMMANDS)
  command!: LicenseLifecycleCommand;

  // The service validates these fields to return the lifecycle-specific error codes.
  @ApiProperty({ type: String, minLength: 3, maxLength: 500, description: 'Reason for the action, measured after trimming whitespace.' })
  @Allow()
  reason!: string;

  @ApiProperty({ type: Boolean, enum: [true], description: 'Explicit confirmation to perform the action.' })
  @Allow()
  confirmed!: true;
}

/** Mô tả một mục lịch sử thay đổi vòng đời. */
export class LicenseLifecycleHistoryItemDto implements LicenseLifecycleHistoryItem {
  @ApiProperty({ format: 'uuid' })
  commandId!: string;

  @ApiProperty({ enum: LICENSE_LIFECYCLE_COMMANDS })
  action!: LicenseLifecycleCommand;

  @ApiProperty({ type: String, nullable: true })
  reason!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  actorUserId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  actorName!: string | null;

  @ApiProperty({ format: 'date-time' })
  requestedAt!: string;

  @ApiProperty({ enum: CHAIN_COMMAND_STATUSES })
  status!: LicenseLifecycleHistoryItem['status'];

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  confirmedAt!: string | null;

  @ApiProperty({ type: String, pattern: '^0x[0-9a-fA-F]{64}$', nullable: true })
  transactionHash!: string | null;
}

/** Mô tả quyền sử dụng đã phát hành cho thiết bị. */
export class EntitlementDto {
  @ApiProperty()
  token!: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;

  @ApiProperty({ format: 'uuid' })
  licenseId!: string;

  @ApiProperty({ format: 'uuid' })
  deviceId!: string;

  @ApiProperty()
  entitlementVersion!: number;
}

/** Nhận dữ liệu để xác minh entitlement. */
export class EntitlementVerifyDto {
  @ApiProperty({ description: 'Signed entitlement JWT returned by issue or refresh' })
  @IsString()
  @MinLength(32)
  token!: string;
}

/** Trả kết quả kiểm tra hiệu lực entitlement. */
export class EntitlementValidationDto {
  @ApiProperty()
  bindingGeneration!: number;

  @ApiProperty({ enum: [true] })
  valid!: true;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;

  @ApiProperty({ format: 'uuid' })
  licenseId!: string;

  @ApiProperty({ format: 'uuid' })
  deviceId!: string;

  @ApiProperty()
  entitlementVersion!: number;

  @ApiProperty()
  keyVersion!: number;

  @ApiProperty({ additionalProperties: true, type: 'object' })
  rights!: Record<string, unknown>;
}

/** Nhận dữ liệu chứng minh quyền làm mới entitlement. */
export class EntitlementRefreshDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  licenseId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  deviceId!: string;

  @ApiProperty({ minLength: 16 })
  @IsString()
  @MinLength(16)
  challenge!: string;

  @ApiProperty({ description: 'EIP-191 device signature over the entitlement challenge' })
  @IsString()
  @Matches(/^0x[0-9a-fA-F]{130}$/)
  proof!: `0x${string}`;
}

/** Mô tả challenge dùng để xác minh quyền sở hữu thiết bị. */
export class DeviceChallengeDto {
  @ApiProperty({ format: 'uuid', description: 'Resolved license id; returned only after the activation credential has been accepted.' })
  licenseId!: string;

  @ApiProperty()
  challenge!: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;

  @ApiProperty()
  bindingGeneration!: number;

  @ApiProperty()
  keyVersion!: number;

  @ApiProperty({ enum: ['ACTIVATE_DEVICE', 'SELF_REVOKE_DEVICE', 'ISSUE_ENTITLEMENT', 'REFRESH_ENTITLEMENT'] })
  purpose!: string;
}

/** Mô tả lệnh được tạo từ một yêu cầu quản lý license. */
export class Phase6CommandDto {
  @ApiProperty({ format: 'uuid' })
  commandId!: string;

  @ApiProperty({ enum: CHAIN_COMMAND_STATUSES })
  status!: string;

  @ApiProperty({ format: 'uuid' })
  licenseId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String })
  deviceId!: string | null;
}

/** Biểu diễn tiến độ lệnh để client tra cứu sau khi gửi yêu cầu. */
export class Phase6CommandStatusDto extends Phase6CommandDto {
  @ApiProperty({ enum: ['ISSUE_LICENSE', 'RENEW_LICENSE', 'SUSPEND_LICENSE', 'RESUME_LICENSE', 'REVOKE_LICENSE', 'ROTATE_KEY', 'SYNC_DEVICE_COUNT'] })
  commandType!: string;

  @ApiPropertyOptional({ format: 'date-time', nullable: true, type: String })
  confirmedAt!: string | null;

  @ApiPropertyOptional({ pattern: '^0x[0-9a-fA-F]{64}$', nullable: true, type: String })
  transactionHash!: string | null;
}
