// Điều phối các yêu cầu EVM RPC giữa endpoint chính và dự phòng.
import { setTimeout as delay } from 'node:timers/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Logger } from '@nestjs/common';
import { BaseError, BlockNotFoundError, ExecutionRevertedError, HttpRequestError, TimeoutError, http, type Transport } from 'viem';

const RPC_TIMEOUT_MS = 10_000;
const RPC_REQUEST_BUDGET_MS = 25_000;
export const chainRpcDeadline = new AsyncLocalStorage<AbortSignal>();
const FALLBACK_WARNING_INTERVAL_MS = 60_000;
const MAX_HISTORY_RETRIES = 3;
const MAX_LAG_ATTEMPTS = 3;
const HISTORY_RETRY_METHODS = new Set([
  'eth_getLogs', 'eth_getBlockByNumber', 'eth_getTransactionReceipt', 'eth_call', 'eth_blockNumber',
]);
const LAG_RETRY_METHODS = new Set([
  'eth_getLogs', 'eth_getBlockByNumber', 'eth_getBlockByHash', 'eth_getTransactionReceipt',
]);
const logger = new Logger('ViemRpcTransport');
let nextFallbackWarning = 0;

const RANGE_HINT = /up to (?:a )?(\d+) block range/i;
const QUOTA_MESSAGE = /\b(?:quota|rate[ -]limit|capacity[ -]limit|monthly capacity|too many requests)\b|(?:^|[.!]\s+)\s*(?:request |usage )?limit exceeded\b/i;
const DETERMINISTIC_MESSAGE = /\b(?:execution reverted|invalid (?:params|parameters|transaction|sender)|already known|known transaction|nonce too (?:low|high)|insufficient funds|underpriced)\b/i;
const HISTORY_MESSAGE = /\b(?:pruned history|missing trie node|header not found|historical state (?:is )?unavailable)\b/i;
const LAG_MESSAGE = /\b(?:extends beyond current head|beyond current head block|block range is beyond|requested (?:block\b|(?:0x[\da-f]+|\d+)\b)[^\r\n]*\bhead|header not found|unknown block|block not found)\b/i;

type RpcFailure = {
  reason: 'quota' | 'history' | 'lag' | 'timeout' | 'transient' | 'range' | 'deterministic';
  rpcCode?: number;
  httpStatus?: number;
};

function errorChain(error: unknown): Error[] {
  const errors = new Set<Error>();
  while (error instanceof Error && !errors.has(error)) {
    errors.add(error);
    error = error.cause;
  }
  return [...errors];
}

function details(error: Error): string {
  const message = error instanceof BaseError ? error.details || error.shortMessage : error.message;
  return message.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '');
}

function isLagRead(method?: string, params?: unknown): boolean {
  if (method && LAG_RETRY_METHODS.has(method)) return true;
  if (method !== 'eth_call' || !Array.isArray(params)) return false;
  const blockTag: unknown = params[1];
  return (typeof blockTag === 'string' && /^0x[\da-f]+$/i.test(blockTag)) ||
    (typeof blockTag === 'number' && Number.isSafeInteger(blockTag) && blockTag >= 0);
}

