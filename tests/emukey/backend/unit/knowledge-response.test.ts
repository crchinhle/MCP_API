import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { KnowledgeRepository } from '../../../../EmuKey/backend/src/modules/assistance-support/infrastructure/knowledge.repository.js';
import { KnowledgeService } from '../../../../EmuKey/backend/src/modules/assistance-support/knowledge.service.js';

describe('knowledge public response', () => {
  it('keeps identical uploads for different products in separate storage objects', async () => {
    const query = vi.fn().mockImplementation((sql: string) => {
      if (sql.startsWith('SELECT id FROM products')) return Promise.resolve({ rows: [{ id: 'product' }] });
      if (sql.startsWith('INSERT INTO knowledge_documents')) return Promise.resolve({ rows: [{ id: 'document' }] });
      return Promise.resolve({ rows: [] });
    });
    const storage = { put: vi.fn().mockResolvedValue(undefined), delete: vi.fn(), get: vi.fn() };
    const repository = new KnowledgeRepository({ query, connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }) } as unknown as Pool, storage);
    for (const productId of ['product-a', 'product-b']) {
      await repository.create({ sub: 'provider', role: 'PROVIDER_ADMIN', sessionVersion: 1 }, {
        productId, logicalDocumentKey: 'guide', title: 'Guide', sourceType: 'TXT',
        file: { originalname: 'guide.txt', mimetype: 'text/plain', size: 12, buffer: Buffer.from('Instructions') },
      });
    }
    expect(storage.put).toHaveBeenCalledTimes(2);
    expect(storage.put.mock.calls[0][0]).not.toBe(storage.put.mock.calls[1][0]);
  });
  it('does not let providers approve their own guides', async () => {
    const repository = new KnowledgeRepository({} as Pool);
    const publish = vi.spyOn(repository, 'publish');
    await expect(new KnowledgeService(repository).publish({ sub: 'provider', role: 'PROVIDER_ADMIN', sessionVersion: 1 }, 'document', 0)).rejects.toMatchObject({ status: 403 });
    expect(publish).not.toHaveBeenCalled();
  });

  it('lets customers list approved guides and read their content', async () => {
    const repository = new KnowledgeRepository({} as Pool);
    vi.spyOn(repository, 'list').mockResolvedValue([]);
    vi.spyOn(repository, 'detail').mockResolvedValue({ id: 'guide', chunks: ['Instructions'] });
    const service = new KnowledgeService(repository);
    const customer = { sub: 'customer', role: 'CUSTOMER', sessionVersion: 1 } as const;
    await expect(service.list(customer)).resolves.toEqual([]);
    await expect(service.detail(customer, 'guide')).resolves.toMatchObject({ chunks: ['Instructions'] });
  });
  it('returns a public 404 for an inaccessible document without leaking ownership', async () => {
    const repository = new KnowledgeRepository({} as Pool);
    vi.spyOn(repository, 'detail').mockRejectedValue(new Error('KNOWLEDGE_DOCUMENT_NOT_FOUND'));
    await expect(new KnowledgeService(repository).detail({ sub: 'other-provider', role: 'PROVIDER_ADMIN', sessionVersion: 1 }, 'document')).rejects.toMatchObject({ status: 404, response: { code: 'KNOWLEDGE_DOCUMENT_NOT_FOUND' } });
  });
  it('maps publish conflicts to a public 409 error', async () => {
    const repository = new KnowledgeRepository({} as Pool);
    vi.spyOn(repository, 'publish').mockRejectedValue(new Error('KNOWLEDGE_VERSION_CONFLICT'));
    const service = new KnowledgeService(repository);
    await expect(service.publish({ sub: 'admin', role: 'SYSTEM_ADMIN', sessionVersion: 1 }, 'document', 1)).rejects.toMatchObject({ status: 409, response: { code: 'KNOWLEDGE_VERSION_CONFLICT' } });
  });
  it('creates a new version and returns a ready DTO', async () => {
    const query = vi.fn().mockImplementation((sql: string) => {
      if (sql.startsWith('SELECT id FROM products')) return Promise.resolve({ rows: [{ id: 'product' }] });
      if (sql.includes('MAX(version)')) return Promise.resolve({ rows: [{ next_version: 2 }] });
      if (sql.startsWith('INSERT INTO knowledge_documents')) return Promise.resolve({ rows: [{ id: 'new-doc' }] });
      return Promise.resolve({ rows: [] });
    });
    const release = vi.fn();
    const repository = new KnowledgeRepository({ connect: vi.fn().mockResolvedValue({ query, release }) } as unknown as Pool);
    expect(await repository.create({ sub: 'provider', role: 'PROVIDER_ADMIN', sessionVersion: 1 }, { productId: 'product', logicalDocumentKey: 'guide', title: 'Guide', sourceType: 'FAQ', chunks: ['Instructions'] })).toEqual({ id: 'new-doc', title: 'Guide', logicalDocumentKey: 'guide', version: 2, status: 'READY', isCurrent: false });
    expect(release).toHaveBeenCalledOnce();
  });
  it('returns document chunks scoped to the provider', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'document', title: 'Guide', logical_document_key: 'guide', version: 1, status: 'READY', is_current: true }] })
      .mockResolvedValueOnce({ rows: [{ content: 'one' }, { content: 'two' }] });
    const repository = new KnowledgeRepository({ query } as unknown as Pool);
    await expect(repository.detail({ sub: 'provider', role: 'PROVIDER_ADMIN', sessionVersion: 1 }, 'document')).resolves.toMatchObject({ chunks: ['one', 'two'], isCurrent: true });
  });

  it('rejects publishing when the current version changed', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ logical_document_key: 'guide' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ version: 3 }] });
    const client = { query, release: vi.fn() };
    const repository = new KnowledgeRepository({ connect: vi.fn().mockResolvedValue(client) } as unknown as Pool);
    await expect(repository.publish({ sub: 'provider', role: 'PROVIDER_ADMIN', sessionVersion: 1 }, 'document', 2)).rejects.toThrow('KNOWLEDGE_VERSION_CONFLICT');
    expect(query).toHaveBeenCalledWith('ROLLBACK');
  });

});
