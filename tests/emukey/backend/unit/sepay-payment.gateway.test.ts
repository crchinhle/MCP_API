import { describe, expect, it, vi } from 'vitest';

import { SePayPaymentGateway } from '../../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/sepay-payment.gateway.js';
import { SePayVietQrGateway } from '../../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/sepay-viet-qr.gateway.js';

describe('SePayVietQrGateway', () => {
  const options = {
    environment: 'sandbox' as const, accountNumber: '1234567890', bank: 'ACB',
    webhookKey: 'test-only-webhook-key', webAppUrl: 'https://demo.emukey.test',
    simulation: { bankAccountXid: '832529c1-0000-4000-8000-fa163e2f7c98', buyerIds: ['test-buyer'] },
  };
  const payload = { id: 9234, gateway: 'ACB', transactionDate: '2026-12-03 09:30:04',
    accountNumber: options.accountNumber, transferType: 'in', transferAmount: 199_000,
    code: 'ET00000001', referenceCode: 'BANK-1' };

  it('accepts only authenticated incoming transfers to the configured account and mode', async () => {
    const gateway = new SePayVietQrGateway(options, { set: vi.fn(), get: vi.fn() });
    const signature = `Apikey ${options.webhookKey}`;
    expect(gateway.verifyIpn({ payload, signature })).toMatchObject({
      eventId: 'sepay-bank:sandbox:9234', amountVnd: 199_000, providerReference: 'ET00000001',
      occurredAt: new Date('2026-12-03T02:30:04Z'), timingBasis: 'SANDBOX_RECEIPT',
    });
    expect(() => gateway.verifyIpn({ payload, signature: 'wrong' })).toThrow('INVALID_PAYMENT_SIGNATURE');
    for (const patch of [{ accountNumber: '5555555555' }, { transferType: 'out' }, { gateway: 'VCB' },
      { code: 'EMU0123456789ABCDEF' }, { transferAmount: 0 }, { transactionDate: '2026-02-30 09:30:04' }]) {
      expect(() => gateway.verifyIpn({ payload: { ...payload, ...patch }, signature })).toThrow('INVALID_PAYMENT_PAYLOAD');
    }
  });

  it('shows a test QR without bank-payment credentials and submits the CLI once per attempt', async () => {
    const set = vi.fn().mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
    const run = vi.fn().mockResolvedValue(undefined);
    const gateway = new SePayVietQrGateway(options, { set, get: vi.fn() }, run);
    const input = { amountVnd: 199_000, attemptId: 'attempt', checkoutReference: 'ET00000001', orderId: 'order' };
    expect(gateway.createCheckout(input, 'test-buyer')).toMatchObject({
      checkoutMethod: 'VIETQR', vietQr: { mode: 'sandbox', canSimulate: true },
    });
    expect(gateway.createCheckout(input, 'other-buyer').vietQr.canSimulate).toBe(false);
    await gateway.simulate(input, new Date(Date.now() + 60_000));
    await gateway.simulate(input, new Date(Date.now() + 60_000));
    expect(run).toHaveBeenCalledExactlyOnceWith(['sandbox', 'simulate', 'payment_in', '--env', 'sandbox',
      '--bank-account', options.simulation.bankAccountXid, '--amount', '199000', '--code', 'ET00000001', '--yes']);
  });

  it('builds the live image using persisted amount and reference and disables simulation', () => {
    const gateway = new SePayVietQrGateway({ ...options, environment: 'production', simulation: undefined }, { set: vi.fn(), get: vi.fn() });
    const result = gateway.createCheckout({ amountVnd: 199_000, attemptId: 'attempt',
      checkoutReference: 'EMU0123456789ABCDEF', orderId: 'order' }, 'test-buyer');
    const url = new URL(result.vietQr.imageUrl!);
    expect(url.origin).toBe('https://vietqr.app');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      acc: options.accountNumber, bank: options.bank, amount: '199000', des: 'EMU0123456789ABCDEF',
    });
    expect(result.vietQr.canSimulate).toBe(false);
  });

  it('does not dispatch another transfer after an uncertain CLI result', async () => {
    const set = vi.fn().mockResolvedValueOnce('OK').mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
    const run = vi.fn().mockRejectedValue(new Error('network timeout'));
    const gateway = new SePayVietQrGateway(options, { set, get: vi.fn().mockResolvedValue('uncertain') }, run);
    const input = { amountVnd: 199_000, attemptId: 'attempt', checkoutReference: 'ET00000001', orderId: 'order' };
    const expires = new Date(Date.now() + 60_000);
    await expect(gateway.simulate(input, expires)).rejects.toThrow('PAYMENT_SIMULATION_UNAVAILABLE');
    await expect(gateway.simulate(input, expires)).rejects.toThrow('PAYMENT_SIMULATION_UNAVAILABLE');
    expect(run).toHaveBeenCalledTimes(1);
  });
});

