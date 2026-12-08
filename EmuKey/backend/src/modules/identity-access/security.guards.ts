import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IdentityService } from './identity.service.js';
import type { Role } from './identity.types.js';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly service: IdentityService) {}
  canActivate(context: ExecutionContext) { return authenticateRequest(this.service, context); }
}

@Injectable()
export class OptionalAuthGuard implements CanActivate {
  constructor(private readonly service: IdentityService) {}
  canActivate(context: ExecutionContext) { return authenticateRequest(this.service, context, true); }
}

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

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  canActivate(context: ExecutionContext) { const roles = this.reflector.getAllAndOverride<Role[]>('roles', [context.getHandler(), context.getClass()]); const user = context.switchToHttp().getRequest<{ user?: { role?: Role } }>().user; return !roles?.length || (user?.role !== undefined && roles.includes(user.role)); }
}
