import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '../../../EmuKey/frontend/src/application/auth/authContext';
import { CustomerLayout } from '../../../EmuKey/frontend/src/presentation/components/CustomerLayout';
import { CodeValue, CopyableId, useDebouncedValue } from '../../../EmuKey/frontend/src/presentation/components/WorkspacePrimitives';
import { ForbiddenPage } from '../../../EmuKey/frontend/src/presentation/components/ForbiddenPage';

import { filterOrders } from '../../../EmuKey/frontend/src/application/workspace/workspaceSelectors';
import {
  buyerShell,
  providerShell,
  supportShell,
  systemShell,
  RoleShell,
} from '../../../EmuKey/frontend/src/presentation/components/RoleShell';

afterEach(cleanup);

describe('workspace foundation', () => {
  it('applies search after 300ms of inactivity and cancels the previous pending value', () => {
    function SearchValue({ value }: { value: string }) { return <output>{useDebouncedValue(value)}</output>; }
    vi.useFakeTimers();
    try {
      const view = render(<SearchValue value="initial" />);
      view.rerender(<SearchValue value="first" />);
      act(() => vi.advanceTimersByTime(299));
      expect(screen.getByText('initial')).toBeTruthy();
      view.rerender(<SearchValue value="latest" />);
      act(() => vi.advanceTimersByTime(299));
      expect(screen.getByText('initial')).toBeTruthy();
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByText('latest')).toBeTruthy();
    } finally { cleanup(); vi.useRealTimers(); }
  });

  it('copies the complete ID inline on click and reports browser clipboard failures with manual fallback', async () => {
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    let copied = '';
    try {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { copied = value; } } });
      render(<CopyableId value="COMPLETE-ORDER-ID-0123456789" />);
      const trigger = screen.getByRole('button', { name: 'Nhấn để sao chép ID: COMPLETE-ORDER-ID-0123456789' });
      trigger.focus();
      expect(document.activeElement).toBe(trigger);
      fireEvent.click(trigger);
      expect(await screen.findByText('Đã sao chép')).toBeTruthy();
      expect(copied).toBe('COMPLETE-ORDER-ID-0123456789');
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } });
      fireEvent.click(trigger);
      expect(await screen.findByText('Không thể sao chép. Vui lòng sao chép mã thủ công.')).toBeTruthy();
      expect(screen.getByDisplayValue('COMPLETE-ORDER-ID-0123456789')).toBeTruthy();
    } finally {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('links customer management back to shopping and keeps only the matching route active', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/buyer/orders/123/payment']}>
          <Routes>
            <Route path="/buyer" element={<CustomerLayout />}>
              <Route path="orders/:id/payment" element={<p>Payment</p>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('link', { name: 'Sản phẩm' }).getAttribute('href')).toBe('/buyer/products');
    expect(screen.getByRole('link', { name: 'Đơn hàng' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Tổng quan' }).getAttribute('aria-current')).toBeNull();
  });

  it('keeps Sản phẩm active on /buyer/checkout in CustomerLayout', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/buyer/checkout']}>
          <Routes>
            <Route path="/buyer" element={<CustomerLayout />}>
              <Route path="checkout" element={<p>Checkout</p>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('link', { name: 'Sản phẩm' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Tổng quan' }).getAttribute('aria-current')).toBeNull();
  });

  it.each([buyerShell, providerShell, supportShell, systemShell])('shows the signed-in account identity for $role', async (config) => {
    render(<QueryClientProvider client={new QueryClient()}><AuthProvider skipBootstrap initialUser={{ id: 'account', email: 'actual@example.test', displayName: 'Actual Account', role: config.role, status: 'ACTIVE' }}><MemoryRouter><RoleShell config={config} /></MemoryRouter></AuthProvider></QueryClientProvider>);
    expect(screen.getByText('Actual Account')).toBeTruthy();
    expect(document.querySelector('.role-label')).toBeNull();
    expect(screen.queryByText(/^(SYSTEM|SUPPORT|NGƯỜI MUA|NHÀ CUNG CẤP)$/)).toBeNull();
    const accountTrigger = screen.getByRole('button', { name: /Mở menu tài khoản/ });
    expect(accountTrigger.getAttribute('title')).toBe('Actual Account');
    fireEvent.click(accountTrigger);
    expect(await screen.findByText('actual@example.test')).toBeTruthy();
    expect(screen.getAllByText('Actual Account').length).toBeGreaterThanOrEqual(2);
  });

  it('does not display a demo identity without a signed-in account', () => {
    render(<MemoryRouter><RoleShell config={buyerShell} /></MemoryRouter>);
    expect(screen.queryByText(/@demo\.emukey\.vn|@securedesk\.vn/)).toBeNull();
  });

  it('filters orders without mutating the mock array', () => {
    const orders = [{ id: 'ORD-2026-0218', buyerReference: 'buyer', product: 'product', plan: 'plan', devices: 1, total: 1, status: 'awaiting-payment' as const, statusLabel: 'Chờ thanh toán' }];
    const before = [...orders];

    expect(
      filterOrders(orders, '0218', 'all').map((order) => order.id),
    ).toEqual(['ORD-2026-0218']);
    expect(orders).toEqual(before);
  });

  it('renders the active Customer navigation inside the shared role shell', () => {
    render(
      <MemoryRouter initialEntries={['/buyer/orders']}>
        <Routes>
          <Route element={<RoleShell config={buyerShell} />} path="/buyer">
            <Route element={<h1>Đơn hàng</h1>} path="orders" />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByText('EmuKey').className).toContain('brand-wordmark');
    expect(screen.getByRole('link', { name: 'Đơn hàng' }).className).toContain(
      'active',
    );
  });

  it('renders ForbiddenPage inside a main landmark with an h1 heading and recovery links', () => {
    render(<ForbiddenPage />);
    expect(screen.getByRole('main')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Không có quyền truy cập' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Về trang chủ' }).getAttribute('href')).toBe('/');
    expect(screen.getByRole('button', { name: 'Quay lại' })).toBeTruthy();
  });

  it('renders CodeValue with accessible copy control and preserves full value on click', async () => {
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    let copied = '';
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (value: string) => { copied = value; } },
      });
      render(<CodeValue value="EMUK-1234-5678-90AB-CDEF" />);
      const copyButton = screen.getByRole('button', { name: 'Sao chép mã: EMUK-1234-5678-90AB-CDEF' });
      fireEvent.click(copyButton);
      expect(await screen.findByText('Đã sao chép')).toBeTruthy();
      expect(copied).toBe('EMUK-1234-5678-90AB-CDEF');
    } finally {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});
