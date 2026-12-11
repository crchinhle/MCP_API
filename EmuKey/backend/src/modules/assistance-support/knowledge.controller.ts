// Cung cấp API quản lý kho tri thức và tra cứu tài liệu công khai.
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiCursorPagination, parsePagination, setNextCursorHeader } from '../../platform/http/cursor-pagination.js';
import { CurrentUser, Roles } from '../identity-access/security.decorators.js';
import { AuthGuard, RolesGuard } from '../identity-access/security.guards.js';
import type { AuthPrincipal } from '../identity-access/identity.types.js';
import {
  CreateKnowledgeDocumentDto,
  KnowledgeCapabilitiesDto,
  KnowledgeChunkDto,
  KnowledgeDocumentDetailDto,
  KnowledgeDocumentDto,
  KnowledgeQueryDto,
  KnowledgeSourceDto,
  PublicKnowledgeDetailDto,
  PublicKnowledgeListResponseDto,
  PublicKnowledgeQueryDto,
  PublishKnowledgeDocumentDto,
} from './knowledge.dto.js';
import { KnowledgeService } from './knowledge.service.js';

/** Cung cấp API quản lý kho tri thức và tra cứu tài liệu công khai. */
@ApiTags('knowledge')
@Controller('knowledge')
@UseGuards(AuthGuard, RolesGuard)
@ApiBearerAuth()
export class KnowledgeController {
  constructor(private readonly service: KnowledgeService) {}

  /** Trả khả năng và giới hạn xử lý tài liệu của kho tri thức. */
  @Get('capabilities')
  @Roles('PROVIDER_ADMIN', 'SYSTEM_ADMIN')
  @ApiOkResponse({ type: KnowledgeCapabilitiesDto })
  capabilities(@CurrentUser() actor: AuthPrincipal) {
    return this.service.capabilities(actor);
  }

  /** Đọc nội dung đoạn trích trong phạm vi tài liệu được phép truy cập. */
  @Get('documents/:id/chunks/:chunkId')
  @Roles('CUSTOMER', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN')
  @ApiOkResponse({ type: KnowledgeChunkDto })
  chunk(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('chunkId', ParseUUIDPipe) chunkId: string,
  ) {
    return this.service.chunk(actor, id, chunkId);
  }

  /** Trả danh sách tài liệu theo quyền quản lý hoặc phạm vi công khai của endpoint. */
  @Get('documents')
  @Roles('CUSTOMER', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN')
  @ApiCursorPagination({ type: KnowledgeDocumentDto, isArray: true })
  async list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: { limit?: unknown; cursor?: unknown },
    @Res({ passthrough: true }) response: Response,
  ) {
    const page = await this.service.listPage(actor, parsePagination(query));
    setNextCursorHeader(response, page.nextCursor);
    return page.items;
  }

  /** Tiếp nhận tệp tài liệu để tạo một phiên bản kho tri thức. */
  @Post('documents')
  @Roles('PROVIDER_ADMIN', 'SYSTEM_ADMIN')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10_485_760 } }))
  @ApiCreatedResponse({ type: KnowledgeDocumentDto })
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() dto: CreateKnowledgeDocumentDto,
    @UploadedFile() file?: { originalname: string; mimetype: string; size: number; buffer: Buffer },
  ) {
    return this.service.create(actor, { ...dto, ...(file ? { file } : {}) });
  }

  /** Trả chi tiết tài liệu theo phạm vi hiển thị của endpoint. */
  @Get('documents/:id')
  @Roles('CUSTOMER', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN')
  @ApiOkResponse({ type: KnowledgeDocumentDetailDto })
  detail(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(actor, id);
  }

  /** Công bố phiên bản tài liệu để đưa vào luồng tra cứu. */
  @Post('documents/:id/publish')
  @HttpCode(200)
  @Roles('SYSTEM_ADMIN')
  @ApiOkResponse({ type: KnowledgeDocumentDto })
  publish(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PublishKnowledgeDocumentDto,
  ) {
    return this.service.publish(actor, id, dto.expectedCurrentVersion);
  }

  /** Tra cứu nguồn tri thức phù hợp với câu hỏi. */
  @Post('query')
  @HttpCode(200)
  @Roles('CUSTOMER', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN')
  @ApiOkResponse({ type: KnowledgeSourceDto, isArray: true })
  query(@CurrentUser() actor: AuthPrincipal, @Body() dto: KnowledgeQueryDto) {
    return this.service.search(actor, dto.question);
  }
}

// PUBLIC READ CONTROLLER - No Auth Required
/** Phục vụ danh sách và chi tiết tài liệu tri thức công khai. */
@ApiTags('public-knowledge')
@Controller('knowledge/public')
export class PublicKnowledgeController {
  constructor(private readonly service: KnowledgeService) {}

  /** Trả danh sách tài liệu theo quyền quản lý hoặc phạm vi công khai của endpoint. */
  @Get('documents')
  @ApiOperation({ summary: 'List public published knowledge documents with filters' })
  @ApiOkResponse({ type: PublicKnowledgeListResponseDto })
  list(@Query() query: PublicKnowledgeQueryDto) {
    return this.service.listPublic(query);
  }

  /** Trả chi tiết tài liệu theo phạm vi hiển thị của endpoint. */
  @Get('documents/:id')
  @ApiOperation({ summary: 'Get a public published knowledge document by ID' })
  @ApiOkResponse({ type: PublicKnowledgeDetailDto })
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.detailPublic(id);
  }
}