const gateway = new SePayPaymentGateway({
  environment: 'sandbox',
  merchantId: 'SP-TEST-EMUKEY',
  secretKey: 'sandbox-merchant-secret',
  webAppUrl: 'https://demo.emukey.test',
});
const sandboxOffsetGateway = new SePayPaymentGateway({
  environment: 'sandbox',
  merchantId: 'SP-TEST-EMUKEY',
  secretKey: 'sandbox-merchant-secret',
  webAppUrl: 'https://demo.emukey.test',
  sandboxClockOffsetSeconds: 143,
});

describe('SePayPaymentGateway', () => {
  it('selects database receipt timing only for explicitly enabled sandbox, retaining provider evidence', async () => {
    const receiptGateway = new SePayPaymentGateway({ environment: 'sandbox', merchantId: 'SP-TEST-EMUKEY', secretKey: 'sandbox-merchant-secret', webAppUrl: 'https://demo.emukey.test', sandboxReceiptTiming: true });
    const result = await receiptGateway.verifyIpn({ signature: 'sandbox-merchant-secret', payload: {
      notification_type: 'ORDER_PAID',
      order: { order_amount: '199000', order_currency: 'VND', order_invoice_number: 'attempt-1', order_status: 'CAPTURED' },
      transaction: { id: 'event-1', transaction_amount: '199000', transaction_currency: 'VND', transaction_id: 'bank-1', transaction_status: 'APPROVED', transaction_type: 'PAYMENT', transaction_date: '2026-09-28 16:30:34' },
    } });
    expect(result).toMatchObject({ timingBasis: 'SANDBOX_RECEIPT', occurredAt: new Date('2026-09-28T09:30:34Z') });
    expect(() => new SePayPaymentGateway({ environment: 'production', merchantId: 'merchant', secretKey: 'secret', webAppUrl: 'https://demo.emukey.test', sandboxReceiptTiming: true })).toThrow('SANDBOX_RECEIPT_TIMING_NOT_ALLOWED');
  });
  it('creates a signed Sandbox checkout form without exposing the secret key', async () => {
    const checkout = await gateway.createCheckout({
      amountVnd: 199_000,
      attemptId: '959ded01-53f4-4b64-ae49-7f193c939b95',
      checkoutReference: '959ded01-53f4-4b64-ae49-7f193c939b95',
      orderId: '7f3ce9a4-7216-48ff-9b27-0ea22ec49c50',
    });

    expect(checkout).toMatchObject({
      checkoutMethod: 'POST',
      checkoutReference: '959ded01-53f4-4b64-ae49-7f193c939b95',
      checkoutUrl: 'https://pay-sandbox.sepay.vn/v1/checkout/init',
      checkoutFields: {
        currency: 'VND',
        merchant: 'SP-TEST-EMUKEY',
        operation: 'PURCHASE',
        order_amount: '199000',
        order_invoice_number: '959ded01-53f4-4b64-ae49-7f193c939b95',
        payment_method: 'BANK_TRANSFER',
      },
    });
    expect(checkout.checkoutFields.signature).toBeTruthy();
    expect(JSON.stringify(checkout)).not.toContain('sandbox-merchant-secret');
    expect(checkout.checkoutFields.success_url).toBe(
      'https://demo.emukey.test/buyer/orders/7f3ce9a4-7216-48ff-9b27-0ea22ec49c50/payment?sepay=success',
    );
  });

  it('verifies and normalizes a successful SePay IPN', async () => {
    await expect(
      gateway.verifyIpn({
        signature: 'sandbox-merchant-secret',
        payload: {
          notification_type: 'ORDER_PAID',
          order: {
            id: 'sepay-order-id',
            order_amount: '199000.00',
            order_currency: 'VND',
            order_invoice_number: '959ded01-53f4-4b64-ae49-7f193c939b95',
            order_status: 'CAPTURED',
          },
           timestamp: 1_757_058_220,
           transaction: {
            id: 'sepay-event-id',
            transaction_amount: '199000',
            transaction_currency: 'VND',
            transaction_id: 'BANK-REFERENCE-001',
            transaction_status: 'APPROVED',
            transaction_type: 'PAYMENT',
            transaction_date: '2025-09-01 00:00:15',
          },
        },
      }),
    ).resolves.toEqual({
      amountVnd: 199_000,
      eventId: 'sepay-event-id',
       occurredAt: new Date('2025-08-31T17:00:15.000Z'),
      protocolVersion: 1,
      providerReference: '959ded01-53f4-4b64-ae49-7f193c939b95',
      transactionReference: 'BANK-REFERENCE-001',
    });
  });

  it('rejects an invalid IPN secret or a non-final payment payload', async () => {
    await expect(
      gateway.verifyIpn({ payload: {}, signature: 'wrong-secret' }),
    ).rejects.toThrow('INVALID_PAYMENT_SIGNATURE');

    await expect(
      gateway.verifyIpn({
        signature: 'sandbox-merchant-secret',
        payload: {
          notification_type: 'TRANSACTION_VOID',
          order: {},
          timestamp: 1_757_058_220,
          transaction: {},
        },
      }),
    ).rejects.toThrow('INVALID_PAYMENT_PAYLOAD');
  });

  it.each([
    ['2025-09-01 00:00:15', '2025-08-31T17:00:15.000Z'],
    ['2025-12-31 23:59:59', '2025-12-31T16:59:59.000Z'],
  ])('normalizes SePay Asia/Ho_Chi_Minh transaction time %s', async (transactionDate, expected) => {
    await expect(gateway.verifyIpn({
      signature: 'sandbox-merchant-secret',
      payload: {
        notification_type: 'ORDER_PAID',
        order: { order_amount: '199000', order_currency: 'VND', order_invoice_number: '959ded01-53f4-4b64-ae49-7f193c939b95', order_status: 'CAPTURED' },
        timestamp: 1_757_058_220,
        transaction: {
          id: 'sepay-event-time-vector', transaction_amount: '199000', transaction_currency: 'VND',
          transaction_id: 'BANK-REFERENCE-TIME', transaction_status: 'APPROVED', transaction_type: 'PAYMENT', transaction_date: transactionDate,
        },
      },
    })).resolves.toMatchObject({ occurredAt: new Date(expected) });
  });

  it('applies the explicitly configured sandbox-only clock correction at the adapter boundary', async () => {
    const result = await sandboxOffsetGateway.verifyIpn({
      signature: 'sandbox-merchant-secret',
      payload: {
        notification_type: 'ORDER_PAID',
        order: { order_amount: '199000', order_currency: 'VND', order_invoice_number: '959ded01-53f4-4b64-ae49-7f193c939b95', order_status: 'CAPTURED' },
        timestamp: 1_757_058_220,
        transaction: { id: 'sepay-event-offset', transaction_amount: '199000', transaction_currency: 'VND', transaction_id: 'BANK-REFERENCE-OFFSET', transaction_status: 'APPROVED', transaction_type: 'PAYMENT', transaction_date: '2025-09-01 00:00:15' },
      },
    });
    expect(result.occurredAt).toEqual(new Date('2025-08-31T17:02:38.000Z'));
  });

  it('rejects malformed transaction-local timestamps instead of using callback delivery time', async () => {
    await expect(gateway.verifyIpn({
      signature: 'sandbox-merchant-secret',
      payload: {
        notification_type: 'ORDER_PAID',
        order: { order_amount: '199000', order_currency: 'VND', order_invoice_number: '959ded01-53f4-4b64-ae49-7f193c939b95', order_status: 'CAPTURED' },
        timestamp: 1_757_058_220,
        transaction: { id: 'sepay-event-invalid-time', transaction_amount: '199000', transaction_currency: 'VND', transaction_id: 'BANK-REFERENCE-INVALID', transaction_status: 'APPROVED', transaction_type: 'PAYMENT', transaction_date: '2025-09-01T00:00:15Z' },
      },
    })).rejects.toThrow('INVALID_PAYMENT_PAYLOAD');
  });
});
