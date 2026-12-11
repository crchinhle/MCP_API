// Điều phối hộp thư và quản lý token push theo tài khoản.
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';

import type { PoolClient } from 'pg';
import type { NotificationWriter } from './notification-writer.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import type { NotificationDto } from '../presentation/notification.dto.js';

export interface NotificationCreateInput {
  channel: 'IN_APP' | 'EMAIL' | 'PUSH';
  content: string;
  data: Record<string, unknown>;
  eventKey: string;
  title: string;
  type: string;
  userId: string;
}

/** Điều phối hộp thư và quản lý token push theo tài khoản. */
export interface InboxNotificationWriter extends NotificationWriter {
  enqueueInboxBatchInTransaction(
    client: PoolClient,
    inputs: Array<Omit<NotificationCreateInput, 'channel'>>,
  ): Promise<void>;
}

export interface NotificationRecord {
  deliveryStatus?: string;
  id: string;
  isRead: boolean;
  userId?: string;
}

/** Điều phối hộp thư và quản lý token push theo tài khoản. */
export class NotificationService {
  constructor(private readonly repository: {
    find(userId:string,id:string):Promise<NotificationDto|null>;
    create(input: NotificationCreateInput): Promise<NotificationRecord>;
    list(userId: string, options: { cursor?: string; limit: number }): Promise<{ items: NotificationDto[]; nextCursor: string | null; unreadCount: number }>;
    markRead(userId: string, notificationId: string): Promise<NotificationDto | null>;
    registerPushToken(userId: string, token: string, provider: 'FCM' | 'EXPO'): Promise<NotificationRecord>;
    unregisterPushToken(userId: string, token: string): Promise<NotificationRecord | null>;
  }) {}

  /** Tìm thông báo thuộc tài khoản và xử lý trường hợp không tìm thấy. */
  async find(actor:AuthPrincipal,id:string) {
    const item=await this.repository.find(actor.sub,id);
    if (!item) throw new NotFoundException({code:'NOTIFICATION_NOT_FOUND'});
    return item;
  }

  /** Chuyển yêu cầu tạo thông báo xuống repository. */
  create(input: NotificationCreateInput) {
    return this.repository.create(input);
  }

  /** Chuẩn hóa kích thước trang trước khi đọc hộp thư cá nhân. */
  async list(actor: AuthPrincipal, cursor?: string, requestedLimit?: number) {
    if (!['CUSTOMER', 'SUPPORT_STAFF', 'PROVIDER_ADMIN', 'SYSTEM_ADMIN'].includes(actor.role)) throw new ForbiddenException();
    const limit = requestedLimit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new BadRequestException({ code: 'INVALID_NOTIFICATION_LIMIT' });
    return this.repository.list(actor.sub, cursor ? { cursor, limit } : { limit });
  }

  /** Đánh dấu đã đọc cho thông báo thuộc người dùng hiện tại. */
  async markRead(actor: AuthPrincipal, notificationId: string) {
    const result = await this.repository.markRead(actor.sub, notificationId);
    if (!result) throw new NotFoundException({ code: 'NOTIFICATION_NOT_FOUND' });
    return result;
  }

  /** Gắn token nhận push với tài khoản hiện tại. */
  registerPushToken(actor: AuthPrincipal, token: string, provider: 'FCM' | 'EXPO') {
    if (!['CUSTOMER', 'SUPPORT_STAFF', 'PROVIDER_ADMIN'].includes(actor.role)) throw new ForbiddenException();
    if (provider !== 'FCM') throw new BadRequestException({ code: 'UNSUPPORTED_PUSH_PROVIDER' });
    return this.repository.registerPushToken(actor.sub, token, provider);
  }

  /** Hủy đăng ký token push trong phạm vi tài khoản hiện tại. */
  async unregisterPushToken(actor: AuthPrincipal, token: string) {
    if (!['CUSTOMER', 'SUPPORT_STAFF', 'PROVIDER_ADMIN'].includes(actor.role)) throw new ForbiddenException();
    const result = await this.repository.unregisterPushToken(actor.sub, token);
    if (!result) throw new NotFoundException({ code: 'PUSH_TOKEN_NOT_FOUND' });
    return result;
  }
}
