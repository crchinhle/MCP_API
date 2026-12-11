// Tạo thông tin VietQR, tiếp nhận webhook ngân hàng và hỗ trợ chạy sandbox SePay.
import { execFile } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { promisify } from 'node:util';
import { Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import {
  PAYMENT_IPN_PROTOCOL_VERSION,
  type CreateCheckoutInput,
  type PaymentIpnInput,
  type VerifiedPaymentEvent,
} from '../application/ports/payment-gateway.port.js';
import { equalSecret, parseTransactionDate, record } from './sepay-payment.gateway.js';

export interface SePayVietQrOptions {
  environment: 'sandbox' | 'production';
  accountNumber: string;
  bank: string;
  webhookGateway?: string;
  webhookKey: string;
  webAppUrl: string;
  simulation?: { bankAccountXid: string; buyerIds: string[] } | undefined;
}

const references = { sandbox: /^ET[A-Z0-9]{8}$/, production: /^EMU[\dA-F]{16}$/ };

export function isVietQrReference(value: string): boolean {
  return references.sandbox.test(value) || references.production.test(value);
}

const execute = promisify(execFile);

async function runSandboxCli(args: string[]): Promise<void> {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ['PATH', 'Path', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
    'SystemRoot', 'TEMP', 'TMP', 'XDG_CONFIG_HOME']) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  await execute('sepay', args, { env, timeout: 15_000, windowsHide: true, maxBuffer: 32_768 });
}

/** Ánh xạ lượt thanh toán nội bộ sang thông tin chuyển khoản và sự kiện SePay. */
export class SePayVietQrGateway {
  private readonly logger = new Logger(SePayVietQrGateway.name);

  constructor(
    private readonly options: SePayVietQrOptions,
    private readonly redis: Pick<Redis, 'get' | 'set'>,
    private readonly run: (args: string[]) => Promise<void> = runSandboxCli,
  ) {}

  /** Tạo tham chiếu chuyển khoản từ định danh lượt thanh toán. */
  reference() {
    if (this.options.environment === 'sandbox') {
      return `ET${randomInt(36 ** 8).toString(36).padStart(8, '0').toUpperCase()}`;
    }
    return `EMU${randomBytes(8).toString('hex').toUpperCase()}`;
  }

  /** Nhận diện cấu hình thanh toán thuộc adapter VietQR. */
  supports(reference: string) {
    return references[this.options.environment].test(reference);
  }

  /** Kiểm tra lượt thanh toán có thể dùng với mô phỏng sandbox. */
  canSimulate(buyerId: string, amountVnd?: number) {
    return this.options.environment === 'sandbox' &&
      this.options.simulation?.buyerIds.includes(buyerId.toLowerCase()) === true &&
      (amountVnd === undefined || (amountVnd >= 1_000 && amountVnd <= 499_000_000));
  }

  /** Tạo dữ liệu QR và hướng dẫn chuyển khoản cho lượt thanh toán. */
  createCheckout(input: CreateCheckoutInput, buyerId: string) {
    const mode = this.options.environment;
    const details = mode === 'production' ? this.livePaymentDetails(input) : {};
    return {
      checkoutMethod: 'VIETQR' as const,
      checkoutFields: {},
      checkoutReference: input.checkoutReference,
      checkoutUrl: new URL(`/buyer/orders/${encodeURIComponent(input.orderId)}/payment`, this.options.webAppUrl).href,
      vietQr: {
        mode,
        canSimulate: this.canSimulate(buyerId, input.amountVnd),
        ...details,
      },
    };
  }

  private livePaymentDetails(input: CreateCheckoutInput): { imageUrl?: string; bank?: string; accountNumber?: string } {
    const url = new URL('https://vietqr.app/img');
    url.search = new URLSearchParams({ acc: this.options.accountNumber, bank: this.options.bank,
      amount: String(input.amountVnd), des: input.checkoutReference, template: 'qronly' }).toString();
    return { imageUrl: url.href, bank: this.options.bank, accountNumber: this.options.accountNumber };
  }

  /** Kiểm tra xác thực và chuẩn hóa thông báo chuyển khoản đến. */
  verifyIpn(input: PaymentIpnInput): VerifiedPaymentEvent {
    // Xác thực API key của webhook trước khi đối chiếu thông tin chuyển khoản.
    if (!equalSecret(input.signature, `Apikey ${this.options.webhookKey}`)) {
      throw new Error('INVALID_PAYMENT_SIGNATURE');
    }
    const payload = record(input.payload);
    const { id, code, transferType, transferAmount, accountNumber, gateway, transactionDate, referenceCode } = payload;
    const expectedGateway = this.options.webhookGateway ?? this.options.bank;
    // Chỉ nhận tiền vào đúng tài khoản, ngân hàng và mã checkout để tránh ghép nhầm chuyển khoản.
    if (transferType !== 'in' || accountNumber !== this.options.accountNumber ||
      typeof gateway !== 'string' || gateway.trim().toLowerCase() !== expectedGateway.toLowerCase() ||
      typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 ||
      typeof transferAmount !== 'number' || !Number.isSafeInteger(transferAmount) || transferAmount <= 0 ||
      typeof code !== 'string' || !this.supports(code.toUpperCase())) {
      throw new Error('INVALID_PAYMENT_PAYLOAD');
    }
    return {
      protocolVersion: PAYMENT_IPN_PROTOCOL_VERSION,
      // Thêm môi trường vào ID sự kiện để tránh trùng định danh giữa sandbox và giao dịch thật.
      eventId: `sepay-bank:${this.options.environment}:${id}`,
      providerReference: code.toUpperCase(),
      amountVnd: transferAmount,
      occurredAt: parseTransactionDate(transactionDate),
      ...(this.options.environment === 'sandbox' ? { timingBasis: 'SANDBOX_RECEIPT' as const } : {}),
      ...(typeof referenceCode === 'string' && referenceCode.trim() && referenceCode.length <= 160
        ? { transactionReference: referenceCode.trim() } : {}),
    };
  }

  /** Gọi CLI sandbox để mô phỏng giao dịch gắn với lượt thanh toán. */
  async simulate(input: CreateCheckoutInput, expiresAt: Date) {
    const settings = this.options.simulation;
    const remaining = Math.ceil((expiresAt.getTime() - Date.now()) / 1_000);
    if (!settings || this.options.environment !== 'sandbox' || !this.supports(input.checkoutReference) || remaining <= 0) {
      throw new Error('PAYMENT_SIMULATION_UNAVAILABLE');
    }
    // Prevent duplicate dispatches while the webhook is in transit, including on retries after a CLI timeout.
    const lock = `emukey:sepay-qr:simulate:${input.attemptId}`;
    const reserved = await this.redis.set(lock, 'requested', 'EX', remaining + 60, 'NX');
    if (!reserved) {
      if (await this.redis.get(lock) === 'uncertain') throw new Error('PAYMENT_SIMULATION_UNAVAILABLE');
      return;
    }
    try {
      await this.run(['sandbox', 'simulate', 'payment_in', '--env', 'sandbox', '--bank-account',
        settings.bankAccountXid, '--amount', String(input.amountVnd), '--code', input.checkoutReference, '--yes']);
    } catch (error) {
      this.logger.warn({ event: 'payment.sepay_sandbox.dispatch_failed', attemptId: input.attemptId,
        executableNotFound: error instanceof Error && 'code' in error && error.code === 'ENOENT' });
      await this.redis.set(lock, 'uncertain', 'KEEPTTL', 'XX');
      throw new Error('PAYMENT_SIMULATION_UNAVAILABLE', { cause: error });
    }
  }
}
