// Lưu envelope mã hóa có thời hạn trong Redis để giao khóa kích hoạt.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import type { Redis } from 'ioredis';
import type { Hex } from 'viem';

import { activationCommitment } from '../../../platform/crypto/license-crypto.js';
import type {
  ActivationEnvelopeData,
  ActivationEnvelopePort,
} from '../application/ports/activation-envelope.port.js';

interface StoredEnvelope {
  authTag: string;
  ciphertext: string;
  commitment: Hex;
  iv: string;
  keyVersion: number;
  licenseId: string;
}

function envelopeKey(commandId: string): string {
  return `activation-envelope:${commandId}`;
}

export async function existingActivationEnvelopes(
  redis: Pick<Redis, 'mget'>,
  commandIds: string[],
): Promise<Set<string>> {
  if (!commandIds.length) return new Set();
  const values = await redis.mget(...commandIds.map(envelopeKey));
  return new Set(commandIds.filter((_, index) => typeof values[index] === 'string'));
}

/** Gắn envelope với ID lệnh và quản lý thời hạn giao khóa. */
export class RedisActivationEnvelope implements ActivationEnvelopePort {
  private readonly key: Buffer;

  constructor(
    private readonly redis: Redis,
    keyHex: string,
  ) {
    if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) {
      throw new Error('ACTIVATION_ENVELOPE_KEY must contain exactly 32 bytes');
    }
    this.key = Buffer.from(keyHex, 'hex');
  }

  /** Mã hóa và ghi envelope trong khoảng thời gian cho phép. */
  async prepare(
    data: ActivationEnvelopeData,
    ttlSeconds: number,
  ): Promise<void> {
    if (activationCommitment(data.secret) !== data.commitment) {
      throw new Error('ACTIVATION_COMMITMENT_MISMATCH');
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(this.aad(data));
    const ciphertext = Buffer.concat([
      cipher.update(Buffer.from(data.secret.slice(2), 'hex')),
      cipher.final(),
    ]);
    const stored: StoredEnvelope = {
      authTag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      commitment: data.commitment,
      iv: iv.toString('base64'),
      keyVersion: data.keyVersion,
      licenseId: data.licenseId,
    };
    await this.redis.set(
      envelopeKey(data.commandId),
      JSON.stringify(stored),
      'EX',
      ttlSeconds,
    );
  }

  /** Kiểm tra còn dữ liệu envelope cho lệnh giao khóa. */
  async exists(commandId: string): Promise<boolean> {
    return (await this.redis.get(envelopeKey(commandId))) !== null;
  }

  /** Đọc hạn còn lại từ Redis để ràng buộc luồng giao. */
  async remainingTtl(commandId: string): Promise<number> { return this.redis.ttl(envelopeKey(commandId)); }

  /** Loại bỏ envelope theo ID lệnh khi hoàn tất bàn giao. */
  async consume(commandId: string): Promise<ActivationEnvelopeData | null> {
    const raw = await this.redis.eval(
      "local v=redis.call('GET',KEYS[1]); if v then redis.call('DEL',KEYS[1]); end; return v",
      1,
      envelopeKey(commandId),
    );
    return typeof raw === 'string' ? this.decrypt(commandId, raw) : null;
  }

  /** Đọc và giải mã envelope của lệnh nếu dữ liệu còn dùng được. */
  async read(commandId: string): Promise<ActivationEnvelopeData | null> {
    const raw = await this.redis.get(envelopeKey(commandId));
    return raw === null ? null : this.decrypt(commandId, raw);
  }

  private decrypt(commandId: string, raw: string): ActivationEnvelopeData {
    const stored = JSON.parse(raw) as StoredEnvelope;
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(stored.iv, 'base64'),
    );
    const base = {
      commandId,
      commitment: stored.commitment,
      keyVersion: stored.keyVersion,
      licenseId: stored.licenseId,
    };
    decipher.setAAD(this.aad(base));
    decipher.setAuthTag(Buffer.from(stored.authTag, 'base64'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(stored.ciphertext, 'base64')),
      decipher.final(),
    ]);
    const secret: Hex = `0x${plaintext.toString('hex')}`;
    if (activationCommitment(secret) !== stored.commitment) {
      throw new Error('ACTIVATION_COMMITMENT_MISMATCH');
    }
    return { ...base, secret };
  }

  private aad(data: Omit<ActivationEnvelopeData, 'secret'>): Buffer {
    return Buffer.from(
      `${data.commandId}:${data.licenseId}:${data.keyVersion}:${data.commitment}`,
      'utf8',
    );
  }
}
