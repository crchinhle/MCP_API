import { describe, expect, it, vi } from 'vitest';
import { AiAdvisorService } from '../../../../EmuKey/backend/src/modules/assistance-support/application/ai-advisor.service.js';
import type { QuestionUnderstanding } from '../../../../EmuKey/backend/src/modules/assistance-support/application/ports/ai-gateway.port.js';
import { KnowledgeRepository } from '../../../../EmuKey/backend/src/modules/assistance-support/infrastructure/knowledge.repository.js';
import { AssistanceSupportRepository } from '../../../../EmuKey/backend/src/modules/assistance-support/infrastructure/assistance-support.repository.js';
import { CatalogAiRepository } from '../../../../EmuKey/backend/src/modules/assistance-support/infrastructure/catalog-ai.repository.js';
import { PublicAssistantService } from '../../../../EmuKey/backend/src/modules/assistance-support/application/public-assistant.service.js';

const actor = { sub: 'provider', role: 'PROVIDER_ADMIN' } as const;
const upload = { productId: 'product', logicalDocumentKey: 'manual', sourceType: 'TXT', title: 'Manual',
  file: { originalname: 'manual.txt', mimetype: 'text/plain', size: 24, buffer: Buffer.from('# Setup\nFirst\n# Use\nNext') },
};

function knowledge() {
  const preflight = vi.fn().mockResolvedValue({ rows: [{ id: 'target' }] });
  const query = vi.fn(async (sql: string, _values?: unknown[]) => ({ rows: /SELECT id FROM products|INSERT INTO knowledge_documents/.test(sql) ? [{ id: 'document' }] : [] }));
  const release = vi.fn();
  const connect = vi.fn().mockResolvedValue({ query, release });
  const storage = { put: vi.fn().mockResolvedValue(undefined), delete: vi.fn().mockResolvedValue(undefined) };
  return { preflight, query, connect, release, storage, repository: new KnowledgeRepository({ query: preflight, connect } as never, storage as never) };
}

