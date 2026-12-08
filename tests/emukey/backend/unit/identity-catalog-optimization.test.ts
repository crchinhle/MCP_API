import type { ExecutionContext } from '@nestjs/common';
import { SignJWT } from 'jose';
import { vi } from 'vitest';
import { AuthGuard, OptionalAuthGuard } from '../../../../EmuKey/backend/src/modules/identity-access/security.guards.js';
import { IdentityRepository } from '../../../../EmuKey/backend/src/modules/identity-access/identity.repository.js';
import { IdentityService } from '../../../../EmuKey/backend/src/modules/identity-access/identity.service.js';
import { IdentityEmailDelivery } from '../../../../EmuKey/backend/src/modules/identity-access/infrastructure/identity-email-delivery.js';
import { CatalogService } from '../../../../EmuKey/backend/src/modules/catalog/application/catalog.service.js';
import { CatalogAdminRepository } from '../../../../EmuKey/backend/src/modules/catalog/infrastructure/catalog-admin.repository.js';

const brevo = vi.hoisted(() => ({ created: vi.fn(), send: vi.fn() }));
vi.mock('@getbrevo/brevo', () => ({ BrevoClient: class {
  transactionalEmails = { sendTransacEmail: brevo.send };
  constructor(options: unknown) { brevo.created(options); }
} }));

describe('identity reads and delivery', () => {
  it('reads a live principal and returns sanitized 503s through both guards', async () => {
    const secret = new TextEncoder().encode('test-signing-key-with-at-least-32-bytes');
    const id = 'e19353c9-5bf4-4654-9fe3-be380b092cc8';
    const token = await new SignJWT({ sessionVersion: 1 }).setSubject(id).setProtectedHeader({ alg: 'HS256' }).sign(secret);
    const row = { id, role: 'CUSTOMER', status: 'ACTIVE', session_version: 1 };
    const query = vi.fn().mockResolvedValueOnce({ rows: [row] })
      .mockResolvedValueOnce({ rows: [{ ...row, session_version: 2 }] })
      .mockResolvedValueOnce({ rows: [{ ...row, status: 'DISABLED' }] })
      .mockRejectedValue(new Error('internal database connection address'));
    const identity = new IdentityService(new IdentityRepository({ query } as never), {} as never, secret, {} as never);
    const context = (value: string) => ({ switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${value}` } }) }) }) as ExecutionContext;
    const required = new AuthGuard(identity);
    const optional = new OptionalAuthGuard(identity);
    await expect(required.canActivate(context('bad-token'))).rejects.toMatchObject({ status: 401 });
    expect(query).not.toHaveBeenCalled();
    await expect(required.canActivate(context(token))).resolves.toBe(true);
    expect(query.mock.calls[0]).toEqual([expect.stringMatching(/^SELECT id, role, status, session_version FROM users/), [id]]);
    await expect(required.canActivate(context(token))).rejects.toMatchObject({ status: 401 });
    await expect(optional.canActivate(context(token))).rejects.toMatchObject({ status: 401 });
    for (const guard of [required, optional]) {
      await expect(guard.canActivate(context(token))).rejects.toMatchObject({ status: 503, response: { code: 'AUTHENTICATION_UNAVAILABLE' } });
    }
  });

  it('projects only public user and invitation data in the administration lists', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const repo = new IdentityRepository({ query } as never);
    await repo.listUsers(' Alice ');
    await repo.listProviderInvitations();
    expect(query.mock.calls[0]![1]).toEqual([501, '%Alice%']);
    const [users, invitations] = query.mock.calls.map(([sql]) => sql.split(/\s+FROM\s+/)[0]);
    expect(users).toMatch(/^SELECT id, email, display_name, role, status, session_version,/);
    expect(users).not.toMatch(/\*|password_hash|locked_until|failed_login_count/);
    expect(invitations).toMatch(/^SELECT id, email, created_at, expires_at, sent_at, accepted_at,/);
    expect(invitations).not.toMatch(/\*|token_hash/);
  });

  it('uses a short abort signal and disables retries for identity email', async () => {
    brevo.send.mockResolvedValue({ messageId: 'message' });
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      const delivery = IdentityEmailDelivery.forBrevo('test-key', {
        publicWebUrl: 'https://example.test', sender: { email: 'noreply@example.test', name: 'Test' },
      });
      await delivery.sendEmailVerification('buyer@example.test', 'test-token');
      expect(brevo.created).toHaveBeenCalledWith(expect.objectContaining({ maxRetries: 0 }));
      expect(timeout).toHaveBeenCalledWith(5_000);
      expect(brevo.send).toHaveBeenCalledWith(expect.objectContaining({ to: [{ email: 'buyer@example.test' }] }), {
        abortSignal: timeout.mock.results[0]!.value,
      });
    } finally {
      timeout.mockRestore();
    }
  });
});

describe('catalog reads', () => {
  it('preserves the summary, plan order and products with no plans', async () => {
    const rows = [
      { id: 'first', code: 'product-1', name: 'First', description: 'Product summary', plans: [{ plan_id: 'base' }, { plan_id: 'pro' }] },
      { id: 'second', code: 'product-2', name: 'Second', plans: [] },
    ];
    const service = new CatalogService({ listPublished: vi.fn().mockResolvedValue(rows) } as never);
    await expect(service.list()).resolves.toMatchObject([
      { id: 'first', summary: 'Product summary', plans: [{ id: 'base' }, { id: 'pro' }] }, { id: 'second', plans: [] },
    ]);
  });

  it('uses a single owner join for provider-scoped plan list and detail', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const repo = new CatalogAdminRepository({ query } as never);
    const actor = { sub: 'provider', role: 'PROVIDER_ADMIN', sessionVersion: 1 } as const;
    await repo.listPlans(actor, 'product');
    await repo.findPlan(actor, 'plan');
    expect(query.mock.calls[0]).toEqual([expect.stringMatching(/JOIN products p ON p\.id = pl\.product_id\s+WHERE p\.provider_user_id = \$1 AND pl\.product_id = \$2/), ['provider', 'product']]);
    expect(query.mock.calls[1]).toEqual([expect.stringMatching(/JOIN products p ON p\.id = pl\.product_id\s+WHERE pl\.id = \$1 AND p\.provider_user_id = \$2/), ['plan', 'provider']]);
  });
});
