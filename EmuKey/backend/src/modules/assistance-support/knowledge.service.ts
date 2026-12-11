// Điều phối quản lý và tra cứu kho tri thức hỗ trợ.
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Pagination } from '../../platform/http/cursor-pagination.js';
import type { AuthPrincipal } from '../identity-access/identity.types.js';
import type { PublicKnowledgeQueryDto } from './knowledge.dto.js';

/** Điều phối quản lý và tra cứu kho tri thức hỗ trợ. */
export class KnowledgeService {
  constructor(
    private readonly repository: {
      capabilities(): { maxFileBytes: number; allowedMimeTypes: string[] };
      chunk(actor: AuthPrincipal, documentId: string, chunkId: string): Promise<unknown>;
      create(
        actor: AuthPrincipal,
        input: {
          chunks?: string[];
          file?: { originalname: string; mimetype: string; size: number; buffer: Buffer };
          logicalDocumentKey: string;
          productId: string;
          planId?: string;
          sourceType: string;
          title: string;
          summary?: string;
          tags?: string[];
          version?: number;
        },
      ): Promise<unknown>;
      list(actor: AuthPrincipal): Promise<unknown[]>;
      listPage(actor: AuthPrincipal, pagination: Pagination): Promise<{ items: unknown[]; nextCursor: string | null }>;
      publish(actor: AuthPrincipal, id: string, expectedCurrentVersion?: number): Promise<unknown>;
      detail(actor: AuthPrincipal, id: string): Promise<unknown>;
      search(actor: AuthPrincipal, question: string): Promise<Array<{ content: string; id: string }>>;
      listPublic(query: PublicKnowledgeQueryDto): Promise<unknown>;
      detailPublic(id: string): Promise<unknown>;
    },
  ) {}

  /** Trả khả năng và giới hạn xử lý tài liệu của kho tri thức. */
  capabilities(actor: AuthPrincipal) {
    this.requireProvider(actor);
    return this.repository.capabilities();
  }

  /** Đọc nội dung đoạn trích trong phạm vi tài liệu được phép truy cập. */
  async chunk(actor: AuthPrincipal, documentId: string, chunkId: string) {
    this.requireReader(actor);
    try {
      return await this.repository.chunk(actor, documentId, chunkId);
    } catch (error) {
      if (error instanceof Error && error.message === 'KNOWLEDGE_DOCUMENT_NOT_FOUND')
        throw new NotFoundException({ code: error.message });
      throw error;
    }
  }

  /** Chuyển tệp và thông tin tài liệu vào luồng nhập kho tri thức. */
  async create(actor: AuthPrincipal, input: Parameters<KnowledgeService['repository']['create']>[1]) {
    this.requireProvider(actor);
    try {
      return await this.repository.create(actor, input);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (error.message === 'KNOWLEDGE_FILE_TOO_LARGE')
        throw new PayloadTooLargeException({
          code: error.message,
          message: 'Tệp vượt quá giới hạn dung lượng của máy chủ.',
        });
      if (error.message === 'KNOWLEDGE_FILE_NOT_ALLOWED')
        throw new BadRequestException({
          code: error.message,
          message: 'Định dạng hoặc nội dung tệp không hợp lệ. Chọn PDF hoặc TXT được hỗ trợ.',
        });
      if (error.message === 'KNOWLEDGE_CHUNK_LIMIT')
        throw new BadRequestException({
          code: error.message,
          message: 'Nội dung vượt giới hạn xử lý. Chia tài liệu thành các phần nhỏ hơn.',
        });
      if (error.message === 'KNOWLEDGE_PRODUCT_NOT_FOUND') throw new NotFoundException({ code: error.message });
      if (error.message === 'KNOWLEDGE_PLAN_NOT_FOUND')
        throw new BadRequestException({
          code: error.message,
          message: 'Gói bản quyền được chọn không hợp lệ hoặc không thuộc sản phẩm này.',
        });
      if (error.message === 'KNOWLEDGE_VERSION_EXISTS') throw new ConflictException({ code: error.message });
      if (error.message === 'KNOWLEDGE_STORAGE_UNAVAILABLE')
        throw new ServiceUnavailableException({ code: error.message });
      throw error;
    }
  }

  /** Liệt kê tài liệu theo phạm vi quản lý của người gọi. */
  list(actor: AuthPrincipal) {
    this.requireReader(actor);
    return this.repository.list(actor);
  }

  /** Trả một trang dữ liệu trong phạm vi truy cập của tác nhân. */
  listPage(actor: AuthPrincipal, pagination: Pagination) {
    this.requireReader(actor);
    return this.repository.listPage(actor, pagination);
  }

  /** Công bố phiên bản tài liệu để đưa vào luồng tra cứu. */
  async publish(actor: AuthPrincipal, id: string, expectedCurrentVersion?: number) {
    if (actor.role !== 'SYSTEM_ADMIN') throw new ForbiddenException();
    try {
      return await this.repository.publish(actor, id, expectedCurrentVersion);
    } catch (error) {
      if (error instanceof Error && error.message === 'KNOWLEDGE_VERSION_CONFLICT') {
        throw new ConflictException({
          code: error.message,
          message: 'Phiên bản đã thay đổi. Vui lòng tải lại danh sách trước khi công bố.',
        });
      }
      if (error instanceof Error && error.message === 'KNOWLEDGE_DOCUMENT_NOT_FOUND') {
        throw new NotFoundException({ code: error.message, message: 'Không tìm thấy tài liệu sẵn sàng công bố.' });
      }
      throw error;
    }
  }

  /** Đọc thông tin tài liệu trong phạm vi người gọi được phép xem. */
  async detail(actor: AuthPrincipal, id: string) {
    this.requireReader(actor);
    try {
      return await this.repository.detail(actor, id);
    } catch (error) {
      if (error instanceof Error && error.message === 'KNOWLEDGE_DOCUMENT_NOT_FOUND') {
        throw new NotFoundException({ code: error.message, message: 'Không tìm thấy tài liệu.' });
      }
      throw error;
    }
  }

  /** Tra các đoạn tri thức liên quan trong phạm vi truy cập. */
  search(actor: AuthPrincipal, question: string) {
    if (!['CUSTOMER', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN'].includes(actor.role)) throw new ForbiddenException();
    return this.repository.search(actor, question);
  }

  // PUBLIC READ METHODS
  /** Trả danh sách dữ liệu đã công bố cho người dùng công khai. */
  listPublic(query: PublicKnowledgeQueryDto) {
    return this.repository.listPublic(query);
  }

  /** Tìm chi tiết tài liệu được phép hiển thị công khai. */
  async detailPublic(id: string) {
    try {
      return await this.repository.detailPublic(id);
    } catch (error) {
      if (error instanceof Error && error.message === 'KNOWLEDGE_DOCUMENT_NOT_FOUND') {
        throw new NotFoundException({ code: error.message, message: 'Không tìm thấy tài liệu hoặc chưa được công bố.' });
      }
      throw error;
    }
  }

  private requireProvider(actor: AuthPrincipal) {
    if (actor.role !== 'PROVIDER_ADMIN' && actor.role !== 'SYSTEM_ADMIN') throw new ForbiddenException();
  }

  private requireReader(actor: AuthPrincipal) {
    if (!['CUSTOMER', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN'].includes(actor.role)) throw new ForbiddenException();
  }
}
