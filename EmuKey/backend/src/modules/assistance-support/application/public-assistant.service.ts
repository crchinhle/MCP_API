// Điều phối trợ lý khách với giới hạn tần suất và xử lý yêu cầu lặp.
import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { enforceFixedWindowRateLimit } from '../../../platform/redis/fixed-window-rate-limit.js';
import {
  AiAdvisorService,
  boundedHistory,
  redactSecrets,
  type AdvisorAnswer,
  type AiTurn,
} from './ai-advisor.service.js';

interface GuestState {
  turns: AiTurn[];
  requests: Array<{ id: string; questionHash: string; answer: AdvisorAnswer }>;
}
export interface GuestAsk {
  sessionId?: string;
  question: string;
  clientMessageId: string;
}
const ttl = 1800;
const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/** Điều phối trợ lý khách với giới hạn tần suất và xử lý yêu cầu lặp. */
export class PublicAssistantService {
  constructor(
    private readonly redis: Redis,
    private readonly advisor: AiAdvisorService,
  ) {}

  /** Tra sản phẩm danh mục phù hợp với truy vấn của người dùng. */
  async searchCatalog(query: string, ip: string): Promise<{ productIds: string[] }> {
    const trimmed = query.trim();
    if (trimmed.length < 3 || trimmed.length > 160 || !/\p{L}/u.test(trimmed) || trimmed.includes('\0')) {
      throw new BadRequestException({ code: 'CATALOG_SEARCH_INVALID' });
    }
    await this.limit(`catalog-search:ip:${digest(ip)}`, 20);
    await this.limit('catalog-search:global', 120);
    return { productIds: await this.advisor.searchCatalog(trimmed) };
  }

  /** Xử lý câu hỏi của khách chưa đăng nhập và trả lời dựa trên nguồn. */
  async ask(
    input: GuestAsk,
    ip: string,
  ): Promise<AdvisorAnswer & { sessionId: string }> {
    if (!input.question.trim() || input.question.length > 4000)
      throw new BadRequestException({ code: 'AI_QUESTION_INVALID' });
    await this.limit(`ip:${digest(ip)}`, 20);
    let sessionId = input.sessionId;
    if (!sessionId) {
      // Initial request retries also reuse the issued conversation; the client never chooses its ID.
      const requestKey = `ai:guest:initial:${digest(`${ip}:${input.clientMessageId}`)}`;
      const proposed = randomUUID();
      await this.redis.set(requestKey, proposed, 'EX', ttl, 'NX');
      sessionId = (await this.redis.get(requestKey)) ?? undefined;
      if (!sessionId)
        throw new ServiceUnavailableException({
          code: 'AI_SESSION_UNAVAILABLE',
        });
    }
    if (input.sessionId) await this.limit(`session:${digest(sessionId)}`, 15);
    const key = `ai:guest:session:${digest(sessionId)}`;
    const lockKey = `${key}:lock`;
    const lockId = randomUUID();
    if (!(await this.redis.set(lockKey, lockId, 'EX', 90, 'NX')))
      throw new ConflictException({ code: 'AI_REQUEST_IN_PROGRESS' });
    try {
      const serialized = await this.redis.get(key);
      if (!serialized && input.sessionId)
        throw new NotFoundException({ code: 'AI_SESSION_EXPIRED' });
      const state: GuestState = serialized
        ? (JSON.parse(serialized) as GuestState)
        : { turns: [], requests: [] };
      const questionHash = digest(input.question);
      const previous = state.requests.find(
        (request) => request.id === input.clientMessageId,
      );
      if (previous) {
        if (previous.questionHash !== questionHash)
          throw new ConflictException({
            code: 'CONVERSATION_MESSAGE_CONFLICT',
          });
        if (!(await this.advisor.isCurrent(previous.answer, input.question)))
          throw new ConflictException({
            code: 'AI_SOURCES_CHANGED',
            message:
              'Thông tin nguồn đã thay đổi. Vui lòng gửi câu hỏi mới để tra cứu lại.',
          });
        return { ...previous.answer, sessionId };
      }
      const answer = await this.advisor.answer({
        question: input.question,
        history: boundedHistory(state.turns),
      });
      state.turns = boundedHistory([
        ...state.turns,
        { role: 'user', content: redactSecrets(input.question) },
        {
          role: 'assistant',
          content: answer.answer,
          catalogSources: answer.catalogSources,
        },
      ]);
      // Provider outages are retryable with the same client intent; retain no completed request for them.
      if (answer.outcome !== 'PROVIDER_UNAVAILABLE')
        state.requests = [
          ...state.requests,
          { id: input.clientMessageId, questionHash, answer },
        ].slice(-16);
      const published = await this.redis.eval(
        `if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end
         redis.call('set', KEYS[2], ARGV[2], 'EX', ARGV[3])
         return 1`,
        2,
        lockKey,
        key,
        lockId,
        JSON.stringify(state),
        ttl,
      );
      if (published !== 1)
        throw new ConflictException({ code: 'AI_REQUEST_IN_PROGRESS' });
      return { ...answer, sessionId };
    } finally {
      await this.redis.eval(
        "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end",
        1,
        lockKey,
        lockId,
      );
    }
  }

  /** Giới hạn số yêu cầu trong một cửa sổ thời gian theo phạm vi. */
  async limit(scope: string, maximum = 15, code = 'AI_RATE_LIMITED') {
    // Chia theo phút và phạm vi để giới hạn yêu cầu mà không cần lưu lịch sử từng lượt.
    const key = `ai:rate:${scope}:${Math.floor(Date.now() / 60000)}`;
    try {
      await enforceFixedWindowRateLimit(this.redis, key, maximum, 120);
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() !== 429) throw error;
      throw new HttpException(
        {
          code,
          message: code === 'AI_RATE_LIMITED' ? 'Bạn gửi câu hỏi quá nhanh. Vui lòng thử lại sau ít phút.' : 'Bạn gửi yêu cầu quá nhanh. Vui lòng thử lại sau ít phút.',
        },
        429,
      );
    }
  }

  /** Dùng khóa theo phạm vi để tránh xử lý đồng thời yêu cầu trùng. */
  async exclusive<T>(scope: string, work: () => Promise<T>): Promise<T> {
    const key = `ai:inflight:${digest(scope)}`;
    const token = randomUUID();
    if (!(await this.redis.set(key, token, 'EX', 90, 'NX')))
      throw new ConflictException({ code: 'AI_REQUEST_IN_PROGRESS' });
    try {
      return await work();
    } finally {
      await this.redis.eval(
        "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end",
        1,
        key,
        token,
      );
    }
  }
}
