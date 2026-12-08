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

@ApiTags('knowledge')
@Controller('knowledge')
@UseGuards(AuthGuard, RolesGuard)
@ApiBearerAuth()
export class KnowledgeController {
  constructor(private readonly service: KnowledgeService) {}

  @Get('capabilities')
  @Roles('PROVIDER_ADMIN', 'SYSTEM_ADMIN')
  @ApiOkResponse({ type: KnowledgeCapabilitiesDto })
  capabilities(@CurrentUser() actor: AuthPrincipal) {
    return this.service.capabilities(actor);
  }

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

  @Get('documents/:id')
  @Roles('CUSTOMER', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN')
  @ApiOkResponse({ type: KnowledgeDocumentDetailDto })
  detail(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(actor, id);
  }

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

  @Post('query')
  @HttpCode(200)
  @Roles('CUSTOMER', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN')
  @ApiOkResponse({ type: KnowledgeSourceDto, isArray: true })
  query(@CurrentUser() actor: AuthPrincipal, @Body() dto: KnowledgeQueryDto) {
    return this.service.search(actor, dto.question);
  }
}

// PUBLIC READ CONTROLLER - No Auth Required
@ApiTags('public-knowledge')
@Controller('knowledge/public')
export class PublicKnowledgeController {
  constructor(private readonly service: KnowledgeService) {}

  @Get('documents')
  @ApiOperation({ summary: 'List public published knowledge documents with filters' })
  @ApiOkResponse({ type: PublicKnowledgeListResponseDto })
  list(@Query() query: PublicKnowledgeQueryDto) {
    return this.service.listPublic(query);
  }

  @Get('documents/:id')
  @ApiOperation({ summary: 'Get a public published knowledge document by ID' })
  @ApiOkResponse({ type: PublicKnowledgeDetailDto })
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.detailPublic(id);
  }
}
