// Định nghĩa phản hồi HTTP cho các endpoint kiểm tra tình trạng hệ thống.
import { ApiProperty } from '@nestjs/swagger';

/** Mô tả phản hồi cho phép đo tiến trình còn sống. */
export class LivenessDto {
  @ApiProperty({ enum: ['ok'], example: 'ok' })
  status!: 'ok';

  @ApiProperty({ example: 'emukey-api' })
  service!: 'emukey-api';
}

/** Mô tả phản hồi cho phép đo khả năng phục vụ. */
export class ReadinessDto {
  @ApiProperty({ enum: ['ok', 'degraded'] })
  status!: 'ok' | 'degraded';

  @ApiProperty({
    additionalProperties: { enum: ['up', 'down'], type: 'string' },
    example: { blockchain: 'up', postgres: 'up', redis: 'up' },
    type: 'object',
  })
  dependencies!: Record<string, 'up' | 'down'>;
}
