// Cung cấp API trợ lý và tìm kiếm danh mục cho khách chưa đăng nhập.
import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { PublicAssistantService } from '../application/public-assistant.service.js';
import {
  PublicAiAskDto,
  PublicAiAnswerDto,
  PublicCatalogSearchDto,
  PublicCatalogSearchResultDto,
} from '../assistance-support.dto.js';

/** Cung cấp API trợ lý và tìm kiếm danh mục cho khách chưa đăng nhập. */
@ApiTags('public-assistant')
@Controller('public/assistant')
export class PublicAssistantController {
  constructor(private readonly service: PublicAssistantService) {}

  /** Tra sản phẩm danh mục phù hợp với truy vấn của người dùng. */
  @Post('catalog-search')
  @HttpCode(200)
  @ApiOperation({ summary: 'Find published catalog products by semantic similarity' })
  @ApiOkResponse({ type: PublicCatalogSearchResultDto })
  searchCatalog(@Body() dto: PublicCatalogSearchDto, @Req() request: Request) {
    return this.service.searchCatalog(dto.query, request.ip ?? request.socket.remoteAddress ?? 'unknown');
  }

  /** Xử lý câu hỏi của khách chưa đăng nhập và trả lời dựa trên nguồn. */
  @Post('ask')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Ask about published Catalog and approved public Knowledge in an expiring guest session',
  })
  @ApiOkResponse({ type: PublicAiAnswerDto })
  ask(@Body() dto: PublicAiAskDto, @Req() request: Request) {
    return this.service.ask(
      dto,
      request.ip ?? request.socket.remoteAddress ?? 'unknown',
    );
  }
}
