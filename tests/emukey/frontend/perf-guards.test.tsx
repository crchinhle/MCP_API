import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider, type AuthUser } from '../../../EmuKey/frontend/src/application/auth/authContext';
import { App } from '../../../EmuKey/frontend/src/presentation/app/App';
import { AiAssistantLauncher } from '../../../EmuKey/frontend/src/presentation/components/AiAssistantLauncher';
import { AuthScreen } from '../../../EmuKey/frontend/src/presentation/screens/AuthScreen';
import { PaymentStatusScreen } from '../../../EmuKey/frontend/src/presentation/screens/PaymentStatusScreen';

const buyerUser: AuthUser = {
  id: 'buyer-perf-1',
  email: 'buyer@example.test',
  displayName: 'Buyer',
  role: 'CUSTOMER',
  status: 'ACTIVE',
};

function requestPath(input: RequestInfo | URL): string {
  const url =
    input instanceof Request
      ? input.url
      : input instanceof URL
        ? input.href
        : String(input);
  return new URL(url, 'http://localhost').pathname.replace('/api/v1', '');
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Frontend performance & async guards (W1, W2, W4, W5)', () => {
  it('W1: preserves QueryClient cache across App re-renders without refetching', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let productFetches = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const method = init?.method?.toUpperCase() ?? 'GET';
      if (method === 'GET' && requestPath(input) === '/products') {
        productFetches += 1;
      }
      return original(input, init);
    });

    try {
      const { rerender } = render(<App initialEntries={['/products']} />);
      expect(await screen.findByText('SecureDesk Pro')).toBeTruthy();
      expect(productFetches).toBe(1);

      // Re-render App with a new initialEntries array reference to force a full App render.
      rerender(<App initialEntries={['/products']} />);
      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getByText('SecureDesk Pro')).toBeTruthy();
      expect(productFetches).toBe(1);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('W2: does not poll AiAssistantLauncher while closed or guest, and stops polling when CLOSED', async () => {
    vi.useFakeTimers();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const conversationId = '11111111-1111-4111-8111-111111111111';
    const conversationKey = `emukey-ai-conversation:${buyerUser.id}`;
    sessionStorage.setItem(conversationKey, conversationId);

    let conversationFetches = 0;
    let messageFetches = 0;

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = requestPath(input);
      const method = init?.method?.toUpperCase() ?? 'GET';
      if (method === 'GET' && path === `/conversations/${conversationId}`) {
        conversationFetches += 1;
        return Response.json({
          id: conversationId,
          status: 'CLOSED',
          contextType: 'GENERAL',
          customerUserId: buyerUser.id,
          assignedSupportUserId: null,
          title: 'Closed support thread',
        });
      }
      if (method === 'GET' && path === `/conversations/${conversationId}/messages`) {
        messageFetches += 1;
        return Response.json([]);
      }
      return original(input, init);
    });

    try {
      // 1. Guest (no customer): opening the launcher must not poll conversation endpoints.
      const guestClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const guestView = render(
        <QueryClientProvider client={guestClient}>
          <AuthProvider skipBootstrap initialUser={null}>
            <MemoryRouter>
              <AiAssistantLauncher />
            </MemoryRouter>
          </AuthProvider>
        </QueryClientProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý AI' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      expect(conversationFetches).toBe(0);
      expect(messageFetches).toBe(0);
      guestView.unmount();

      // 2. Logged-in customer with stored conversationId, panel CLOSED: zero polling.
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={client}>
          <AuthProvider skipBootstrap initialUser={buyerUser}>
            <MemoryRouter>
              <AiAssistantLauncher />
            </MemoryRouter>
          </AuthProvider>
        </QueryClientProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      expect(conversationFetches).toBe(0);
      expect(messageFetches).toBe(0);

      // 3. Open the panel: fetches once, then stops polling because status is CLOSED.
      fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý AI' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(conversationFetches).toBe(1);
      expect(messageFetches).toBe(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      expect(conversationFetches).toBe(1);
      expect(messageFetches).toBe(1);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('W4: stops renewal polling at terminal state and disables background polling', async () => {
    vi.useFakeTimers();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const renewalOrderId = '00000000-0000-4000-8000-000000000801';
    const pendingRenewalOrderId = '00000000-0000-4000-8000-000000000802';
    const licenseId = '00000000-0000-4000-8000-000000000401';
    const renewedExpiresAt = '2028-09-08T00:00:00.000Z';

    let orderFetches = 0;
    let licenseFetches = 0;

    const baseOrder = {
      orderNumber: 'ORD-2026-RENEW',
      orderType: 'RENEWAL',
      planId: 'securedesk-25',
      planNameSnapshot: 'Business',
      productNameSnapshot: 'SecureDesk Pro',
      orderStatus: 'PAYMENT_ACCEPTED',
      priceVndSnapshot: 2_500_000,
      paymentDueAt: '2026-10-01T00:00:00.000Z',
      createdAt: '2026-09-30T00:00:00.000Z',
      targetLicenseId: licenseId,
      licenseId,
      renewalExpiresAt: renewedExpiresAt,
    };

    const renewedLicense = {
      id: licenseId,
      publicLicenseId: 'EMU-RENEW-TEST',
      productName: 'SecureDesk Pro',
      plan: { commitment: `0x${'ab'.repeat(32)}`, name: 'Business', version: 1 },
      provider: { displayName: 'Emukey Provider', organizationName: 'Emukey Software' },
      status: 'ACTIVE',
      activationKeyAvailable: true,
      activationKeyTrustStatus: 'TRUSTED',
      finality: 'CONFIRMED',
      confirmationCount: 6,
      blockNumber: 120,
      transactionHash: `0x${'cd'.repeat(32)}`,
      keyVersion: 1,
      entitlementVersion: 1,
      maxActiveDevices: 3,
      originOrderId: renewalOrderId,
      periodStart: '2026-09-08T00:00:00.000Z',
      expiresAt: renewedExpiresAt,
      createdAt: '2026-09-08T00:00:00.000Z',
      updatedAt: '2026-09-30T00:00:00.000Z',
    };

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = requestPath(input);
      const method = init?.method?.toUpperCase() ?? 'GET';
      if (method === 'GET' && path === `/orders/${renewalOrderId}`) {
        orderFetches += 1;
        return Response.json({ ...baseOrder, id: renewalOrderId, renewalStatus: 'CONFIRMED' });
      }
      if (method === 'GET' && path === `/orders/${pendingRenewalOrderId}`) {
        orderFetches += 1;
        return Response.json({ ...baseOrder, id: pendingRenewalOrderId, renewalStatus: 'PENDING' });
      }
      if (method === 'GET' && path === `/licenses/${licenseId}`) {
        licenseFetches += 1;
        return Response.json(renewedLicense);
      }
      return original(input, init);
    });

    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');

    try {
      // 1. Terminal renewal (CONFIRMED): fetches once, then stops polling completely.
      const terminalClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const terminalView = render(
        <QueryClientProvider client={terminalClient}>
          <AuthProvider skipBootstrap initialUser={buyerUser}>
            <MemoryRouter initialEntries={[`/buyer/orders/${renewalOrderId}/payment`]}>
              <Routes>
                <Route path="/buyer/orders/:id/payment" element={<PaymentStatusScreen />} />
              </Routes>
            </MemoryRouter>
          </AuthProvider>
        </QueryClientProvider>,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(orderFetches).toBe(1);
      expect(licenseFetches).toBe(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      expect(orderFetches).toBe(1);
      expect(licenseFetches).toBe(1);
      terminalView.unmount();

      // 2. Active renewal (PENDING): must have refetchIntervalInBackground: false and not poll while hidden.
      orderFetches = 0;
      licenseFetches = 0;
      const pendingClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={pendingClient}>
          <AuthProvider skipBootstrap initialUser={buyerUser}>
            <MemoryRouter initialEntries={[`/buyer/orders/${pendingRenewalOrderId}/payment`]}>
              <Routes>
                <Route path="/buyer/orders/:id/payment" element={<PaymentStatusScreen />} />
              </Routes>
            </MemoryRouter>
          </AuthProvider>
        </QueryClientProvider>,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(orderFetches).toBe(1);
      expect(licenseFetches).toBe(1);

      const orderQuery = pendingClient
        .getQueryCache()
        .find({ queryKey: ['orders', pendingRenewalOrderId], exact: true });
      const licenseQuery = pendingClient.getQueryCache().find({
        queryKey: ['licenses', 'order', pendingRenewalOrderId, licenseId, renewedExpiresAt],
        exact: true,
      });
      expect(orderQuery?.observers[0]?.options.refetchIntervalInBackground).toBe(false);
      expect(licenseQuery?.observers[0]?.options.refetchIntervalInBackground).toBe(false);

      // While visible (foreground), an active PENDING renewal does poll after 2s.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100);
      });
      expect(orderFetches).toBeGreaterThan(1);
      expect(licenseFetches).toBeGreaterThan(1);

      // Move tab to background and verify neither query polls over 6s.
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));

      const orderCountBeforeHidden = orderFetches;
      const licenseCountBeforeHidden = licenseFetches;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      expect(orderFetches).toBe(orderCountBeforeHidden);
      expect(licenseFetches).toBe(licenseCountBeforeHidden);
    } finally {
      if (originalVisibility) {
        Object.defineProperty(document, 'visibilityState', originalVisibility);
      } else {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      }
      document.dispatchEvent(new Event('visibilitychange'));
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('W5: POSTs /auth/verify-email exactly once under React StrictMode for a given token', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const verifyCalls: Array<Record<string, unknown>> = [];

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = requestPath(input);
      const method = init?.method?.toUpperCase() ?? 'GET';
      if (method === 'POST' && path === '/auth/verify-email') {
        const body = typeof init?.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {};
        verifyCalls.push(body);
        // Simulate a single-use verification token: 1st call succeeds, any duplicate fails.
        if (verifyCalls.length === 1) {
          return Response.json({ verified: true }, { status: 200 });
        }
        return Response.json({ message: 'Token already used' }, { status: 409 });
      }
      return original(input, init);
    });

    try {
      render(
        <StrictMode>
          <AuthProvider skipBootstrap initialUser={null}>
            <MemoryRouter initialEntries={['/auth?mode=verify&token=strict-mode-token']}>
              <AuthScreen />
            </MemoryRouter>
          </AuthProvider>
        </StrictMode>,
      );

      expect(await screen.findByText('Email đã được xác minh. Bạn có thể đăng nhập.')).toBeTruthy();
      expect(screen.queryByText('Liên kết xác minh không hợp lệ hoặc đã hết hạn.')).toBeNull();
      expect(verifyCalls).toHaveLength(1);
      expect(verifyCalls[0]).toEqual({ token: 'strict-mode-token' });
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });
});
