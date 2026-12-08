import { ProviderDeliveryProcessor } from '../../../../EmuKey/backend/src/modules/licensing/worker/provider-delivery.processor.js';

describe('provider delivery polling tick', () => {
  it.each([0, 20])('reconciles once before claiming with %d available deliveries', async (available) => {
    const calls: string[] = [];
    const reconcileQueue = vi.fn(async () => { calls.push('reconcile'); });
    let remaining = available;
    const runOne = vi.fn(async () => {
      calls.push('claim');
      return remaining-- > 0;
    });
    const processor = new ProviderDeliveryProcessor({ deliveries: { reconcileQueue }, runOne } as never);

    await processor.process();

    expect(calls).toEqual(['reconcile', ...Array(available || 1).fill('claim')]);
  });
});
