import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { BuyerHomeScreen } from '../../../EmuKey/frontend/src/presentation/screens/BuyerHomeScreen';
import * as licenseQueries from '../../../EmuKey/frontend/src/application/licenses/licenseQueries';
import * as orderQueries from '../../../EmuKey/frontend/src/application/orders/orderQueries';

vi.mock('../../../EmuKey/frontend/src/application/licenses/licenseQueries', async (importOriginal) => {
  const actual = await importOriginal<typeof licenseQueries>();
  return {
    ...actual,
    useLicenses: vi.fn(),
  };
});

vi.mock('../../../EmuKey/frontend/src/application/orders/orderQueries', async (importOriginal) => {
  const actual = await importOriginal<typeof orderQueries>();
  return {
    ...actual,
    useOrders: vi.fn(),
  };
});

afterEach(cleanup);

function renderWithClient(ui: React.ReactElement, initialEntries = ['/buyer']) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={initialEntries}>
        <Routes>
          <Route path="/buyer" element={ui} />
          <Route path="/buyer/licenses" element={<div data-testid="licenses-page" />} />
          <Route path="/help" element={<div data-testid="help-page" />} />
          <Route path="/verify" element={<div data-testid="verify-page" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Customer Dashboard (BuyerHomeScreen)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(orderQueries.useOrders).mockReturnValue({
      data: [{
        id: 'order-1',
        orderNumber: 'ORD-2026-0001',
        productNameSnapshot: 'SecureDesk Starter',
        planNameSnapshot: 'Gói Khởi đầu',
        priceVndSnapshot: 290_000,
        orderStatus: 'PAYMENT_ACCEPTED',
        createdAt: '2026-11-20T08:00:00.000Z',
      }] as never[],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);
  });

  it('renders 0 for empty licenses and shows empty state for new buyer', () => {
    vi.mocked(licenseQueries.useLicenses).mockReturnValue({
      data: [],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);

    renderWithClient(<BuyerHomeScreen />);

    expect(screen.getByRole('heading', { name: 'Tổng quan tài khoản' })).toBeTruthy();
    expect(screen.getByText('Bản quyền đang hoạt động')).toBeTruthy();
    expect(screen.getByText('Thiết bị đang sử dụng')).toBeTruthy();
    expect(screen.getByText('Sắp hết hạn trong 30 ngày')).toBeTruthy();

    // New buyer empty state in expiring licenses block
    expect(screen.getByRole('heading', { name: 'Bản quyền sắp hết hạn' })).toBeTruthy();
    expect(screen.getByText('Bạn chưa có bản quyền nào.')).toBeTruthy();
    expect(screen.queryByText('Cần chú ý')).toBeNull();
  });

  it('renders expiring licenses sorted by expiry and max 3 recent orders sorted by createdAt', () => {
    const exp10 = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
    const exp5 = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
    const exp20 = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();
    const exp25 = new Date(Date.now() + 25 * 24 * 60 * 60 * 1000).toISOString();
    const farFutureExpiry = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();

    vi.mocked(orderQueries.useOrders).mockReturnValue({
      data: [
        { id: 'ord-old', orderNumber: 'ORD-OLD', productNameSnapshot: 'Old App', priceVndSnapshot: 100_000, orderStatus: 'PAYMENT_ACCEPTED', createdAt: '2026-10-01T00:00:00.000Z' },
        { id: 'ord-mid', orderNumber: 'ORD-MID', productNameSnapshot: 'Mid App', priceVndSnapshot: 200_000, orderStatus: 'WAITING_PAYMENT', createdAt: '2026-11-15T00:00:00.000Z' },
        { id: 'ord-new', orderNumber: 'ORD-NEW', productNameSnapshot: 'New App', priceVndSnapshot: 300_000, orderStatus: 'PAYMENT_ACCEPTED', createdAt: '2026-11-28T00:00:00.000Z' },
        { id: 'ord-top', orderNumber: 'ORD-TOP', productNameSnapshot: 'Top App', priceVndSnapshot: 400_000, orderStatus: 'PAYMENT_ACCEPTED', createdAt: '2026-11-30T00:00:00.000Z' },
      ] as never[],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);

    vi.mocked(licenseQueries.useLicenses).mockReturnValue({
      data: [
        { id: 'lic-10', productName: 'App 10d', plan: { name: 'Pro' }, status: 'ACTIVE', expiresAt: exp10, activeDeviceCount: 3 },
        { id: 'lic-5', productName: 'App 5d', plan: { name: 'Starter' }, status: 'ACTIVE', expiresAt: exp5, activeDeviceCount: 2 },
        { id: 'lic-20', productName: 'App 20d', plan: { name: 'Team' }, status: 'ACTIVE', expiresAt: exp20, activeDeviceCount: 1 },
        { id: 'lic-25', productName: 'App 25d', plan: { name: 'Plus' }, status: 'ACTIVE', expiresAt: exp25, activeDeviceCount: 1 },
        { id: 'lic-far', productName: 'App Far', plan: { name: 'Corp' }, status: 'ACTIVE', expiresAt: farFutureExpiry, activeDeviceCount: 1 },
        { id: 'lic-revoked', productName: 'App Revoked', plan: { name: 'Corp' }, status: 'REVOKED', expiresAt: exp5, activeDeviceCount: 5 },
      ] as never[],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);

    renderWithClient(<BuyerHomeScreen />);

    expect(screen.getByLabelText(/Bản quyền đang hoạt động: 5/)).toBeTruthy();
    expect(screen.getByLabelText(/Thiết bị đang sử dụng: 8/)).toBeTruthy();
    expect(screen.getByLabelText(/Sắp hết hạn trong 30 ngày: 4/)).toBeTruthy();

    // Max 3 soonest expiring licenses (5d, 10d, 20d), not 25d
    expect(screen.getByText('App 5d')).toBeTruthy();
    expect(screen.getByText('App 10d')).toBeTruthy();
    expect(screen.getByText('App 20d')).toBeTruthy();
    expect(screen.queryByText('App 25d')).toBeNull();

    // Deep link uses license.id
    const detailLinks = screen.getAllByRole('link', { name: 'Xem chi tiết' });
    expect(detailLinks[0]?.getAttribute('href')).toBe('/buyer/licenses?licenseId=lic-5');

    // Max 3 newest orders (TOP, NEW, MID), not OLD
    expect(screen.getByText('ORD-TOP')).toBeTruthy();
    expect(screen.getByText('ORD-NEW')).toBeTruthy();
    expect(screen.getByText('ORD-MID')).toBeTruthy();
    expect(screen.queryByText('ORD-OLD')).toBeNull();

    const orderLinks = screen.getAllByRole('link', { name: 'Chi tiết' });
    expect(orderLinks[0]?.getAttribute('href')).toBe('/buyer/orders?orderId=ord-top');

    // Clicking KPI 1 navigates to licenses
    fireEvent.click(screen.getByLabelText(/Bản quyền đang hoạt động: 5/));
    expect(screen.getByTestId('licenses-page')).toBeTruthy();
  });

  it('navigates to help and verify from the shortcut cards', () => {
    vi.mocked(licenseQueries.useLicenses).mockReturnValue({
      data: [],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);

    renderWithClient(<BuyerHomeScreen />);

    // Check shortcuts exist
    expect(screen.getByRole('heading', { name: 'Quản lý bản quyền' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Đọc hướng dẫn' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Xác minh' })).toBeTruthy();

    // Click Read Guide shortcut
    fireEvent.click(screen.getByLabelText('Đọc hướng dẫn: Cài đặt và sử dụng'));
    expect(screen.getByTestId('help-page')).toBeTruthy();
  });

  it('keeps orders visible when licenses fail and retries the failed query independently', () => {
    const refetchLicenses = vi.fn();
    vi.mocked(licenseQueries.useLicenses).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: refetchLicenses,
    } as never);

    renderWithClient(<BuyerHomeScreen />);

    expect(screen.getByText('Không thể tải danh sách bản quyền.')).toBeTruthy();
    expect(screen.getByText('ORD-2026-0001')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(refetchLicenses).toHaveBeenCalledTimes(1);
  });

  it('shows unverified device helper text when activeDevices is null', () => {
    const farFutureExpiry = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
    vi.mocked(licenseQueries.useLicenses).mockReturnValue({
      data: [{
        id: 'lic-handoff',
        productName: 'Classroom Hub Business',
        plan: { name: 'Doanh nghiệp' },
        status: 'ACTIVE',
        fulfillmentMode: 'PROVIDER_HANDOFF',
        expiresAt: farFutureExpiry,
        activeDeviceCount: 0,
      }] as never[],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);

    renderWithClient(<BuyerHomeScreen />);

    expect(screen.getByText('Số thiết bị do bên bán quản lý chưa được xác minh.')).toBeTruthy();
    expect(screen.getByText('Không có bản quyền sắp hết hạn trong 30 ngày tới.')).toBeTruthy();
  });
});
