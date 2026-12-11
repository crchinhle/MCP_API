// Đếm lượt theo cửa sổ thời gian cố định trong Redis.
import { HttpException, HttpStatus } from '@nestjs/common';
import type { Redis } from 'ioredis';

// Tăng bộ đếm và gắn TTL trong cùng script Lua để các request đồng thời không tách rời hai thao tác.
const incrementWindow = `
local count = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
`;

function validateWindow(windowSeconds: number): void {
  if (!Number.isSafeInteger(windowSeconds) || windowSeconds < 1) {
    throw new RangeError('windowSeconds must be a positive safe integer');
  }
}

/** Ghi nhận lượt sử dụng và trả kết quả theo hạn mức của cửa sổ. */
export async function consumeFixedWindow(
  redis: Pick<Redis, 'eval'>,
  key: string,
  windowSeconds: number,
): Promise<number> {
  validateWindow(windowSeconds);
  const count = await redis.eval(`${incrementWindow}return count`, 1, key, windowSeconds);
  if (typeof count !== 'number') {
    throw new TypeError('Expected an integer reply from the rate limit script');
  }
  return count;
}

const incrementWindowWithTtl = `${incrementWindow}
local ttl_ms = redis.call('PTTL', KEYS[1])
return { count, math.max(1, math.ceil(ttl_ms / 1000)) }
`;

/** Lấy cả số lượt và TTL để tính thời điểm có thể thử lại. */
export async function consumeFixedWindowWithTtl(
  redis: Pick<Redis, 'eval'>,
  key: string,
  windowSeconds: number,
): Promise<{ count: number; ttl: number }> {
  validateWindow(windowSeconds);
  const result = await redis.eval(incrementWindowWithTtl, 1, key, windowSeconds);
  if (!Array.isArray(result) || result.length !== 2) {
    throw new TypeError('Expected count and TTL from the rate limit script');
  }
  const [count, ttl] = result as unknown[];
  if (typeof count !== 'number' || typeof ttl !== 'number') {
    throw new TypeError('Expected an integer count and TTL from the rate limit script');
  }
  return { count, ttl };
}

/** Từ chối thao tác đã vượt hạn mức Redis. */
export async function enforceFixedWindowRateLimit(
  redis: Pick<Redis, 'eval'>,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<void> {
  if (await consumeFixedWindow(redis, key, windowSeconds) > limit) {
    throw new HttpException(
      { code: 'RATE_LIMITED', message: 'Too many requests.' },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
