// Khai báo dữ liệu HTTP cho theo dõi lệnh và đối soát projection.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { OPEN_CHAIN_COMMAND_STATUSES, type ChainCommandStatus } from '../infrastructure/chain-command.repository.js';

/** Mô tả số liệu trạng thái phục vụ giám sát blockchain. */
export class BlockchainHealthDto {
  @ApiProperty() active_without_finality!: number;
  @ApiProperty() pending_events!: number;
  @ApiProperty() reorged_events!: number;
  @ApiProperty() unknown_commands!: number;
}

/** Mô tả kết quả kiểm tra và phục hồi projection. */
export class BlockchainProjectionRepairDto {
  @ApiProperty() commandRepairs!: number;
  @ApiProperty({ isArray: true, type: String }) licenseIds!: string[];
  @ApiProperty() licenseRepairs!: number;
  @ApiProperty() licenseFailures!: number;
  @ApiProperty() remainingMismatches!: number;
}

/** Gom kết quả đối soát và thông tin sức khỏe blockchain. */
export class BlockchainReconciliationDto {
  @ApiProperty({ type: BlockchainHealthDto }) health!: BlockchainHealthDto;
  @ApiProperty({ type: String, format: 'date-time' }) canonicalTime!: string;
  @ApiProperty({ isArray: true, type: String, format: 'uuid' }) expiredLicenseIds!: string[];
  @ApiProperty() indexedEvents!: number;
  @ApiProperty() processed!: boolean;
  @ApiProperty({ type: BlockchainProjectionRepairDto })
  projection!: BlockchainProjectionRepairDto;
  @ApiProperty({ isArray: true, type: String }) reconciledCommandIds!: string[];
}

/** Ràng buộc bộ lọc và phân trang cho danh sách lệnh vận hành. */
export class ChainCommandListQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 1_000_000 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  page = 1;

  @ApiPropertyOptional({ default: 25, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 25;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  licenseId?: string;
}

/** Mô tả các trường lệnh cần để người vận hành theo dõi. */
export class OperationsChainCommandDto {
  @ApiProperty({ format: 'uuid' }) commandId!: string;
  @ApiProperty({ format: 'uuid' }) licenseId!: string;
  @ApiProperty() publicLicenseId!: string;
  @ApiProperty() commandType!: string;
  @ApiProperty({ enum: [...OPEN_CHAIN_COMMAND_STATUSES, 'CONFIRMED', 'ABANDONED', 'SUPERSEDED'] })
  status!: ChainCommandStatus;
  @ApiProperty() attemptCount!: number;
  @ApiProperty({ type: String, nullable: true }) lastError!: string | null;
  @ApiProperty({ type: String, nullable: true }) transactionHash!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: Date;
}

/** Mô tả trang lệnh và dữ liệu phân trang. */
export class OperationsChainCommandPageDto {
  @ApiProperty({ type: [OperationsChainCommandDto] }) items!: OperationsChainCommandDto[];
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
  @ApiProperty() hasNextPage!: boolean;
}

/** Biểu diễn license sau khi đã kiểm tra dữ liệu canonical. */
export class OperationsReconciledLicenseDto {
  @ApiProperty({ format: 'uuid' }) licenseId!: string;
  @ApiProperty() publicLicenseId!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ type: String, format: 'date-time' }) expiresAt!: Date;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) lastAppliedChainEventId!: string | null;
}

/** Trả thông tin lệnh từ một lần đối soát theo ID. */
export class ChainCommandReconciliationDto {
  @ApiProperty({ type: OperationsChainCommandDto }) command!: OperationsChainCommandDto;
  @ApiProperty({ type: OperationsReconciledLicenseDto }) license!: OperationsReconciledLicenseDto;
}

/** Trả kết quả đối soát ở phạm vi license. */
export class LicenseReconciliationDto {
  @ApiProperty({ type: OperationsReconciledLicenseDto }) license!: OperationsReconciledLicenseDto;
  @ApiProperty({ isArray: true, type: String, format: 'uuid' }) reconciledCommandIds!: string[];
}

/** Nhận dữ liệu truy vết cho yêu cầu phục hồi dead letter. */
export class DeadLetterRecoveryDto {
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  evidence?: Record<string, unknown>;

  @ApiProperty({ enum: ['REQUEUE_NO_SUBMISSION', 'RECONCILE_SAME_RAW', 'ABANDON_REVERTED', 'ABANDON_NO_EFFECT'] })
  @IsIn(['REQUEUE_NO_SUBMISSION', 'RECONCILE_SAME_RAW', 'ABANDON_REVERTED', 'ABANDON_NO_EFFECT'])
  mode!: 'REQUEUE_NO_SUBMISSION' | 'RECONCILE_SAME_RAW' | 'ABANDON_REVERTED' | 'ABANDON_NO_EFFECT';

  @ApiProperty({ minLength: 3, maxLength: 2_000 })
  @IsString()
  @Length(3, 2_000)
  reason!: string;
}
