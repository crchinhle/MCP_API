// Áp dụng xác thực và phân quyền ở ranh giới HTTP của NestJS.
import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IdentityService } from './identity.service.js';
import type { Role } from './identity.types.js';

/** Yêu cầu request có phiên xác thực hợp lệ. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly service: IdentityService) {}
  /** Xác thực request trước khi cho phép đi tiếp. */
  canActivate(context: ExecutionContext) { return authenticateRequest(this.service, context); }
}

/** Hỗ trợ route cho khách nhưng vẫn xác thực thông tin phiên nếu có. */
@Injectable()
export class OptionalAuthGuard implements CanActivate {
  constructor(private readonly service: IdentityService) {}
  /** Áp dụng chính sách phiên tùy chọn khi xác thực request. */
  canActivate(context: ExecutionContext) { return authenticateRequest(this.service, context, true); }
}

/** Đọc thông tin xác thực và gắn principal hợp lệ vào request. */
async function authenticateRequest(service: IdentityService, context: ExecutionContext, optional = false) {
  const request = context.switchToHttp().getRequest<{ headers: { authorization?: string }; user?: unknown }>();
  const header = request.headers.authorization;
  if (optional && !header) return true;
  if (!header?.startsWith('Bearer ')) throw new UnauthorizedException();
  try {
    request.user = await service.authenticate(header.slice(7));
    return true;
  } catch (error) {
    if (error instanceof ServiceUnavailableException) throw error;
    throw new UnauthorizedException();
  }
}

/** Thực thi danh sách vai trò do route khai báo. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  /** Đối chiếu vai trò người gọi với metadata phân quyền. */
  canActivate(context: ExecutionContext) { const roles = this.reflector.getAllAndOverride<Role[]>('roles', [context.getHandler(), context.getClass()]); const user = context.switchToHttp().getRequest<{ user?: { role?: Role } }>().user; return !roles?.length || (user?.role !== undefined && roles.includes(user.role)); }
}
