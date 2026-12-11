// Định nghĩa cấu trúc phản hồi lỗi HTTP dùng chung.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** Mô tả mã lỗi, thông báo và chi tiết lỗi công khai. */
export class ApiErrorDto {
  @ApiProperty({ example: 'NOT_FOUND' })
  code!: string;

  @ApiProperty({ example: 'Not Found' })
  message!: string;

  @ApiPropertyOptional({ description: 'Safe structured validation details.' })
  details?: unknown;

  @ApiProperty({ example: '01JREQUESTTRACE' })
  traceId!: string;
}

/** Bao lỗi API trong cấu trúc phản hồi nhất quán. */
export class ApiErrorEnvelopeDto {
  @ApiProperty({ type: ApiErrorDto })
  error!: ApiErrorDto;
}
