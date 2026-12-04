import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import { ProviderHandoffService } from '../../../../EmuKey/backend/src/modules/licensing/application/provider-handoff.service.js';
import { ProviderTransportError } from '../../../../EmuKey/backend/src/modules/licensing/application/ports/provider-license-gateway.port.js';
import { ProviderDeliveryScheduler } from '../../../../EmuKey/backend/src/modules/licensing/worker/provider-delivery.scheduler.js';

describe('provider handoff recovery and operational evidence', () => {
  it('allows only the buyer who owns a partner-managed license to remove its current device', async () => {
    const key = { licenseId: 'license', keyVersion: 2 };
    const repository = {
      customerBasis: vi.fn(async (buyer: string) => buyer === 'owner'
        ? { fulfillment_mode: 'PROVIDER_HANDOFF', provider_user_id: 'seller' } : null),
      managedKeys: vi.fn().mockResolvedValue([key]),
    };
    const config = { managementConnection: vi.fn(async () => ({
      endpoint: new URL('https://partner.example/receive'), token: 'fixture-token',
    })) };
    const send = vi.fn().mockResolvedValue({ removed: true });
    const service = new ProviderHandoffService(repository as never, {} as never, {} as never, { send } as never, config as never, {} as never);
    await expect(service.customerActivationDetail('other', 'license')).rejects.toMatchObject({ status: 404 });
    await expect(service.removeCustomerDevice('other', 'license', 2, 'device')).rejects.toMatchObject({ status: 404 });
    await expect(service.removeCustomerDevice('owner', 'license', 1, 'device')).rejects.toMatchObject({ status: 404 });
    expect(send).not.toHaveBeenCalled();
    await expect(service.removeCustomerDevice('owner', 'license', 2, 'device')).resolves.toEqual({ removed: true });
    expect(repository.managedKeys).toHaveBeenCalledWith('seller', ['license']);
    expect(send).toHaveBeenCalledExactlyOnceWith('https://partner.example/remove-device', 'fixture-token',
      { ...key, deviceId: 'device' }, expect.any(String));
  });

  it('only sends owned, delivered key versions and keeps missing receiver data unknown', async () => {
    const keys = [{ licenseId: 'owned', keyVersion: 2 }, { licenseId: 'offline', keyVersion: 1 }];
    const repository = { managedKeys: vi.fn().mockResolvedValue(keys) };
    const config = {
      managementConnection: vi.fn(async () => ({
        endpoint: new URL('https://partner.example/provider-demo/receive'), token: 'test-integration-token',
      })),
    };
    const send = vi.fn().mockResolvedValue({
      items: [
        { licenseId: 'owned', keyVersion: 2, revision: 5, trackingComplete: true, activeDevices: 1,
          firstActivatedAt: '2026-12-03T00:00:00.000Z' },
        { licenseId: 'offline', keyVersion: 2, revision: 5, trackingComplete: true, activeDevices: 0,
          firstActivatedAt: null },
      ],
    });
    const service = new ProviderHandoffService(repository as never, {} as never, {} as never, { send } as never, config as never, {} as never);
    await expect(service.activationStatus('provider', ['owned', 'offline', 'unowned'])).resolves.toEqual([
      { ...keys[0], revision: 5, trackingComplete: true, activeDevices: 1, firstActivatedAt: '2026-12-03T00:00:00.000Z' },
      { ...keys[1], revision: null, trackingComplete: null, activeDevices: null, firstActivatedAt: null },
    ]);
    expect(send).toHaveBeenCalledWith(
      'https://partner.example/provider-demo/activation-status', 'test-integration-token',
      { items: keys, includeDevices: false }, expect.any(String),
    );
    repository.managedKeys.mockResolvedValueOnce([]);
    await expect(service.removeProviderDevice('provider', 'unowned', 1, 'device')).rejects.toMatchObject({ status: 404 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('publishes the purchased plan name from the order snapshot', async () => {
    const row = {
      provider_revision: 4, activation_key_version: 2, plan_version_snapshot: 3,
      plan_name_snapshot: 'Gói lúc mua', max_active_devices: 20,
      period_start: '2026-12-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z',
      status: 'ACTIVE', activation_key_trust_status: 'TRUSTED', entitlements_snapshot: {},
    };
    const repository = {
      snapshotBasis: vi.fn().mockResolvedValue(row),
      recordSnapshot: vi.fn(),
    };
    const service = new ProviderHandoffService(repository as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    const transaction = {} as never;
    await service.publish(transaction, 'license', 'LICENSE_RENEWED');
    expect(repository.recordSnapshot).toHaveBeenCalledWith(
      transaction, 'license', 'LICENSE_RENEWED', row,
      expect.objectContaining({
        revision: 5, keyVersion: 2, periodStart: '2026-12-01T00:00:00.000Z',
        plan: expect.objectContaining({ name: 'Gói lúc mua', maxDevices: 20 }),
      }),
    );
  });

  it('logs a correlated bounded failure without exposing the key or provider exception', async () => {
    const delivery = { id: 'delivery', license_id: 'license', provider_user_id: 'provider', key_version: 1, config_version: 1, revision: '2', attempt_count: 1, snapshot: {} };
    const repository = { claim: vi.fn().mockResolvedValue(delivery), keyMaterial: vi.fn().mockResolvedValue({}), fail: vi.fn() };
    const configs = { find: vi.fn().mockResolvedValue({ status: 'ENABLED', config_version: 1, endpoint_url: 'https://provider.example/receive' }) };
    const codec = { decrypt: vi.fn().mockReturnValue('private-license-key') };
    const gateway = { send: vi.fn().mockRejectedValue(new ProviderTransportError('PROVIDER_HTTP_503', true)) };
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const service = new ProviderHandoffService(repository as never, configs as never, codec as never, gateway as never, { connection: () => 'private-server-token' } as never, {} as never);
      await expect(service.runOne()).resolves.toBe(true);
      expect(repository.fail).toHaveBeenCalledWith(delivery, 'PROVIDER_HTTP_503', expect.any(Number));
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'provider.delivery.failed', deliveryId: 'delivery', licenseId: 'license', code: 'PROVIDER_HTTP_503', attempt: 1 }));
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private-license-key|private-server-token|provider\.example/);
    } finally { warn.mockRestore(); }
  });

  it('restores its durable PostgreSQL poller after Redis reconnects and removes its listener on shutdown', async () => {
    const queue = { upsertJobScheduler: vi.fn().mockResolvedValue({}) };
    const redis = new EventEmitter();
    const scheduler = new ProviderDeliveryScheduler(queue as never, redis as never);
    try {
      await scheduler.onModuleInit();
      redis.emit('ready');
      await vi.waitFor(() => expect(queue.upsertJobScheduler).toHaveBeenCalledTimes(2));
      expect(queue.upsertJobScheduler.mock.calls[1]).toEqual(queue.upsertJobScheduler.mock.calls[0]);
      scheduler.onModuleDestroy();
      expect(redis.listenerCount('ready')).toBe(0);
    } finally { scheduler.onModuleDestroy(); }
  });

  it('can restore the poller on a later reconnect after registration fails without logging connection secrets', async () => {
    const queue = { upsertJobScheduler: vi.fn().mockResolvedValue({}) };
    const redis = new EventEmitter();
    const scheduler = new ProviderDeliveryScheduler(queue as never, redis as never);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      await scheduler.onModuleInit();
      queue.upsertJobScheduler.mockRejectedValueOnce(new Error('private-connection-url'));
      redis.emit('ready');
      await vi.waitFor(() => expect(error).toHaveBeenCalledWith({ event: 'provider.delivery.scheduler.failed' }));
      redis.emit('ready');
      await vi.waitFor(() => expect(queue.upsertJobScheduler).toHaveBeenCalledTimes(3));
      expect(JSON.stringify(error.mock.calls)).not.toContain('private-connection-url');
    } finally { scheduler.onModuleDestroy(); error.mockRestore(); }
  });
});
