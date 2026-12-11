// Điều phối hội thoại, bàn giao hỗ trợ và trả lời AI theo quyền người dùng.
import type { Pagination } from '../../platform/http/cursor-pagination.js';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';

import type { AuthPrincipal } from '../identity-access/identity.types.js';
import type { AppendMessageDto, CreateConversationDto } from './assistance-support.dto.js';
import type { AssistanceSupportRepository } from './infrastructure/assistance-support.repository.js';
import type { AiAssistanceService } from './ai-assistance.service.js';
import type { PublicAssistantService } from './application/public-assistant.service.js';

/** Điều phối hội thoại, bàn giao hỗ trợ và trả lời AI theo quyền người dùng. */
export class AssistanceSupportService {
  constructor(
    private readonly repository: AssistanceSupportRepository,
    private readonly ai?: AiAssistanceService,
    private readonly aiRequests?: PublicAssistantService,
  ) {}

  /** Mở hội thoại cho khách hàng với ngữ cảnh được yêu cầu. */
  async createConversation(actor: AuthPrincipal, dto: CreateConversationDto) {
    this.requireCustomer(actor);
    if (dto.mode === 'SUPPORT' ? !dto.clientRequestId || !dto.initialMessage?.trim() : dto.initialMessage !== undefined) {
      throw new BadRequestException({ code: 'INVALID_CONVERSATION_INTENT' });
    }
    if ((dto.contextType ?? 'GENERAL') === 'GENERAL' && dto.contextId) throw new ConflictException({ code: 'INVALID_CONVERSATION_CONTEXT' });
    if ((dto.contextType ?? 'GENERAL') !== 'GENERAL' && !dto.contextId) throw new ConflictException({ code: 'INVALID_CONVERSATION_CONTEXT' });
    await this.limitSupport(actor, 'create', 10);
    try {
      return await this.repository.createConversation(actor.sub, dto);
    } catch (error) {
      if (error instanceof Error && error.message === 'CONVERSATION_CONTEXT_NOT_FOUND') throw new NotFoundException({ code: 'CONVERSATION_CONTEXT_NOT_FOUND' });
      this.translate(error);
    }
  }

  /** Trả một trang dữ liệu trong phạm vi truy cập của tác nhân. */
  listPage(actor: AuthPrincipal, pagination: Pagination) {
    if (!['CUSTOMER', 'SUPPORT_STAFF', 'SYSTEM_ADMIN'].includes(actor.role)) throw new ForbiddenException();
    return this.repository.listForActorPage(actor, pagination);
  }

  /** Phân trang các hội thoại đang chờ nhân viên hỗ trợ. */
  queuePage(actor: AuthPrincipal, pagination: Pagination) {
    if (actor.role !== 'SUPPORT_STAFF' && actor.role !== 'SYSTEM_ADMIN') throw new ForbiddenException();
    return this.repository.listSupportQueuePage(actor, pagination);
  }

  /** Tìm hội thoại và báo lỗi khi tác nhân không có bản ghi khả dụng. */
  async find(actor: AuthPrincipal, conversationId: string) {
    const conversation = await this.repository.findConversationForActor(actor, conversationId);
    if (!conversation) throw new NotFoundException({ code: 'CONVERSATION_NOT_FOUND' });
    return conversation;
  }

  /** Chuyển hội thoại của khách sang hàng đợi hỗ trợ. */
  async requestSupport(actor: AuthPrincipal, conversationId: string, reason: string) {
    this.requireCustomer(actor);
    if (!reason.trim()) throw new BadRequestException({ code: 'SUPPORT_REASON_REQUIRED' });
    await this.limitSupport(actor, 'handoff', 15);
    try {
      return await this.repository.requestSupport(actor.sub, conversationId, reason);
    } catch (error) {
      this.translate(error);
    }
  }

  /** Giao phiên hỗ trợ cho nhân viên nhận xử lý. */
  async claim(actor: AuthPrincipal, conversationId: string) {
    if (actor.role !== 'SUPPORT_STAFF') throw new ForbiddenException();
    try {
      return await this.repository.claimConversation(actor.sub, conversationId);
    } catch (error) {
      this.translate(error);
    }
  }

  /** Gia hạn lease xử lý theo phiên bản claim của nhân viên. */
  async heartbeat(actor: AuthPrincipal, conversationId: string, claimVersion: number) {
    if (actor.role!=='SUPPORT_STAFF') throw new ForbiddenException();
    try { return await this.repository.heartbeat(actor.sub,conversationId,claimVersion); }
    catch (error) { this.translate(error); }
  }

  /** Đưa các hội thoại có lease quá hạn trở lại hàng đợi. */
  requeueExpiredClaims() { return this.repository.requeueExpiredClaims(); }

  /** Trả hội thoại về hàng đợi khi nhân viên bàn giao. */
  async release(actor: AuthPrincipal, conversationId: string, claimVersion?: number) {
    if (actor.role !== 'SUPPORT_STAFF') throw new ForbiddenException();
    try {
      return await this.repository.releaseConversation(actor.sub, conversationId, claimVersion);
    } catch (error) {
      this.translate(error);
    }
  }

