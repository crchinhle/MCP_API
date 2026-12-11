// Cung cấp API hội thoại, tin nhắn và bàn giao nhân viên hỗ trợ.
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import type { Response } from 'express';
import { ApiCursorPagination, parsePagination, setNextCursorHeader } from '../../platform/http/cursor-pagination.js';
import { CurrentUser, Roles } from '../identity-access/security.decorators.js';
import { AuthGuard, RolesGuard } from '../identity-access/security.guards.js';
import type { AuthPrincipal } from '../identity-access/identity.types.js';
import { AiAnswerDto, AiAskDto, AppendMessageDto, ConversationDto, CreateConversationDto, MessageDto, RequestSupportDto } from './assistance-support.dto.js';
import { AssistanceSupportService } from './assistance-support.service.js';
import { SupportClaimDto, CloseConversationDto } from './assistance-support.dto.js';

/** Cung cấp API hội thoại, tin nhắn và bàn giao nhân viên hỗ trợ. */
@ApiTags('assistance')
@Controller('conversations')
@UseGuards(AuthGuard, RolesGuard)
@ApiBearerAuth()
export class AssistanceSupportController {
  constructor(private readonly service: AssistanceSupportService) {}

  /** Phân trang hội thoại người gọi được phép xem. */
  @Get()
  @Roles('CUSTOMER', 'SUPPORT_STAFF', 'SYSTEM_ADMIN')
  @ApiCursorPagination({ type: ConversationDto, isArray: true })
  async list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: { limit?: unknown; cursor?: unknown },
    @Res({ passthrough: true }) response: Response,
  ) {
    const page = await this.service.listPage(actor, parsePagination(query));
    setNextCursorHeader(response, page.nextCursor);
    return page.items;
  }

  /** Trả một trang hàng đợi hỗ trợ cho tác nhân được cấp quyền. */
  @Get('queue')
  @Roles('SUPPORT_STAFF', 'SYSTEM_ADMIN')
  @ApiCursorPagination({ type: ConversationDto, isArray: true })
  async queue(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: { limit?: unknown; cursor?: unknown },
    @Res({ passthrough: true }) response: Response,
  ) {
    const page = await this.service.queuePage(actor, parsePagination(query));
    setNextCursorHeader(response, page.nextCursor);
    return page.items;
  }

  /** Tiếp nhận yêu cầu mở hội thoại từ khách hàng. */
  @Post()
  @Roles('CUSTOMER')
  @ApiCreatedResponse({ type: ConversationDto })
  create(@CurrentUser() actor: AuthPrincipal, @Body() dto: CreateConversationDto) { return this.service.createConversation(actor, dto); }

  /** Trả thông tin hội thoại trong phạm vi truy cập của người gọi. */
  @Get(':conversationId')
  @Roles('CUSTOMER', 'SUPPORT_STAFF', 'SYSTEM_ADMIN')
  @ApiOkResponse({ type: ConversationDto })
  find(@CurrentUser() actor: AuthPrincipal, @Param('conversationId', ParseUUIDPipe) conversationId: string) { return this.service.find(actor, conversationId); }

  /** Ghi tin nhắn mới qua luồng kiểm tra quyền hội thoại. */
  @Post(':conversationId/messages')
  @Roles('CUSTOMER', 'SUPPORT_STAFF')
  @ApiCreatedResponse({ type: MessageDto })
  append(@CurrentUser() actor: AuthPrincipal, @Param('conversationId', ParseUUIDPipe) conversationId: string, @Body() dto: AppendMessageDto) { return this.service.appendMessage(actor, conversationId, dto); }

  /** Phân trang tin nhắn của hội thoại mà tác nhân có quyền truy cập. */
  @Get(':conversationId/messages')
  @Roles('CUSTOMER', 'SUPPORT_STAFF', 'SYSTEM_ADMIN')
  @ApiCursorPagination({ type: MessageDto, isArray: true })
  async messages(
    @CurrentUser() actor: AuthPrincipal,
    @Param('conversationId', ParseUUIDPipe) conversationId: string,
    @Query() query: { limit?: unknown; cursor?: unknown },
    @Res({ passthrough: true }) response: Response,
  ) {
    const page = await this.service.listMessagesPage(actor, conversationId, parsePagination(query));
    setNextCursorHeader(response, page.nextCursor);
    return page.items;
  }

  /** Yêu cầu AI trả lời trong hội thoại của khách hàng. */
  @Post(':conversationId/ai-ask')
  @HttpCode(200)
  @Roles('CUSTOMER')
  @ApiOkResponse({ type: AiAnswerDto })
  askAi(@CurrentUser() actor: AuthPrincipal, @Param('conversationId', ParseUUIDPipe) conversationId: string, @Body() dto: AiAskDto) { return this.service.askAi(actor, conversationId, dto.question, dto.clientMessageId); }

  /** Chuyển hội thoại của khách sang hàng đợi hỗ trợ. */
  @Post(':conversationId/request-support')
  @HttpCode(200)
  @Roles('CUSTOMER')
  @ApiOperation({ summary: 'Escalate an AI conversation to the Support queue' })
  @ApiOkResponse({ type: ConversationDto })
  requestSupport(@CurrentUser() actor: AuthPrincipal, @Param('conversationId', ParseUUIDPipe) conversationId: string, @Body() dto: RequestSupportDto) { return this.service.requestSupport(actor, conversationId, dto.reason); }

  /** Trả tin nhắn xem trước cho nhân viên đang xem hàng đợi. */
  @Get(':conversationId/messages/queue-preview')
  @Roles('SUPPORT_STAFF', 'SYSTEM_ADMIN')
  @ApiOperation({ summary: 'Preview messages for an unclaimed queue item' })
  @ApiOkResponse({ type: MessageDto, isArray: true })
  queuePreviewMessages(@CurrentUser() actor: AuthPrincipal, @Param('conversationId', ParseUUIDPipe) conversationId: string) { return this.service.listQueuePreviewMessages(actor, conversationId); }

  /** Giao phiên hỗ trợ cho nhân viên nhận xử lý. */
  @Post(':conversationId/claim')
  @HttpCode(200)
  @Roles('SUPPORT_STAFF')
  @ApiOkResponse({ type: ConversationDto })
  claim(@CurrentUser() actor: AuthPrincipal, @Param('conversationId', ParseUUIDPipe) conversationId: string) { return this.service.claim(actor, conversationId); }

  /** Trả hội thoại về hàng đợi khi nhân viên bàn giao. */
  @Post(':conversationId/release')
  @HttpCode(200)
  @Roles('SUPPORT_STAFF')
  @ApiOperation({ summary: 'Release a claimed conversation back to the queue' })
  @ApiOkResponse({ type: ConversationDto })
  release(@CurrentUser() actor: AuthPrincipal, @Param('conversationId', ParseUUIDPipe) conversationId: string, @Body() dto: SupportClaimDto) { return this.service.release(actor, conversationId, dto.claimVersion); }

  /** Gia hạn lease xử lý theo phiên bản claim của nhân viên. */
  @Post(':conversationId/heartbeat')
  @HttpCode(200)
  @Roles('SUPPORT_STAFF')
  @ApiOkResponse({ type: ConversationDto })
  heartbeat(@CurrentUser() actor: AuthPrincipal, @Param('conversationId', ParseUUIDPipe) conversationId: string, @Body() dto: SupportClaimDto) { return this.service.heartbeat(actor,conversationId,dto.claimVersion); }

  /** Đóng hội thoại theo quyền của tác nhân và thông tin claim nếu có. */
  @Post(':conversationId/close')
  @HttpCode(200)
  @Roles('CUSTOMER', 'SUPPORT_STAFF', 'SYSTEM_ADMIN')
  @ApiOkResponse({ type: ConversationDto })
  close(@CurrentUser() actor: AuthPrincipal, @Param('conversationId', ParseUUIDPipe) conversationId: string, @Body() dto: CloseConversationDto) { return this.service.close(actor, conversationId, dto?.claimVersion); }
}
