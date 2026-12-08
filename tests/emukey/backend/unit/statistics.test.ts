import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';

import {
  parseStatisticsRange,
  StatisticsService,
} from '../../../../EmuKey/backend/src/modules/statistics/application/statistics.service.js';
import { StatisticsRepository } from '../../../../EmuKey/backend/src/modules/statistics/infrastructure/statistics.repository.js';
import type { Pool } from 'pg';

describe('statistics date range', () => {
  it('defaults to 30 inclusive days based on midnight in Vietnam', () => {
    expect(parseStatisticsRange(undefined, undefined, new Date('2026-12-07T16:59:59Z')))
      .toEqual({ from: '2026-11-08', to: '2026-12-07' });
    expect(parseStatisticsRange(undefined, undefined, new Date('2026-12-07T17:00:00Z')))
      .toEqual({ from: '2026-11-09', to: '2026-12-08' });
    expect(parseStatisticsRange(undefined, '2024-03-01')).toEqual({ from: '2024-02-01', to: '2024-03-01' });
    expect(parseStatisticsRange('2026-12-01', undefined, new Date('2026-12-07T17:00:00Z')))
      .toEqual({ from: '2026-12-01', to: '2026-12-08' });
  });

  it('accepts a single day and exactly 366 days', () => {
    expect(parseStatisticsRange('2024-02-29', '2024-02-29').from).toBe('2024-02-29');
    expect(parseStatisticsRange('2024-01-01', '2024-12-31').to).toBe('2024-12-31');
  });

  it.each([
    ['2024-01-01', '2025-01-01'],
    ['2024-03-02', '2024-03-01'],
    ['2023-02-29', '2024-01-01'],
    ['2024-2-01', '2024-02-02'],
    ['2024-02-01T00:00:00Z', '2024-02-02'],
    ['0000-01-01', '0000-01-02'],
    ['', '2024-02-01'],
    [['2024-02-01', '2024-02-02'], '2024-02-02'],
  ])('rejects invalid bounds %j and %j', (from, to) => {
    expect(() => parseStatisticsRange(from, to)).toThrow(expect.objectContaining({
      response: expect.objectContaining({ code: 'INVALID_RANGE' }),
    }));
  });
});

describe('statistics result mapping', () => {
  const config = new ConfigService({ STATISTICS_CACHE_TTL_SECONDS: 0 });
  const redis = { get: vi.fn(), set: vi.fn() };

  it('returns numeric metrics and rounds the average to whole VND', async () => {
    const summary = {
      revenueVnd: 10001, paidOrders: 2, newCustomers: 1, activeLicenses: 3,
      discountTotalVnd: 500, pendingOrders: 4, cancelledOrders: 5,
    };
    const payload = { summary, daily: [], topProducts: [], topPlans: [], promotions: [] };
    const query = vi.fn().mockResolvedValue({ rows: [payload] });
    const service = new StatisticsService(new StatisticsRepository({ query } as unknown as Pool), redis, config);
    await expect(service.provider('provider-id', '2026-12-08', '2026-12-08')).resolves.toEqual({
      ...payload, summary: { ...summary, averageOrderVnd: 5001 },
    });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[1]).toEqual(['2026-12-08', '2026-12-08', 'provider-id']);
    expect(redis.get).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('maps an empty admin report to a zero average and preserves its arrays', async () => {
    const summary = {
      revenueVnd: 0, paidOrders: 0, newCustomers: 2, activeLicenses: 0,
      discountTotalVnd: 0, newProviders: 1, activeProviders: 0,
    };
    const daily = [{ date: '2026-12-08', revenueVnd: 0, paidOrders: 0, newCustomers: 2 }];
    const payload = { summary, daily, topProviders: [], topProducts: [] };
    const query = vi.fn().mockResolvedValue({ rows: [payload] });
    const service = new StatisticsService(new StatisticsRepository({ query } as unknown as Pool), redis, config);
    await expect(service.admin('2026-12-08', '2026-12-08')).resolves.toEqual({
      ...payload, summary: { ...summary, averageOrderVnd: 0 },
    });
  });
});

describe('statistics cache', () => {
  const from = '2024-02-01';
  const to = '2024-03-01';
  const providerKey = `stats:v1:provider:provider-a:${from}:${to}`;
  const adminKey = `stats:v1:admin:${from}:${to}`;
  const payload = { summary: { revenueVnd: 101, paidOrders: 2 }, daily: [] };
  const report = { ...payload, summary: { ...payload.summary, averageOrderVnd: 51 } };

  function setup() {
    const data = new Map<string, string>();
    const get = vi.fn(async (key: string) => data.get(key) ?? null);
    const set = vi.fn(async (key: string, value: string) => { data.set(key, value); return 'OK' as const; });
    const query = vi.fn().mockResolvedValue({ rows: [payload] });
    const service = new StatisticsService(
      new StatisticsRepository({ query } as unknown as Pool), { get, set },
      new ConfigService({ STATISTICS_CACHE_TTL_SECONDS: 42 }),
    );
    return { service, get, set, query, data };
  }

  it('caches the final provider result using the resolved date range and configured TTL', async () => {
    const { service, get, set, query } = setup();
    await expect(service.provider('provider-a', undefined, to)).resolves.toEqual(report);
    expect(get).toHaveBeenCalledWith(providerKey);
    expect(query).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(providerKey, JSON.stringify(report), 'EX', 42);

    await expect(service.provider('provider-a', from, to)).resolves.toEqual(report);
    expect(query).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('isolates providers and the admin report for the same range', async () => {
    const { service, set, query } = setup();
    await service.provider('provider-a', from, to);
    await service.provider('provider-b', from, to);
    await service.admin(from, to);
    await expect(service.admin(from, to)).resolves.toEqual(report);
    expect(query).toHaveBeenCalledTimes(3);
    expect(set).toHaveBeenNthCalledWith(2, `stats:v1:provider:provider-b:${from}:${to}`, JSON.stringify(report), 'EX', 42);
    expect(set).toHaveBeenNthCalledWith(3, adminKey, JSON.stringify(report), 'EX', 42);
  });

  it('validates ranges before touching Redis or the repository', async () => {
    const { service, get, set, query } = setup();
    await expect(service.admin('invalid', to)).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it.each(['GET', 'SET', 'corrupt JSON'])('returns DB data after %s failure', async (failure) => {
    const { service, get, set, query, data } = setup();
    if (failure === 'GET') get.mockRejectedValueOnce(new Error('Redis unavailable'));
    if (failure === 'SET') set.mockRejectedValueOnce(new Error('Redis unavailable'));
    if (failure === 'corrupt JSON') data.set(adminKey, '{broken');

    await expect(service.admin(from, to)).resolves.toEqual(report);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