describe('assistance optimization regressions', () => {
  it('validates before connecting and uploads before the transaction, then inserts ordered chunks together', async () => {
    const { repository, preflight, query, connect, storage } = knowledge();
    await expect(repository.create(actor as never, { ...upload, file: { ...upload.file, mimetype: 'invalid' } })).rejects.toThrow('KNOWLEDGE_FILE_NOT_ALLOWED');
    expect(connect).not.toHaveBeenCalled();
    expect(preflight).not.toHaveBeenCalled();
    await repository.create(actor as never, upload);
    expect(preflight.mock.invocationCallOrder[0]).toBeLessThan(storage.put.mock.invocationCallOrder[0]!);
    expect(storage.put.mock.invocationCallOrder[0]).toBeLessThan(connect.mock.invocationCallOrder[0]!);
    const chunks = query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO knowledge_chunks'));
    expect(chunks).toHaveLength(1);
    expect(chunks[0][0]).toContain('WITH ORDINALITY');
    expect(chunks[0][1]).toEqual(['document', ['Setup', 'Use'], ['First', 'Next']]);
  });

  it('rejects an unauthorized product or mismatched plan before any storage write', async () => {
    const { repository, preflight, connect, storage } = knowledge();
    preflight.mockResolvedValueOnce({ rows: [] });
    await expect(repository.create(actor as never, upload)).rejects.toThrow('KNOWLEDGE_PRODUCT_NOT_FOUND');
    preflight.mockResolvedValueOnce({ rows: [{ id: 'product' }] }).mockResolvedValueOnce({ rows: [] });
    await expect(repository.create(actor as never, { ...upload, planId: 'other-plan' })).rejects.toThrow('KNOWLEDGE_PLAN_NOT_FOUND');
    expect(preflight).toHaveBeenLastCalledWith(expect.stringContaining('FROM plans'), ['other-plan', 'product']);
    expect(connect).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('rechecks ownership under a lock and removes the uploaded object if ownership changed', async () => {
    const { repository, query, storage } = knowledge();
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
    await expect(repository.create(actor as never, upload)).rejects.toThrow('KNOWLEDGE_PRODUCT_NOT_FOUND');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('FOR SHARE'), ['product', 'provider']);
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
    expect(storage.delete).toHaveBeenCalledExactlyOnceWith(storage.put.mock.calls[0][0]);
  });

  it('cleans up only the failed attempt after release and retains an object after ambiguous commit', async () => {
    const { repository, query, release, storage } = knowledge();
    await repository.create(actor as never, upload);
    const normal = query.getMockImplementation()!;
    query.mockImplementation((sql) => sql.includes('INSERT INTO knowledge_chunks') ? Promise.reject(new Error('insert failed')) : normal(sql));
    await expect(repository.create(actor as never, upload)).rejects.toThrow('insert failed');
    expect(storage.put.mock.calls[0][0]).not.toBe(storage.put.mock.calls[1][0]);
    expect(storage.delete).toHaveBeenCalledExactlyOnceWith(storage.put.mock.calls[1][0]);
    expect(release.mock.invocationCallOrder[1]).toBeLessThan(storage.delete.mock.invocationCallOrder[0]!);
    query.mockImplementation((sql) => sql === 'COMMIT' ? Promise.reject(new Error('connection lost')) : normal(sql));
    await expect(repository.create(actor as never, upload)).rejects.toThrow('connection lost');
    expect(storage.delete).toHaveBeenCalledTimes(1);
  });

  it('recovers a bounded lease batch and loads staff once for the batch', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [
      { id: 'one', claim_version: '2', version: 3 }, { id: 'two', claim_version: '4', version: 9 },
    ] }).mockResolvedValueOnce({ rows: [{ id: 'staff' }] });
    const enqueueInboxBatchInTransaction = vi.fn();
    const repository = new AssistanceSupportRepository({ connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }) } as never, { enqueueInboxBatchInTransaction } as never);
    expect(await repository.requeueExpiredClaims()).toBe(2);
    expect(query.mock.calls[1][0]).toMatch(/ORDER BY claim_expires_at NULLS FIRST, id[\s\S]*LIMIT \d+[\s\S]*FOR UPDATE SKIP LOCKED/);
    expect(query.mock.calls.filter(([sql]) => sql.includes("role='SUPPORT_STAFF'"))).toHaveLength(1);
    const messages = query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO messages'));
    expect(messages.map(([, values]) => [values[0], values[2]])).toEqual([
      ['one', 'Phiên hỗ trợ đã hết hạn. Hội thoại được trả về hàng đợi.'],
      ['two', 'Phiên hỗ trợ đã hết hạn. Hội thoại được trả về hàng đợi.'],
    ]);
    expect(enqueueInboxBatchInTransaction.mock.calls[0][1].map((input: { eventKey: string }) => input.eventKey)).toEqual([
      'conversation:one:waiting-support:3', 'conversation:two:waiting-support:9',
    ]);
  });

  it('drains consecutive full lease batches per tick and stops at the first partial batch or the batch cap', async () => {
    const repository = new AssistanceSupportRepository({} as never, {} as never);
    const batch = vi.spyOn(repository as never as { requeueExpiredClaimBatch: () => Promise<number> }, 'requeueExpiredClaimBatch');
    batch.mockResolvedValueOnce(50).mockResolvedValueOnce(50).mockResolvedValueOnce(7);
    expect(await repository.requeueExpiredClaims()).toBe(107);
    expect(batch).toHaveBeenCalledTimes(3);
    batch.mockReset();
    batch.mockResolvedValue(50);
    expect(await repository.requeueExpiredClaims()).toBe(500);
    expect(batch).toHaveBeenCalledTimes(10);
  });

  it('allocates the next sequence inside the insert while holding the conversation lock', async () => {
    const input = { conversationId: 'conversation', clientMessageId: 'intent', customerUserId: 'customer', content: 'Hello' };
    const query = vi.fn().mockResolvedValue({ rows: [] });
    query.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: input.conversationId, status: 'AI_ACTIVE', customer_user_id: input.customerUserId }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'message', server_sequence: '4' }] });
    const repository = new AssistanceSupportRepository({ connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }) } as never, {} as never);
    expect(await repository.appendCustomerMessage(input)).toMatchObject({ serverSequence: 4 });
    expect(query.mock.calls[1][0]).toContain('FOR UPDATE');
    expect(query.mock.calls[2][0]).toContain('client_message_id = $2');
    expect(query.mock.calls[3][0]).toMatch(/INSERT INTO messages[\s\S]*SELECT[\s\S]*ORDER BY server_sequence DESC LIMIT 1/);
    expect(query.mock.calls[3][1]).toEqual(['conversation', 'customer', 'intent', 'Hello']);
  });

  it('uses a keyset page with projected fields and preserves the live hash guard', async () => {
    const rows = Array.from({ length: 32 }, (_, i) => ({ plan_id: String(i), content: String(i), content_hash: 'hash' }));
    const query = vi.fn(async (sql: string, params: unknown[]) => {
      if (sql.includes('INSERT INTO')) return { rows: [], rowCount: params[0] === '31' ? 0 : 1 };
      return { rows: params.length === 2 ? rows : [], rowCount: 0 };
    });
    let active = 0;
    let peak = 0;
    const embed = vi.fn(async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return [1, 0, 0];
    });
    const repository = new CatalogAiRepository({ query } as never, { embed, model: 'test', dimensions: 3 });
    expect(await repository.reindex()).toMatchObject({ indexed: 31, superseded: 1 });
    expect(query.mock.calls[0][0]).toMatch(/SELECT d.plan_id, d.content, d.content_hash[\s\S]*ORDER BY d.plan_id[\s\S]*LIMIT/);
    expect(query.mock.calls[1][0]).toMatch(/d.content_hash =/);
    expect(query.mock.calls[33][0]).toMatch(/d.plan_id > /);
    expect(query.mock.calls[33][1]).toContain('31');
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
  });

  it('shares one request signal across understanding, semantic retrieval and catalog selection', async () => {
    const understanding: QuestionUnderstanding = {
      intent: 'PRODUCT_QA', searchQuery: 'ClinicDesk', productReference: 'ClinicDesk',
      reference: { mode: 'NONE', index: null },
      requirements: { maxPriceVnd: null, minDevices: null, durationMonths: null },
      requestedFields: ['OVERVIEW'], clarification: null,
    };
    const source = {
      id: 'catalog:plan', kind: 'CATALOG' as const, productId: 'product', planId: 'plan',
      productName: 'ClinicDesk', planName: 'Basic', priceVnd: 300000, maxActiveDevices: 10,
      durationMonths: 12, content: '{"description":"Clinic management"}',
    };
    const gateway = {
      understandQuestion: vi.fn().mockResolvedValue(understanding),
      selectCatalog: vi.fn().mockResolvedValue({ sourceIds: [source.id], ambiguous: false, clarification: null }),
      answerGrounded: vi.fn(),
    };
    const catalog = { search: vi.fn().mockResolvedValue([source]) };
    const advisor = new AiAdvisorService(gateway, catalog, { search: vi.fn().mockResolvedValue([]) });
    await advisor.answer({ question: 'Tell me about ClinicDesk' });
    const signal = gateway.understandQuestion.mock.calls[0][0].signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(catalog.search.mock.calls[0][0].signal).toBe(signal);
    expect(gateway.selectCatalog.mock.calls[0][0].signal).toBe(signal);
  });

  it('publishes a matching lock and replays the committed response for the same intent', async () => {
    const records = new Map<string, string>();
    const get = vi.fn(async (key: string) => records.get(key) ?? null);
    const set = vi.fn(async (key: string, value: string) => {
      if (records.has(key)) return null;
      records.set(key, value);
      return 'OK';
    });
    const evalScript = vi.fn(async (_script: string, count: number, lock: string, ...args: string[]) => {
      if (lock.startsWith('ai:rate:')) return 1;
      if (count === 2) {
        const [session, token, state] = args;
        if (records.get(lock) !== token) return 0;
        records.set(session!, state!);
        return 1;
      }
      return records.get(lock) === args[0] && records.delete(lock) ? 1 : 0;
    });
    const answer = vi.fn().mockResolvedValue({ outcome: 'ANSWERED', answer: 'answer', catalogSources: [] });
    const service = new PublicAssistantService({
      set, get, eval: evalScript,
    } as never, { answer, isCurrent: vi.fn().mockResolvedValue(true) } as never);
    const input = { question: 'Question', clientMessageId: 'request' };
    const first = await service.ask(input, 'ip');
    expect(await service.ask({ ...input, sessionId: first.sessionId }, 'ip')).toEqual(first);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(evalScript.mock.calls.find((call) => call[1] === 2)?.slice(1, 3)).toEqual([2, expect.stringContaining(':lock')]);
  });

  it('rejects a stale session writer when Redis no longer recognizes its lock token', async () => {
    const set = vi.fn().mockResolvedValue('OK');
    const evalScript = vi.fn(async (_script: string, count: number, key: string) => count === 1 && key.startsWith('ai:rate:') ? 1 : 0);
    const service = new PublicAssistantService({
      set, get: vi.fn().mockResolvedValue('{}').mockResolvedValueOnce('session').mockResolvedValueOnce(null),
      eval: evalScript,
    } as never, { answer: vi.fn().mockResolvedValue({ outcome: 'ANSWERED', answer: 'answer', catalogSources: [] }) } as never);
    await expect(service.ask({ question: 'Question', clientMessageId: 'request' }, 'ip')).rejects.toThrow();
    expect(evalScript.mock.calls.find((call) => call[1] === 2)?.[0]).toMatch(/redis.call\('get',\s*KEYS\[1\]\)[\s\S]*redis.call\('set',\s*KEYS\[2\]/);
    expect(set).toHaveBeenCalledTimes(2);
  });
});
