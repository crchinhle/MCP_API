import { createHash } from 'node:crypto';
import { PublicAssistantService } from '../../../../EmuKey/backend/src/modules/assistance-support/application/public-assistant.service.js';

function setup() {
  const records = new Map<string, { value: string; expiresAt: number }>();
  const scripts = new Map<string, string>();
  const read = (key: string) => {
    const record = records.get(key);
    return record && record.expiresAt > Date.now() ? record.value : null;
  };
  const write = (key: string, value: string, seconds: number) => {
    records.set(key, { value, expiresAt: Date.now() + seconds * 1000 });
  };
  const rateCount = vi.fn((_key: string) => 1);
  const runScript = (script: string, keyCount: number, params: Array<string | number>) => {
    const [lockKey, sessionKey] = params.slice(0, keyCount).map(String);
    const [token, state, seconds] = params.slice(keyCount).map(String);
    if (keyCount === 1 && script.includes("redis.call('INCR',")) return rateCount(lockKey);
    if (keyCount === 2 && script.includes("redis.call('set',")) {
      if (read(lockKey) !== token) return 0;
      write(sessionKey, state, Number(seconds));
      return 1;
    }
    if (keyCount === 1 && script.includes("redis.call('del',")) {
      return read(lockKey) === token && records.delete(lockKey) ? 1 : 0;
    }
    throw new Error('Unsupported Redis script in public assistant test');
  };
  const redis = {
    get: vi.fn(async (key: string) => read(key)),
    set: vi.fn(async (key: string, value: string, _ex: 'EX', seconds: number, nx?: 'NX') => {
      if (nx === 'NX' && read(key) !== null) return null;
      write(key, value, seconds);
      return 'OK';
    }),
    eval: vi.fn(async (script: string, keyCount: number, ...params: Array<string | number>) => {
      scripts.set(createHash('sha1').update(script).digest('hex'), script);
      return runScript(script, keyCount, params);
    }),
    evalsha: vi.fn(async (sha: string, keyCount: number, ...params: Array<string | number>) => {
      const script = scripts.get(sha);
      if (script === undefined) throw new Error('NOSCRIPT No matching script. Please use EVAL.');
      return runScript(script, keyCount, params);
    }),
  };
  const answer = { answer: 'verified', grounded: true, citedSourceIds: [], citationDetails: [], catalogSources: [], recommendations: [], intent: 'PRODUCT_QA', outcome: 'ANSWERED' };
  const advisor = { answer: vi.fn().mockResolvedValue(answer), isCurrent: vi.fn().mockResolvedValue(true), searchCatalog: vi.fn().mockResolvedValue(['product-id']) };
  return { redis, advisor, rateCount, service: new PublicAssistantService(redis as never, advisor as never) };
}
describe('Public assistant session boundary', () => {
  it('looks up catalog IDs without starting a conversation', async () => {
    const { service, redis, advisor, rateCount } = setup();
    await expect(service.searchCatalog('  công cụ quản lý phòng khám  ', 'ip'))
      .resolves.toEqual({ productIds: ['product-id'] });
    expect(advisor.searchCatalog).toHaveBeenCalledWith('công cụ quản lý phòng khám');
    expect(rateCount).toHaveBeenCalledTimes(2);
    expect(advisor.answer).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });
  it('does not call semantic retrieval when the request is invalid or over budget', async () => {
    const { service, rateCount, advisor } = setup();
    await expect(service.searchCatalog('  ', 'ip')).rejects.toThrow();
    rateCount.mockReturnValue(21);
    await expect(service.searchCatalog('quản lý phòng khám', 'ip')).rejects.toThrow();
    expect(advisor.searchCatalog).not.toHaveBeenCalled();
  });
  it('issues a server session and reuses its bounded history', async () => {
    const { service, advisor, redis } = setup();
    const first = await service.ask({ question: 'Sản phẩm nào?', clientMessageId: 'id1' }, '127.0.0.1');
    expect(first.sessionId).toMatch(/^[a-f\d-]{36}$/);
    await service.ask({ question: 'Gói đó?', sessionId: first.sessionId, clientMessageId: 'id2' }, '127.0.0.1');
    expect(advisor.answer).toHaveBeenLastCalledWith(expect.objectContaining({ history: expect.arrayContaining([expect.objectContaining({ role: 'user', content: 'Sản phẩm nào?' })]) }));
    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String), 2, expect.stringMatching(/:lock$/), expect.stringContaining('ai:guest:session:'),
      expect.any(String), expect.any(String), 1800,
    );
  });
  it('returns the same answer on retry without calling inference twice', async () => {
    const { service, advisor } = setup();
    const first = await service.ask({ question: 'Sản phẩm nào?', clientMessageId: 'same' }, 'ip');
    const second = await service.ask({ question: 'Sản phẩm nào?', clientMessageId: 'same', sessionId: first.sessionId }, 'ip');
    expect(second).toEqual(first); expect(advisor.answer).toHaveBeenCalledTimes(1);
  });
  it('does not let clients adopt an arbitrary session identifier', async () => {
    const { service, advisor } = setup();
    await expect(service.ask({ question: 'Q', clientMessageId: 'id', sessionId: 'guessed' }, 'ip')).rejects.toThrow();
    expect(advisor.answer).not.toHaveBeenCalled();
  });
  it('rejects reused client IDs with changed content', async () => {
    const { service } = setup();
    const first = await service.ask({ question: 'Sản phẩm nào?', clientMessageId: 'same' }, 'ip');
    await expect(service.ask({ question: 'Khác', clientMessageId: 'same', sessionId: first.sessionId }, 'ip'))
      .rejects.toMatchObject({ response: { code: 'CONVERSATION_MESSAGE_CONFLICT' } });
  });
  it('rechecks stored evidence on a retry after publication changes', async () => {
    const { service, advisor } = setup();
    const first = await service.ask({ question: 'Sản phẩm nào?', clientMessageId: 'same' }, 'ip');
    advisor.isCurrent.mockResolvedValue(false);
    await expect(service.ask({ question: 'Sản phẩm nào?', clientMessageId: 'same', sessionId: first.sessionId }, 'ip'))
      .rejects.toMatchObject({ response: { code: 'AI_SOURCES_CHANGED' } });
    expect(advisor.answer).toHaveBeenCalledTimes(1);
  });
  it('fails closed when rate limit is exceeded', async () => {
    const { service, rateCount, advisor } = setup(); rateCount.mockReturnValue(21);
    await expect(service.ask({ question: 'Sản phẩm nào?', clientMessageId: 'id' }, 'ip')).rejects.toThrow();
    expect(advisor.answer).not.toHaveBeenCalled();
  });
});