  /** Ghi tin nhắn trong phạm vi hội thoại mà người gửi được phép truy cập. */
  async appendMessage(actor: AuthPrincipal, conversationId: string, dto: AppendMessageDto) {
    const senderType = actor.role === 'CUSTOMER' ? 'CUSTOMER' : actor.role === 'SUPPORT_STAFF' ? 'SUPPORT' : null;
    if (!senderType) throw new ForbiddenException();
    if (!dto.content.trim()) throw new BadRequestException({ code: 'MESSAGE_CONTENT_REQUIRED' });
    const conversation = await this.repository.findConversationForActor(actor, conversationId);
    if (!conversation) throw new NotFoundException({ code: 'CONVERSATION_NOT_FOUND' });
    if (senderType === 'SUPPORT' && conversation.assignedSupportUserId !== actor.sub) throw new ForbiddenException();
    await this.limitSupport(actor, 'message', 60);
    try {
      return await this.repository.appendMessage({ ...dto, actorUserId: actor.sub, conversationId, senderType });
    } catch (error) {
      this.translate(error);
    }
  }

  /** Đọc lịch sử hội thoại theo quyền của tác nhân. */
  async listMessages(actor: AuthPrincipal, conversationId: string) {
    const messages = await this.repository.listMessages(actor, conversationId);
    if (!messages) throw new NotFoundException({ code: 'CONVERSATION_NOT_FOUND' });
    return messages;
  }

  /** Đọc một trang lịch sử hội thoại theo quyền của tác nhân. */
  async listMessagesPage(actor: AuthPrincipal, conversationId: string, pagination: Pagination) {
    const page = await this.repository.listMessagesPage(actor, conversationId, pagination);
    if (!page) throw new NotFoundException({ code: 'CONVERSATION_NOT_FOUND' });
    return page;
  }

  /** Đọc tin nhắn xem trước của hội thoại trong hàng đợi hỗ trợ. */
  async listQueuePreviewMessages(actor: AuthPrincipal, conversationId: string) {
    if (actor.role !== 'SUPPORT_STAFF' && actor.role !== 'SYSTEM_ADMIN') throw new ForbiddenException();
    const messages = await this.repository.listQueuePreviewMessages(actor, conversationId);
    if (!messages) throw new NotFoundException({ code: 'CONVERSATION_NOT_FOUND' });
    return messages;
  }

  /** Đóng hội thoại theo quyền của tác nhân và thông tin claim nếu có. */
  async close(actor: AuthPrincipal, conversationId: string, claimVersion?: number) {
    try {
      return await this.repository.closeConversation(actor, conversationId, claimVersion);
    } catch (error) {
      this.translate(error);
    }
  }

  /** Yêu cầu AI trả lời trong hội thoại của khách hàng. */
  async askAi(actor: AuthPrincipal, conversationId: string, question: string, clientMessageId: string) {
    this.requireCustomer(actor);
    const conversation = await this.repository.findConversationForActor(actor, conversationId);
    if (!conversation) throw new NotFoundException({ code: 'CONVERSATION_NOT_FOUND' });
    if (!this.ai) throw new ConflictException({ code: 'AI_ADAPTER_UNAVAILABLE' });
    if (conversation.status !== 'AI_ACTIVE') throw new ConflictException({ code: 'CONVERSATION_STATE_INVALID' });
    try {
      const answer = () => this.ai!.answer({ conversationId, customerUserId: actor.sub, question, clientMessageId });
      if (!this.aiRequests) return await answer();
      await this.aiRequests.limit(`user:${actor.sub}`);
      return await this.aiRequests.exclusive(`conversation:${conversationId}`, answer);
    } catch (error) {
      this.translate(error);
    }
  }

  private requireCustomer(actor: AuthPrincipal) {
    if (actor.role !== 'CUSTOMER') throw new ForbiddenException();
  }

  private async limitSupport(actor: AuthPrincipal, action: string, maximum: number) {
    if (!this.aiRequests) return;
    try { await this.aiRequests.limit(`support:${action}:${actor.sub}`, maximum, 'SUPPORT_RATE_LIMITED'); }
    catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException({ code: 'SUPPORT_TEMPORARILY_UNAVAILABLE', message: 'Chưa thể gửi yêu cầu. Vui lòng thử lại; nội dung nháp được giữ nguyên.' });
    }
  }

  private translate(error: unknown): never {
    const code = error instanceof Error ? error.message : 'CONVERSATION_OPERATION_FAILED';
    if (code === 'CONVERSATION_NOT_FOUND') throw new NotFoundException({ code });
    if (['CONVERSATION_CREATE_CONFLICT', 'CONVERSATION_CLAIM_EXPIRED','CONVERSATION_MESSAGE_CONFLICT', 'CONVERSATION_ALREADY_CLAIMED', 'CONVERSATION_STATE_INVALID', 'CONVERSATION_CLOSED', 'CONVERSATION_CLOSE_NOT_ALLOWED'].includes(code)) {
      throw new ConflictException({ code, message: 'The conversation state does not allow this operation.' });
    }
    if (code === 'CONVERSATION_ACCESS_DENIED') throw new ForbiddenException();
    throw error;
  }
}
