// Cung cấp decorator để controller lấy principal và khai báo metadata phân quyền.
import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AuthPrincipal, Role } from './identity.types.js';

/** Đọc principal đã được guard gắn vào request. */
export const CurrentUser = createParamDecorator((_: unknown, context: ExecutionContext): AuthPrincipal => {
  const request = context.switchToHttp().getRequest<{ user: AuthPrincipal }>();
  return request.user;
});
/** Khai báo vai trò được phép truy cập route. */
export const Roles = (...roles: Role[]) => SetMetadata('roles', roles);
/** Đánh dấu route kích hoạt có thể chấp nhận request thiếu phiên. */
export const AllowActivationWithoutSession = () => SetMetadata('allowActivationWithoutSession', true);
