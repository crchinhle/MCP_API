import { describe, expect, it, vi } from 'vitest';
import { AssistanceSupportRepository } from '../../../../EmuKey/backend/src/modules/assistance-support/infrastructure/assistance-support.repository.js';
import { KnowledgeRepository } from '../../../../EmuKey/backend/src/modules/assistance-support/infrastructure/knowledge.repository.js';
import { NotificationRepository } from '../../../../EmuKey/backend/src/modules/operations/infrastructure/notification.repository.js';
import { PublicAssistantService } from '../../../../EmuKey/backend/src/modules/assistance-support/application/public-assistant.service.js';
import { readManagedIndexes } from '../../../../EmuKey/backend/src/platform/database/database-cli.js';
import { AssistanceSupportController } from '../../../../EmuKey/backend/src/modules/assistance-support/assistance-support.controller.js';
import { AssistanceSupportService } from '../../../../EmuKey/backend/src/modules/assistance-support/assistance-support.service.js';
import { LicenseController } from '../../../../EmuKey/backend/src/modules/blockchain/presentation/license.controller.js';
import { CommerceController } from '../../../../EmuKey/backend/src/modules/commerce-payment/presentation/commerce.controller.js';
import { IdentityController } from '../../../../EmuKey/backend/src/modules/identity-access/identity.controller.js';
import { LicensingController } from '../../../../EmuKey/backend/src/modules/licensing/licensing.controller.js';
import { NotificationService } from '../../../../EmuKey/backend/src/modules/operations/application/notification.service.js';
import { NotificationController } from '../../../../EmuKey/backend/src/modules/operations/presentation/notification.controller.js';
import { decodeCursor, encodeCursor, parsePagination, setNextCursorHeader } from '../../../../EmuKey/backend/src/platform/http/cursor-pagination.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const stamp = '2026-12-08T00:00:00.123456Z';
const actor = { sub: id(1), role: 'SUPPORT_STAFF' } as const;
const row = (n: number) => ({ id: id(n), cursor_at: stamp, server_sequence: String(n) });

