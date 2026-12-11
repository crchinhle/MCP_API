// Chuẩn hóa ngoại lệ thành phản hồi HTTP và ghi chẩn đoán phía máy chủ.
import {
  ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { errorDiagnostics } from '../observability/error-diagnostics.js';

function errorCode(status: number): string {
  const value = HttpStatus[status];
  return typeof value === 'string' ? value : 'INTERNAL_SERVER_ERROR';
}

function publicMessage(status: number): string {
  return errorCode(status)
    .toLowerCase()
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function errorPayload(exception: HttpException): { code?: string; details?: unknown; message?: string } {
  const response = exception.getResponse();
  if (typeof response === 'string') return { message: response };
  if (!response || typeof response !== 'object') return {};
  const value = response as Record<string, unknown>;
  const nested = value.error;
  if (nested && typeof nested === 'object') return nested;
  const result: { code?: string; details?: unknown; message?: string } = {};
  if (typeof value.code === 'string') result.code = value.code;
  if (value.details !== undefined) result.details = value.details;
  else if (Array.isArray(value.message)) result.details = value.message;
  if (typeof value.message === 'string') result.message = value.message;
  return result;
}

/** Ánh xạ lỗi nội bộ sang phản hồi có thể trả cho client. */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  /** Chọn mã HTTP, nội dung công khai và header phù hợp cho ngoại lệ. */
  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<Request>();
    const response = context.getResponse<Response>();
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;
    const incomingTraceId = request.header('x-request-id');
    const traceId = String(response.getHeader('x-request-id') ?? (incomingTraceId?.trim() || randomUUID()));
    response.setHeader('x-request-id', traceId);

    const payload = exception instanceof HttpException ? errorPayload(exception) : {};
    if (status >= 500) {
      const route = request.route as { path?: unknown } | undefined;
      request.log?.error({
        event: 'http.request.failed',
        traceId,
        statusCode: status,
        method: request.method,
        route: typeof route?.path === 'string' ? route.path : 'unmatched',
        code: payload.code ?? errorCode(status),
        ...errorDiagnostics(exception),
      });
    }
    if (status === 429 && exception instanceof HttpException) {
      const body = exception.getResponse();
      const retryAfter = typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>).retryAfterSeconds : undefined;
      if (typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter > 0) {
        response.setHeader('Retry-After', String(Math.ceil(retryAfter)));
      }
    }
    const safeMessage = status >= 500 ? publicMessage(status) : payload.message ?? publicMessage(status);
    response.status(status).json({
      error: {
        code: payload.code ?? errorCode(status),
        message: safeMessage,
        ...(payload.details === undefined ? {} : { details: payload.details }),
        traceId,
      },
    });
  }
}
