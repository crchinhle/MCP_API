import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider, getPage } from '../../../EmuKey/frontend/src/application/auth/authContext';
import { PaymentReviewPanel } from '../../../EmuKey/frontend/src/presentation/components/PaymentReviewPanel';
import { BuyerOrdersScreen } from '../../../EmuKey/frontend/src/presentation/screens/BuyerOrdersScreen';
import { SupportConsoleScreen } from '../../../EmuKey/frontend/src/presentation/screens/SupportConsoleScreen';
import { SystemConsoleScreen } from '../../../EmuKey/frontend/src/presentation/screens/SystemConsoleScreen';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function withProviders(
  node: React.ReactNode,
  {
    initialEntries = ['/'],
    role = 'CUSTOMER',
    userId = 'user-1',
  }: { initialEntries?: string[]; role?: string; userId?: string } = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={initialEntries}>
          <AuthProvider
            skipBootstrap
            initialUser={{
              id: userId,
              email: `${userId}@example.test`,
              displayName: 'Test Account',
              role,
              status: 'ACTIVE',
            }}
          >
            {node}
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

describe('Wave 2 pagination and SystemOverview counts', () => {
  it('getPage reads X-Next-Cursor header and encodes query params', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const seenUrls: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      seenUrls.push(url);
      const parsed = new URL(url, 'http://localhost');
      if (parsed.searchParams.get('cursor') === 'cur-1') {
        return Response.json([{ id: 'item-2' }]);
      }
      return Response.json([{ id: 'item-1' }], {
        headers: { 'X-Next-Cursor': 'cur-1' },
      });
    });

    try {
      const page1 = await getPage<{ id: string }>('/orders', { limit: 20, cursor: null, status: 'OPEN' });
      expect(page1).toEqual({ items: [{ id: 'item-1' }], nextCursor: 'cur-1' });
      expect(seenUrls[0]).toContain('/orders?limit=20&status=OPEN');

      const page2 = await getPage<{ id: string }>('/orders', { limit: 20, cursor: page1.nextCursor });
      expect(page2).toEqual({ items: [{ id: 'item-2' }], nextCursor: null });
      expect(seenUrls[1]).toContain('/orders?limit=20&cursor=cur-1');
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('loads additional buyer orders via cursor on "Tải thêm" and hides button when exhausted', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const requestedOrderUrls: string[] = [];
    const order1 = {
      id: 'ord-1',
      orderNumber: 'ORD-PAGE-1',
      planId: 'plan-1',
      planNameSnapshot: 'Gói cơ bản',
      productNameSnapshot: 'SecureDesk Pro',
      orderStatus: 'PAYMENT_ACCEPTED',
      priceVndSnapshot: 500_000,
      paymentDueAt: '2026-12-31T00:00:00.000Z',
      createdAt: '2026-12-08T10:00:00.000Z',
    };
    const order2 = {
      id: 'ord-2',
      orderNumber: 'ORD-PAGE-2',
      planId: 'plan-1',
      planNameSnapshot: 'Gói nâng cao',
      productNameSnapshot: 'CloudStudio AI',
      orderStatus: 'PAYMENT_ACCEPTED',
      priceVndSnapshot: 900_000,
      paymentDueAt: '2026-12-31T00:00:00.000Z',
      createdAt: '2026-12-07T10:00:00.000Z',
    };

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const parsed = new URL(url, 'http://localhost');
      if (parsed.pathname.endsWith('/orders') && (!init?.method || init.method === 'GET')) {
        requestedOrderUrls.push(url);
        if (parsed.searchParams.get('cursor') === 'ord-cursor-2') {
          return Response.json([order2]);
        }
        return Response.json([order1], { headers: { 'X-Next-Cursor': 'ord-cursor-2' } });
      }
      return original(input, init);
    });

    try {
      withProviders(<BuyerOrdersScreen />, { initialEntries: ['/buyer/orders'], role: 'CUSTOMER' });
      expect(await screen.findByText('ORD-PAGE-1')).toBeTruthy();
      expect(screen.queryByText('ORD-PAGE-2')).toBeNull();

      const loadMore = screen.getByRole('button', { name: 'Tải thêm' });
      fireEvent.click(loadMore);

      expect(await screen.findByText('ORD-PAGE-2')).toBeTruthy();
      expect(screen.getByText('ORD-PAGE-1')).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Tải thêm' })).toBeNull());
      expect(requestedOrderUrls[0]).toContain('limit=20');
      expect(requestedOrderUrls[1]).toContain('cursor=ord-cursor-2');
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('loads additional payment reviews via cursor on "Tải thêm" and hides button when nextCursor is null', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const reviewUrls: string[] = [];
    const rev1 = {
      id: 'rev-1',
      providerEventId: 'EVT-PAGE-1',
      providerTransactionReference: 'TX-PAGE-1',
      amountVnd: 100_000,
      classification: 'UNMATCHED',
      reviewStatus: 'OPEN',
      receivedAt: '2026-12-08T10:00:00.000Z',
      providerOccurredAt: '2026-12-08T09:59:00.000Z',
    };
    const rev2 = {
      id: 'rev-2',
      providerEventId: 'EVT-PAGE-2',
      providerTransactionReference: 'TX-PAGE-2',
      amountVnd: 200_000,
      classification: 'AMOUNT_MISMATCH',
      reviewStatus: 'OPEN',
      receivedAt: '2026-12-07T10:00:00.000Z',
      providerOccurredAt: '2026-12-07T09:59:00.000Z',
    };

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const parsed = new URL(url, 'http://localhost');
      if (parsed.pathname.endsWith('/payments/review') && (!init?.method || init.method === 'GET')) {
        reviewUrls.push(url);
        if (parsed.searchParams.get('cursor') === 'rev-cursor-2') {
          return Response.json([rev2]);
        }
        return Response.json([rev1], { headers: { 'X-Next-Cursor': 'rev-cursor-2' } });
      }
      return original(input, init);
    });

    try {
      withProviders(<PaymentReviewPanel />, { initialEntries: ['/system/console?view=payments'], role: 'SYSTEM_ADMIN' });
      expect(await screen.findByText('EVT-PAGE-1')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Tải thêm' }));
      expect(await screen.findByText('EVT-PAGE-2')).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Tải thêm' })).toBeNull());
      expect(reviewUrls[0]).toContain('limit=20');
      expect(reviewUrls[1]).toContain('cursor=rev-cursor-2');
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('prepends older conversation messages on "Tải tin cũ hơn" and polling only refetches latest page without duplicates', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const convId = 'conv-msg-1';
    const messageUrls: string[] = [];
    let hasNewerMessage = false;

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const parsed = new URL(url, 'http://localhost');
      if (parsed.pathname.endsWith('/conversations/queue')) {
        return Response.json([
          {
            id: convId,
            status: 'SUPPORT_ACTIVE',
            claimVersion: 1,
            assignedSupportUserId: 'staff-1',
            customerUserId: 'cust-1',
            contextType: 'GENERAL',
            contextId: null,
            title: 'Hội thoại kiểm tra phân trang',
          },
        ]);
      }
      if (parsed.pathname.endsWith('/heartbeat')) {
        return Response.json({ id: convId, status: 'SUPPORT_ACTIVE', claimVersion: 1 });
      }
      if (parsed.pathname.endsWith(`/conversations/${convId}/messages`)) {
        messageUrls.push(url);
        const cursor = parsed.searchParams.get('cursor');
        if (cursor === 'older-cursor-1') {
          return Response.json([
            { id: 'm-1', conversationId: convId, clientMessageId: 'c-1', serverSequence: 1, senderType: 'CUSTOMER', content: 'Tin nhắn cũ 1' },
            { id: 'm-2', conversationId: convId, clientMessageId: 'c-2', serverSequence: 2, senderType: 'SUPPORT', content: 'Tin nhắn cũ 2' },
          ]);
        }
        if (!hasNewerMessage) {
          return Response.json(
            [
              { id: 'm-3', conversationId: convId, clientMessageId: 'c-3', serverSequence: 3, senderType: 'CUSTOMER', content: 'Tin nhắn mới 3' },
            ],
            { headers: { 'X-Next-Cursor': 'older-cursor-1' } },
          );
        }
        return Response.json(
          [
            { id: 'm-3', conversationId: convId, clientMessageId: 'c-3', serverSequence: 3, senderType: 'CUSTOMER', content: 'Tin nhắn mới 3' },
            { id: 'm-4', conversationId: convId, clientMessageId: 'c-4', serverSequence: 4, senderType: 'CUSTOMER', content: 'Tin nhắn mới 4' },
          ],
          { headers: { 'X-Next-Cursor': 'older-cursor-1' } },
        );
      }
      return original(input, init);
    });

    try {
      withProviders(<SupportConsoleScreen />, {
        initialEntries: ['/support'],
        role: 'SUPPORT_STAFF',
        userId: 'staff-1',
      });

      expect(await screen.findByText('Tin nhắn mới 3')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Tải tin cũ hơn' }));
      expect(await screen.findByText('Tin nhắn cũ 1')).toBeTruthy();
      expect(screen.getByText('Tin nhắn cũ 2')).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Tải tin cũ hơn' })).toBeNull());

      // Order check: older messages appear before newer messages in DOM
      const articles = screen.getAllByRole('article');
      expect(articles.map((el) => el.textContent)).toEqual([
        expect.stringContaining('Tin nhắn cũ 1'),
        expect.stringContaining('Tin nhắn cũ 2'),
        expect.stringContaining('Tin nhắn mới 3'),
      ]);

      // Trigger focus refresh -> should ONLY fetch latest page (no cursor) and merge m-4 without duplicating m-3
      hasNewerMessage = true;
      const cursorCallsBefore = messageUrls.filter((u) => u.includes('cursor=')).length;
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });

      expect(await screen.findByText('Tin nhắn mới 4')).toBeTruthy();
      expect(screen.getAllByText('Tin nhắn mới 3')).toHaveLength(1);
      expect(screen.getByText('Tin nhắn cũ 1')).toBeTruthy();
      const cursorCallsAfter = messageUrls.filter((u) => u.includes('cursor=')).length;
      expect(cursorCallsAfter).toBe(cursorCallsBefore);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('SystemOverview uses only GET /api/v1/admin/overview-counts and displays all counts and links', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const calledPaths: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const pathname = new URL(String(input), 'http://localhost').pathname;
      calledPaths.push(pathname);
      if (pathname.endsWith('/admin/overview-counts')) {
        return Response.json({
          totalUsers: 42,
          activeProviderAdmins: 5,
          publishedDocuments: 18,
          pendingDocuments: 3,
          openPaymentReviews: 2,
          invitations: { PENDING: 4, EXPIRED: 1, ACCEPTED: 7 },
        });
      }
      return original(input, init);
    });

    try {
      withProviders(<SystemConsoleScreen />, {
        initialEntries: ['/system/console'],
        role: 'SYSTEM_ADMIN',
        userId: 'admin-1',
      });

      expect(await screen.findByLabelText('Tổng tài khoản: 42')).toBeTruthy();
      expect(screen.getByLabelText('Tài khoản quản trị nhà cung cấp: 5')).toBeTruthy();
      expect(screen.getByLabelText('Tài liệu đã công bố: 18')).toBeTruthy();
      expect(screen.getByLabelText('Tài liệu chờ duyệt: 3')).toBeTruthy();
      expect(screen.getByLabelText('Thanh toán cần kiểm tra: 2')).toBeTruthy();
      expect(screen.getByLabelText('Đang chờ chấp nhận: 4')).toBeTruthy();
      expect(screen.getByLabelText('Hết hạn: 1')).toBeTruthy();
      expect(screen.getByLabelText('Đã chấp nhận: 7')).toBeTruthy();

      expect(calledPaths.some((p) => p.endsWith('/admin/overview-counts'))).toBe(true);
      expect(calledPaths.some((p) => p.endsWith('/auth/users'))).toBe(false);
      expect(calledPaths.some((p) => p.endsWith('/knowledge/documents'))).toBe(false);
      expect(calledPaths.some((p) => p.endsWith('/payments/review'))).toBe(false);
      expect(calledPaths.some((p) => p.endsWith('/auth/provider-invitations'))).toBe(false);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });
});