function rpcFailure(errors: Error[], method?: string, status?: number, params?: unknown): RpcFailure {
  const httpStatus = status ?? errors.find((error): error is HttpRequestError => error instanceof HttpRequestError && error.status !== undefined)?.status;
  const codes = errors.flatMap((error) => 'code' in error && typeof error.code === 'number' && Number.isSafeInteger(error.code) ? [error.code] : []);
  const rpcCode = codes.at(-1);
  const matches = (pattern: RegExp) => errors.some((error) => pattern.test(details(error)));
  const metadata = { ...(rpcCode !== undefined ? { rpcCode } : {}), ...(httpStatus !== undefined ? { httpStatus } : {}) };
  let reason: RpcFailure['reason'] = 'deterministic';
  if (httpStatus === 429 || codes.includes(429)) reason = 'quota';
  else if (codes.includes(-32602) && isLagRead(method, params) && matches(LAG_MESSAGE)) reason = 'lag';
  else if ((!method || method === 'eth_getLogs') && matches(RANGE_HINT)) reason = 'range';
  else if (errors.some((error) => error instanceof ExecutionRevertedError) ||
    codes.some((code) => [-32602, 3, 4001, 5000].includes(code)) || matches(DETERMINISTIC_MESSAGE)) reason = 'deterministic';
  else if ((!method || HISTORY_RETRY_METHODS.has(method)) && (codes.includes(4444) || matches(HISTORY_MESSAGE))) reason = 'history';
  else if (codes.includes(-32005) || matches(QUOTA_MESSAGE)) reason = 'quota';
  else if (httpStatus === 408 || httpStatus === 504 || errors.some((error) => error instanceof TimeoutError) ||
    matches(/\b(?:timed? ?out|timeout|ETIMEDOUT)\b/i)) reason = 'timeout';
  else if ((httpStatus !== undefined && httpStatus >= 500) || codes.some((code) => [-32603, -32002].includes(code)) ||
    errors.some((error) => error instanceof BlockNotFoundError || (error instanceof HttpRequestError && httpStatus === undefined) ||
      ('code' in error && ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND', 'UND_ERR_SOCKET'].includes(String(error.code)))) ||
    matches(/\b(?:network error|fetch failed|socket (?:hang up|closed)|connection (?:reset|refused|closed)|upstream (?:unavailable|error)|(?:service|temporarily) unavailable|bad gateway|internal (?:server )?error)\b/i)) reason = 'transient';
  return { reason, ...metadata };
}

function isRetryable(reason: RpcFailure['reason']): boolean {
  return reason !== 'deterministic' && reason !== 'range';
}

function providerCode(reason: RpcFailure['reason']) {
  return reason === 'quota' ? 'CHAIN_RPC_QUOTA_EXCEEDED' : reason === 'history' ? 'CHAIN_RPC_HISTORY_UNAVAILABLE'
    : isRetryable(reason) ? 'CHAIN_RPC_UNAVAILABLE' : undefined;
}

/** Mang phân loại lỗi của endpoint RPC cùng nguyên nhân gốc. */
class ChainRpcProviderError extends Error {
  readonly code: ReturnType<typeof providerCode>;

  constructor(readonly failure: RpcFailure, cause: unknown) {
    const code = providerCode(failure.reason);
    super(code ?? 'CHAIN_RPC_PROVIDER_FAILED', { cause });
    this.code = code;
  }
}

/** Gắn ngữ cảnh thao tác vào lỗi RPC để caller chẩn đoán. */
export class ChainRpcError extends Error {
  readonly code: ReturnType<typeof providerCode>;
  readonly quotaExceeded: boolean;
  readonly failure: RpcFailure;

  constructor(readonly operation: string, cause: unknown) {
    // Only the numeric range hint is needed by the indexer when adapting batch sizes.
    const errors = errorChain(cause);
    const limit = errors.map((error) => RANGE_HINT.exec(details(error))?.[1]).find(Boolean);
    super(limit ? `${operation}: up to ${limit} block range` : operation, { cause });
    const classified = errors.find((error) => error instanceof ChainRpcProviderError || error instanceof ChainRpcError);
    this.failure = classified?.failure ?? rpcFailure(errors);
    this.code = providerCode(this.failure.reason);
    this.quotaExceeded = this.code === 'CHAIN_RPC_QUOTA_EXCEEDED';
  }
}

/** Tìm lỗi RPC đã phân loại trong chuỗi nguyên nhân. */
export function findChainRpcError(error: unknown): ChainRpcError | undefined {
  const errors = errorChain(error);
  const rpc = errors.find((cause) => cause instanceof ChainRpcError);
  if (rpc) return rpc;
  const operation = errors.find((cause) => /^CHAIN_RPC_[A-Z0-9_]+$/.test(cause.message) && cause.cause !== undefined);
  if (operation) return new ChainRpcError(operation.message, operation instanceof ChainRpcProviderError ? operation : operation.cause);
  if (!errors.some((cause) => cause instanceof BaseError)) return undefined;
  const wrapped = new ChainRpcError('CHAIN_RPC_REQUEST_FAILED', error);
  return wrapped.code ? wrapped : undefined;
}

/** Tạo transport với ngân sách thời gian chung và điều kiện chuyển endpoint. */
export function createViemRpcTransport(
  primaryUrl: string,
  fallbackUrl?: string,
  { attemptTimeoutMs = RPC_TIMEOUT_MS, requestBudgetMs = RPC_REQUEST_BUDGET_MS } = {},
): Transport {
  // Tắt retry mặc định của transport để chính sách RPC tự quản lý ngân sách và số lần thử.
  const primary = http(primaryUrl, { retryCount: 0, timeout: attemptTimeoutMs });
  const standbyUrl = fallbackUrl === primaryUrl ? undefined : fallbackUrl;

  return (config) => {
    const transport = primary(config);
    type Request = typeof transport.request;
    const request = (async (args: Parameters<Request>[0], options?: Parameters<Request>[1]) => {
      const parentSignals = [options?.signal, chainRpcDeadline.getStore()]
        .filter((value): value is AbortSignal => value !== undefined);
      const total = AbortSignal.timeout(requestBudgetMs);
      const deadline = AbortSignal.any([total, ...parentSignals]);
      const timeoutError = (cause: unknown) => new ChainRpcProviderError({ reason: 'timeout' }, cause);
      // viem's fallback only propagates the last error. Keep each attempt's
      // classification so mixed outages and all-provider quota can be distinguished.
      const attempt = async (url: string) => {
        let status: number | undefined;
        const provider = http(url, {
          retryCount: 0,
          timeout: attemptTimeoutMs,
          onFetchResponse: (response) => { status = response.status; },
        })(config);
        for (let retries = 0; ; retries++) {
          status = undefined;
          deadline.throwIfAborted();
          const attemptTimeout = AbortSignal.timeout(attemptTimeoutMs);
          try {
            const result = await provider.request(args, {
              ...options, retryCount: 0, signal: AbortSignal.any([attemptTimeout, deadline]),
            });
            deadline.throwIfAborted();
            return { ok: true as const, result };
          } catch (error) {
            deadline.throwIfAborted();
            const failure = attemptTimeout.aborted
              ? { reason: 'timeout' as const }
              : rpcFailure(errorChain(error), args.method, status, args.params);
            if (failure.reason === 'lag' && retries < MAX_LAG_ATTEMPTS - 1) {
              await delay(300 + Math.floor(Math.random() * 501), undefined, { signal: deadline });
            } else if (failure.reason === 'history' && retries < MAX_HISTORY_RETRIES) {
              await delay(150 + retries * 100 + Math.floor(Math.random() * 51), undefined, { signal: deadline });
            } else {
              return { ok: false, error, failure } as const;
            }
          }
        }
      };

      const providerError = ({ error, failure }: { error: unknown; failure: RpcFailure }) =>
        isRetryable(failure.reason) ? new ChainRpcProviderError(failure, error) : error;

      try {
        const first = await attempt(primaryUrl);
        if (first.ok) return first.result;
        deadline.throwIfAborted();
        if (!isRetryable(first.failure.reason)) throw first.error;
        if (!standbyUrl) throw providerError(first);

        const now = Date.now();
        if (now >= nextFallbackWarning) {
          nextFallbackWarning = now + FALLBACK_WARNING_INTERVAL_MS;
          logger.warn(`Blockchain RPC switched to the fallback provider (${first.failure.reason})`);
        }
        const second = await attempt(standbyUrl);
        if (second.ok) return second.result;
        throw providerError(second.failure.reason === 'quota' && first.failure.reason !== 'quota' ? first : second);
      } catch (error) {
        options?.signal?.throwIfAborted();
        if (deadline.aborted) throw timeoutError(error);
        throw error;
      }
    }) as Request;
    return { config: { ...transport.config, request }, request };
  };
}
