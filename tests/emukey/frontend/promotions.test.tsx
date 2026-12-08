import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '../../../EmuKey/frontend/src/application/auth/authContext';
import type { Product } from '../../../EmuKey/frontend/src/domain/product';
import { App } from '../../../EmuKey/frontend/src/presentation/app/App';
import { PurchaseFlowModal } from '../../../EmuKey/frontend/src/presentation/components/PurchaseFlowModal';

afterEach(cleanup);

const customer = {
  id: 'buyer-1',
  email: 'buyer@example.com',
  displayName: 'Người mua thử',
  role: 'CUSTOMER',
  status: 'ACTIVE',
};

const checkoutProduct: Product = {
  id: 'prod-securedesk',
  imageUrl: null,
  slug: 'securedesk',
  name: 'SecureDesk Pro',
  summary: 'Bảo vệ phần mềm desktop.',
  tone: 'brand',
  plans: [
    { id: 'plan-starter', devices: 1, label: 'Starter', priceVnd: 500_000, durationMonths: 1 },
    { id: 'plan-business', devices: 5, label: 'Business', priceVnd: 1_500_000, durationMonths: 12 },
  ],
};

function pathnameOf(input: RequestInfo | URL): string {
  const url = input instanceof Request ? input.url : String(input);
  return new URL(url, 'http://localhost').pathname;
}

