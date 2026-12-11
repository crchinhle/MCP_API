// Công bố hai endpoint kiểm tra tiến trình và trạng thái sẵn sàng của API.
import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';

import { ApiErrorEnvelopeDto } from '../http/api-error.dto.js';
import { SkipGlobalRateLimit } from '../http/global-rate-limit.js';
import { LivenessDto, ReadinessDto } from './health.dto.js';
import { PlatformReadinessService } from './platform-readiness.service.js';

/** Định tuyến yêu cầu liveness và readiness cho công cụ vận hành. */
@ApiTags('platform')
@Controller('health')
@SkipGlobalRateLimit()
export class HealthController {
  constructor(private readonly readiness: PlatformReadinessService) {}

  /** Xác nhận tiến trình HTTP còn phản hồi. */
  @Get('live')
  @ApiOperation({ summary: 'Process liveness' })
  @ApiOkResponse({ type: LivenessDto })
  live(): LivenessDto {
    return { status: 'ok', service: 'emukey-api' };
  }

  /** Kiểm tra phụ thuộc và báo khi API chưa sẵn sàng phục vụ. */
  @Get('ready')
  @ApiOperation({ summary: 'PostgreSQL, Redis and blockchain readiness' })
  @ApiOkResponse({ type: ReadinessDto })
  @ApiServiceUnavailableResponse({ type: ApiErrorEnvelopeDto })
  async ready(): Promise<ReadinessDto> {
    const result = await this.readiness.check();
    if (result.status === 'degraded') {
      throw new ServiceUnavailableException();
    }
    return result;
  }
}