describe('B3 query optimizations', () => {

  it('sets the continuation header only when a cursor is present', () => {
    const reply = { setHeader: vi.fn() };
    setNextCursorHeader(reply, undefined);
    setNextCursorHeader(reply, null);
    expect(reply.setHeader).not.toHaveBeenCalled();
    setNextCursorHeader(reply, 'cursor');
    expect(reply.setHeader).toHaveBeenCalledExactlyOnceWith('X-Next-Cursor', 'cursor');
  });

  it.each(['commerce-payment', 'identity-access', 'licensing', 'blockchain'] as const)(
    '%s rejects a malformed timestamp cursor at the endpoint',
    async (module) => {
      const cursor = encodeCursor({ k: '2026-02-30T00:00:00.123456Z', id: id(2) });
      const principal = { ...actor, sessionVersion: 1 };
      const reply = { setHeader: vi.fn() } as never;
      const service = {};
      const requests = {
        'commerce-payment': () => new CommerceController(service as never).list(
          { ...principal, role: 'CUSTOMER' }, { cursor }, reply),
        'identity-access': () => new IdentityController(service as never).listUsers({ cursor }, reply),
        licensing: () => new LicensingController(service as never).lifecycleHistory(
          { ...principal, role: 'CUSTOMER' }, id(9), cursor, undefined, reply),
        blockchain: () => new LicenseController(service as never).list(
          { ...principal, role: 'CUSTOMER' }, cursor, undefined, reply),
      };
      await expect(requests[module]()).rejects.toMatchObject({
        status: 400, response: { code: 'INVALID_PAGINATION' },
      });
    },
  );

  it.each([-1, '2', Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid server sequence %j at the messages endpoint before querying',
    async (k) => {
      const query = vi.fn();
      const repository = new AssistanceSupportRepository({ query } as never, {} as never);
      const controller = new AssistanceSupportController(new AssistanceSupportService(repository));
      const cursor = encodeCursor({ k, id: id(2) });
      await expect(controller.messages({ ...actor, sessionVersion: 1 }, id(9), { cursor }, {} as never))
        .rejects.toMatchObject({ status: 400, response: { code: 'INVALID_PAGINATION' } });
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('rejects a malformed timestamp at the notifications endpoint before querying', async () => {
    const query = vi.fn();
    const repository = new NotificationRepository({ query } as never);
    const controller = new NotificationController(new NotificationService(repository));
    const cursor = Buffer.from(JSON.stringify({ createdAt: '0000-01-01T00:00:00.000Z', id: id(2) })).toString('base64url');
    await expect(controller.list({ ...actor, sessionVersion: 1 }, { cursor }))
      .rejects.toMatchObject({ status: 400, response: { code: 'INVALID_PAGINATION' } });
    expect(query).not.toHaveBeenCalled();
  });

  it('returns the newest messages in ascending order and seeks before the oldest row', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [row(4), row(3), row(2)] })
      .mockResolvedValueOnce({ rows: [row(2), row(1)] });
    const repository = new AssistanceSupportRepository({ query } as never, {} as never);
    const first = (await repository.listMessagesPage(actor, id(9), parsePagination({ limit: '2' })))!;
    expect(first.items.map((message) => message.id)).toEqual([id(3), id(4)]);
    expect(decodeCursor(first.nextCursor)).toEqual({ k: 3, id: id(3) });
    expect(query.mock.calls[0][0]).toContain('ORDER BY server_sequence DESC');
    expect(query.mock.calls[0][0]).not.toMatch(/FOR SHARE|FOR UPDATE/);
    expect(query.mock.calls[0][0]).toContain('c.assigned_support_user_id = $3');
    const second = (await repository.listMessagesPage(actor, id(9), parsePagination({ limit: '2', cursor: first.nextCursor })))!;
    expect(second.items.map((message) => message.id)).toEqual([id(1), id(2)]);
    expect(second.nextCursor).toBeNull();
    expect(query.mock.calls[1][0]).toContain('server_sequence < $4::bigint');
    expect(query.mock.calls[1][1]).toEqual([id(9), actor.role, actor.sub, 3, 3]);
  });

  it('caps legacy message reads at the newest 500 by sequence', async () => {
    const rows = Array.from({ length: 501 }, (_, index) => row(501 - index));
    const query = vi.fn().mockResolvedValue({ rows });
    const repository = new AssistanceSupportRepository({ query } as never, {} as never);
    const page = (await repository.listMessagesPage(actor, id(9), parsePagination({})))!;
    expect(page.items.map((item) => item.id)).toEqual(rows.slice(0, 500).reverse().map((item) => item.id));
    expect(decodeCursor(page.nextCursor)).toEqual({ k: 2, id: id(2) });
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0][1]).toEqual([id(9), actor.role, actor.sub, 501]);
  });

  it('uses opposite seek directions for assigned conversations and the ascending queue', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [row(3), row(2)] })
      .mockResolvedValueOnce({ rows: [row(2)] })
      .mockResolvedValueOnce({ rows: [row(1), row(2)] })
      .mockResolvedValueOnce({ rows: [row(2)] });
    const repository = new AssistanceSupportRepository({ query } as never, {} as never);
    const pagination = parsePagination({ limit: '1' });
    const list = await repository.listForActorPage(actor, pagination);
    const next = await repository.listForActorPage(actor, parsePagination({ limit: '1', cursor: list.nextCursor }));
    const queue = await repository.listSupportQueuePage(actor, pagination);
    const later = await repository.listSupportQueuePage(actor, parsePagination({ limit: '1', cursor: queue.nextCursor }));
    expect([list, next, queue, later].map((page) => page.items[0]?.id)).toEqual([id(3), id(2), id(1), id(2)]);
    expect(query.mock.calls[1][0]).toContain('assigned_support_user_id = $1 AND (updated_at, id) <');
    expect(query.mock.calls[3][0]).toContain("status = 'WAITING_SUPPORT' OR assigned_support_user_id = $1");
    expect(query.mock.calls[3][0]).toContain('(created_at, id) >');
    expect(query.mock.calls[3][1]).toEqual([actor.sub, stamp, id(1), 2]);
  });

  it('reuses public totals and facets across page numbers while preserving the response', async () => {
    const query = vi.fn(async (statement: string) => {
      if (statement.includes('count(*)')) return { rows: [{ count: '28' }] };
      if (statement.includes('WITH visible')) return { rows: [{ tags: ['Cài đặt'], products: [{ id: id(1), name: 'Example' }] }] };
      return { rows: [] };
    });
    const repository = new KnowledgeRepository({ query } as never);
    const options = { tag: 'cài đặt', search: 'Guide', limit: 5 };
    await repository.listPublic({ ...options, page: 1 });
    expect(await repository.listPublic({ ...options, page: 2 })).toEqual({
      items: [], total: 28, page: 2, limit: 5, availableTags: ['Cài đặt'], products: [{ id: id(1), name: 'Example' }],
    });
    expect(query.mock.calls.filter(([statement]) => statement.includes('count(*)'))).toHaveLength(1);
    expect(query.mock.calls.filter(([statement]) => statement.includes('WITH visible'))).toHaveLength(1);
  });

  it('batches new notifications and restores replayed reminders without new deliveries', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: id(10), user_id: id(1), event_key: 'old', inbox_visible: false }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: id(11), userId: id(2) }, { id: id(12), userId: id(3) }] })
      .mockResolvedValueOnce({ rows: [] });
    const base = { content: 'Body', data: {}, title: 'Title', type: 'LICENSE_EXPIRING' };
    const first = { ...base, userId: id(2), eventKey: 'new' };
    await new NotificationRepository({} as never).enqueueInboxBatchInTransaction({ query } as never, [
      { ...base, userId: id(1), eventKey: 'old' }, first, first,
      { ...base, userId: id(3), eventKey: 'new' },
    ]);
    expect(query).toHaveBeenCalledTimes(5);
    expect(query.mock.calls[2][1]).toEqual([[id(10)]]);
    expect(query.mock.calls[3][0]).toContain('INSERT INTO notifications');
    expect(query.mock.calls[3][1][0]).toEqual([id(2), id(3)]);
    expect(query.mock.calls[4][0]).toContain('JOIN mobile_push_tokens');
    expect(query.mock.calls[4][1]).toEqual([[id(11), id(12)], [id(2), id(3)]]);
  });

  it('bounds unread-count work on continuation pages', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ unread_count: '1000' }] });
    const cursor = Buffer.from(JSON.stringify({ createdAt: stamp, id: id(1) })).toString('base64url');
    expect(await new NotificationRepository({ query } as never).list(actor.sub, { cursor, limit: 10 }))
      .toEqual({ items: [], nextCursor: null, unreadCount: 1000 });
    expect(query.mock.calls[1][0]).toContain('LIMIT 1000');
  });

  it('uses the Lua helper without changing the support rate limit payload', async () => {
    const evalScript = vi.fn().mockResolvedValue(11);
    const service = new PublicAssistantService({ eval: evalScript } as never, {} as never);
    await expect(service.limit('support:create:user', 10, 'SUPPORT_RATE_LIMITED')).rejects.toMatchObject({
      status: 429, response: {
        code: 'SUPPORT_RATE_LIMITED', message: 'Bạn gửi yêu cầu quá nhanh. Vui lòng thử lại sau ít phút.',
      },
    });
    expect(evalScript).toHaveBeenCalledWith(expect.stringContaining("redis.call('INCR'"), 1,
      expect.stringMatching(/^ai:rate:support:create:user:\d+$/), 120);
  });

  it('loads cursor indexes for online creation and baseline verification', async () => {
    const indexes = await readManagedIndexes();
    expect(indexes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: 'ix_users_created_cursor',
        definition: 'CREATE INDEX ix_users_created_cursor ON public.users USING btree (created_at DESC, id DESC)',
        createConcurrently: expect.stringContaining('CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_users_created_cursor'),
      }),
      expect.objectContaining({
        name: 'ix_chain_commands_lifecycle_cursor',
        definition: 'CREATE INDEX ix_chain_commands_lifecycle_cursor ON public.chain_commands USING btree (license_id, created_at DESC, license_command_sequence DESC, id DESC)',
        createConcurrently: expect.stringContaining('CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_chain_commands_lifecycle_cursor'),
      }),
    ]));
  });

  it('loads the expression GIN index for online creation and baseline definition comparison', async () => {
    const indexes = await readManagedIndexes();
    expect(indexes.find(({ name }) => name === 'ix_knowledge_chunks_content_fts')).toMatchObject({
      definition: "CREATE INDEX ix_knowledge_chunks_content_fts ON public.knowledge_chunks USING gin (to_tsvector('simple'::regconfig, content))",
      createConcurrently: expect.stringMatching(/CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_knowledge_chunks_content_fts[\s\S]*USING gin/),
    });
  });
});