function renderPurchaseModal(product: Product = checkoutProduct) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <AuthProvider skipBootstrap initialUser={customer}>
          <PurchaseFlowModal
            initialPlanId="plan-starter"
            onClose={vi.fn()}
            open
            product={product}
          />
        </AuthProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('Promotions AW1 flows', () => {
  it('validates and creates a provider promotion, then pauses it', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const createdBodies: Record<string, unknown>[] = [];
    const patchCalls: { path: string; body: Record<string, unknown> }[] = [];
    let promotions = [
      {
        id: 'promo-1',
        code: 'WELCOME10',
        name: 'Ưu đãi chào mừng',
        description: 'Giảm 10% cho đơn đầu tiên',
        discountType: 'PERCENT',
        discountValue: 10,
        maxDiscountVnd: 100_000,
        minOrderVnd: 200_000,
        productId: 'product-1',
        planId: 'plan-1',
        appliesTo: 'ALL',
        startsAt: '2026-12-01T00:00:00.000Z',
        endsAt: '2026-12-31T23:59:00.000Z',
        usageLimit: 50,
        perCustomerLimit: 1,
        isPublic: true,
        status: 'ACTIVE',
        usedCount: 4,
        discountTotalVnd: 200_000,
      },
    ];

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = pathnameOf(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (path === '/api/v1/provider/promotions' && method === 'GET') {
        return Response.json(promotions);
      }
      if (path === '/api/v1/provider/promotions' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        createdBodies.push(body);
        const created = {
          id: 'promo-2',
          usedCount: 0,
          discountTotalVnd: 0,
          status: 'ACTIVE',
          ...body,
        };
        promotions = [created as (typeof promotions)[number], ...promotions];
        return Response.json(created, { status: 201 });
      }
      if (path === '/api/v1/provider/promotions/promo-1' && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        patchCalls.push({ path, body });
        promotions = promotions.map((item) =>
          item.id === 'promo-1' ? { ...item, ...body } : item,
        );
        return Response.json(promotions.find((item) => item.id === 'promo-1'));
      }
      return original(input, init);
    });

    try {
      render(<App initialEntries={['/provider/promotions']} />);
      expect(await screen.findByText('WELCOME10')).toBeTruthy();
      expect(screen.getByText('10%')).toBeTruthy();

      const user = userEvent.setup();
      fireEvent.click(screen.getByRole('button', { name: 'Tạo khuyến mãi' }));
      const drawer = await screen.findByRole('dialog');

      const codeInput = within(drawer).getByLabelText('Mã khuyến mãi');
      const nameInput = within(drawer).getByLabelText('Tên chương trình');
      const discountInput = within(drawer).getByLabelText('Mức giảm (%)');
      const startsInput = within(drawer).getByLabelText('Bắt đầu từ');
      const endsInput = within(drawer).getByLabelText('Kết thúc lúc');

      // Invalid code, percent > 100, and endsAt <= startsAt
      fireEvent.change(codeInput, { target: { value: 'BAD CODE!' } });
      fireEvent.change(nameInput, { target: { value: 'Khuyến mãi cuối năm' } });
      fireEvent.change(discountInput, { target: { value: '150' } });
      fireEvent.change(startsInput, { target: { value: '2026-12-10T10:00' } });
      fireEvent.change(endsInput, { target: { value: '2026-12-09T10:00' } });

      fireEvent.click(within(drawer).getByRole('button', { name: 'Tạo mã' }));

      expect(
        await within(drawer).findByText(
          'Mã chỉ gồm chữ in hoa A-Z, số 0-9, dấu - hoặc _, tối đa 32 ký tự.',
        ),
      ).toBeTruthy();
      expect(
        await within(drawer).findByText('Giảm theo phần trăm phải từ 1 đến 100.'),
      ).toBeTruthy();
      expect(
        await within(drawer).findByText('Thời gian kết thúc phải sau thời gian bắt đầu.'),
      ).toBeTruthy();
      expect(createdBodies).toHaveLength(0);

      // Fix inputs and submit valid promotion
      fireEvent.change(codeInput, { target: { value: 'tet_2027' } });
      fireEvent.change(discountInput, { target: { value: '20' } });
      fireEvent.change(endsInput, { target: { value: '2026-12-20T10:00' } });

      fireEvent.click(within(drawer).getByRole('button', { name: 'Tạo mã' }));

      await waitFor(() => expect(createdBodies).toHaveLength(1));
      expect(createdBodies[0]).toMatchObject({
        code: 'TET_2027',
        name: 'Khuyến mãi cuối năm',
        discountType: 'PERCENT',
        discountValue: 20,
        minOrderVnd: 0,
        appliesTo: 'ALL',
        isPublic: true,
      });

      // Pause existing promotion
      const row = (await screen.findByText('WELCOME10')).closest('tr')!;
      await user.click(within(row).getByRole('button', { name: 'Tạm dừng' }));

      await waitFor(() => expect(patchCalls).toHaveLength(1));
      expect(patchCalls[0]).toEqual({
        path: '/api/v1/provider/promotions/promo-1',
        body: { status: 'PAUSED' },
      });
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('lists promotions with provider names and toggles status in system console', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const statusCalls: { path: string; body: Record<string, unknown> }[] = [];
    let adminPromotions = [
      {
        id: 'admin-promo-1',
        code: 'SYS50K',
        name: 'Giảm 50K toàn sàn',
        providerName: 'Công ty Phần mềm ABC',
        discountType: 'FIXED',
        discountValue: 50_000,
        minOrderVnd: 200_000,
        appliesTo: 'ALL',
        startsAt: '2026-12-01T00:00:00.000Z',
        endsAt: null,
        usageLimit: null,
        isPublic: true,
        status: 'ACTIVE',
        usedCount: 2,
        discountTotalVnd: 100_000,
      },
    ];

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = pathnameOf(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (path === '/api/v1/admin/promotions' && method === 'GET') {
        return Response.json(adminPromotions);
      }
      if (path === '/api/v1/admin/promotions/admin-promo-1/status' && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        statusCalls.push({ path, body });
        adminPromotions = adminPromotions.map((item) =>
          item.id === 'admin-promo-1' ? { ...item, status: String(body.status) } : item,
        );
        return Response.json(adminPromotions[0]);
      }
      return original(input, init);
    });

    try {
      render(<App initialEntries={['/system/console/promotions']} />);
      expect(await screen.findByText('SYS50K')).toBeTruthy();
      expect(screen.getByText('Công ty Phần mềm ABC')).toBeTruthy();
      expect(screen.getByText(/50\.000/)).toBeTruthy();

      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Tạm dừng' }));

      await waitFor(() => expect(statusCalls).toHaveLength(1));
      expect(statusCalls[0]).toEqual({
        path: '/api/v1/admin/promotions/admin-promo-1/status',
        body: { status: 'PAUSED' },
      });
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('quotes a promotion code in checkout, shows breakdown, and submits promotionCode in POST /orders', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const quoteBodies: Record<string, unknown>[] = [];
    const orderBodies: Record<string, unknown>[] = [];

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = pathnameOf(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (path === '/api/v1/promotions/quote' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        quoteBodies.push(body);
        return Response.json({
          code: 'SAVE50K',
          listPriceVnd: 500_000,
          discountVnd: 50_000,
          payableVnd: 450_000,
          promotion: {
            name: 'Giảm 50.000 ₫ cho đơn đầu',
            discountType: 'FIXED',
            discountValue: 50_000,
          },
        });
      }
      if (path === '/api/v1/orders' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        orderBodies.push(body);
        return Response.json({
          id: '00000000-0000-4000-8000-000000000599',
          orderNumber: 'ORD-2026-9999',
          planId: 'plan-starter',
          planNameSnapshot: 'Starter',
          productNameSnapshot: 'SecureDesk Pro',
          providerNameSnapshot: 'Demo Provider',
          orderStatus: 'WAITING_SERVICE_TERMS_ACCEPTANCE',
          orderType: 'NEW_PURCHASE',
          listPriceVnd: 500_000,
          discountVnd: 50_000,
          promotionCode: 'SAVE50K',
          priceVndSnapshot: 450_000,
          maxActiveDevicesSnapshot: 1,
          durationMonthsSnapshot: 1,
          paymentDueAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          createdAt: '2026-12-08T10:00:00.000Z',
          purchaseSnapshot: {
            buyerName: 'Người mua thử',
            buyerEmail: 'buyer@example.com',
            basePriceVnd: 500_000,
            baseDeviceQuantity: 1,
            baseDurationMonths: 1,
            requestedDeviceQuantity: null,
            requestedDurationMonths: null,
          },
        });
      }
      if (path.endsWith('/service-terms') && method === 'GET') {
        return Response.json({
          version: 'v1',
          hash: 'abc123',
          content: 'Điều khoản dịch vụ mẫu.',
        });
      }
      return original(input, init);
    });

    try {
      renderPurchaseModal();
      const user = userEvent.setup();
      const promoInput = screen.getByLabelText('Mã khuyến mãi');
      await user.type(promoInput, 'save50k');
      await user.click(screen.getByRole('button', { name: 'Áp dụng' }));

      await waitFor(() => expect(quoteBodies).toHaveLength(1));
      expect(quoteBodies[0]).toEqual({ planId: 'plan-starter', code: 'SAVE50K' });
      expect(await screen.findByText('Giá gốc')).toBeTruthy();
      expect(screen.getByText('Giảm giá (SAVE50K)')).toBeTruthy();
      expect(screen.getByText('Cần thanh toán')).toBeTruthy();
      expect(screen.getByText(/450\.000/)).toBeTruthy();

      await user.click(screen.getByRole('button', { name: 'Tiếp tục' }));
      await waitFor(() => expect(orderBodies).toHaveLength(1));
      expect(orderBodies[0]).toEqual({ planId: 'plan-starter', promotionCode: 'SAVE50K' });

      // OrderSummary on terms step renders discount breakdown
      expect(await screen.findByRole('heading', { name: 'Chi tiết đơn hàng' })).toBeTruthy();
      expect(screen.getByText('Giảm giá (SAVE50K)')).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('displays server Vietnamese 422 message directly below promotion input', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = pathnameOf(input);
      if (path === '/api/v1/promotions/quote') {
        return Response.json(
          {
            error: {
              code: 'PROMOTION_EXPIRED',
              message: 'Mã khuyến mãi đã hết hạn sử dụng.',
            },
          },
          { status: 422 },
        );
      }
      return original(input, init);
    });

    try {
      renderPurchaseModal();
      const user = userEvent.setup();
      await user.type(screen.getByLabelText('Mã khuyến mãi'), 'OLD2025');
      await user.click(screen.getByRole('button', { name: 'Áp dụng' }));

      expect(await screen.findByText('Mã khuyến mãi đã hết hạn sử dụng.')).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('shows public promotions block on product detail page when available and hides when empty', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let publicPromos: Record<string, unknown>[] = [
      {
        code: 'SUMMER10',
        name: 'Ưu đãi mùa hè',
        description: 'Áp dụng cho khách hàng đăng ký gói 10 thiết bị.',
        discountType: 'PERCENT',
        discountValue: 10,
        maxDiscountVnd: 150_000,
        minOrderVnd: 500_000,
        planId: 'securedesk-10',
        appliesTo: 'NEW_PURCHASE',
        endsAt: '2026-12-31T00:00:00.000Z',
      },
    ];

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = pathnameOf(input);
      if (path === '/api/v1/products/securedesk') {
        return Response.json({
          id: 'prod-securedesk',
          slug: 'securedesk',
          name: 'SecureDesk Pro',
          summary: 'Bảo vệ phần mềm desktop.',
          plans: [
            {
              id: 'securedesk-10',
              name: '10 thiết bị',
              priceVnd: 1_266_500,
              maxActiveDevices: 10,
              durationMonths: 12,
            },
          ],
        });
      }
      if (path === '/api/v1/products/prod-securedesk/promotions') {
        return Response.json(publicPromos);
      }
      return original(input, init);
    });

    try {
      const first = render(<App initialEntries={['/products/securedesk']} />);
      expect(await screen.findByRole('heading', { name: 'Ưu đãi đang có' })).toBeTruthy();
      expect(screen.getByText('SUMMER10')).toBeTruthy();
      expect(
        screen.getByText('Áp dụng cho khách hàng đăng ký gói 10 thiết bị.'),
      ).toBeTruthy();
      expect(screen.getByText(/Đơn tối thiểu 500\.000/)).toBeTruthy();
      expect(screen.getByText('Áp dụng cho gói: 10 thiết bị')).toBeTruthy();
      expect(
        screen.getByRole('button', { name: 'Sao chép mã khuyến mãi: SUMMER10' }),
      ).toBeTruthy();
      first.unmount();

      // When API returns empty list, the section is not rendered at all
      publicPromos = [];
      render(<App initialEntries={['/products/securedesk']} />);
      expect(await screen.findByRole('heading', { name: 'SecureDesk Pro' })).toBeTruthy();
      await waitFor(() =>
        expect(screen.queryByRole('heading', { name: 'Ưu đãi đang có' })).toBeNull(),
      );
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });
});
