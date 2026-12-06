import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, MemoryRouter, RouterProvider, Route, Routes, useLocation } from 'react-router-dom';

import { App } from '../../../EmuKey/frontend/src/presentation/app/App';
import { AuthProvider } from '../../../EmuKey/frontend/src/application/auth/authContext';
import { AuthScreen } from '../../../EmuKey/frontend/src/presentation/screens/AuthScreen';
import { ProductDetailScreen } from '../../../EmuKey/frontend/src/presentation/screens/ProductDetailScreen';
import { PublicHelpScreen } from '../../../EmuKey/frontend/src/presentation/screens/PublicHelpScreen';

afterEach(cleanup);

describe('Emukey public web screens', () => {
  it('keeps the help search input synchronized with URL history', async () => {
    const router = createMemoryRouter([{ path: '/help', element: <PublicHelpScreen /> }], { initialEntries: ['/help?q=install'] });
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
    expect((screen.getByLabelText('Tìm tài liệu hướng dẫn') as HTMLInputElement).value).toBe('install');
    await act(() => router.navigate('/help?q=activate'));
    expect((screen.getByLabelText('Tìm tài liệu hướng dẫn') as HTMLInputElement).value).toBe('activate');
    await act(() => router.navigate(-1));
    expect((screen.getByLabelText('Tìm tài liệu hướng dẫn') as HTMLInputElement).value).toBe('install');
  });
  it.each([
    ['/buyer', 'Lối tắt'],
  ])('hides unfinished page content while initial data loads at %s', async (path, heading) => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(fetch).mockImplementation(async (input, init) => { await pending; return original(input, init); });
    try {
      render(<App initialEntries={[path]} />);
      expect(screen.queryByRole('heading', { name: heading })).toBeNull();
      expect(screen.getByRole('status', { name: 'Đang tải tổng quan tài khoản' })).toBeTruthy();
      await act(async () => { release(); });
      expect(await screen.findByRole('heading', { name: heading })).toBeTruthy();
      expect(screen.queryByRole('status', { name: 'Đang tải tổng quan tài khoản' })).toBeNull();
    } finally {
      cleanup();
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('keeps the System Admin heading visible and never reports zero work while queries are pending', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(fetch).mockImplementation(async (input, init) => { await pending; return original(input, init); });
    try {
      render(<App initialEntries={['/system/console']} />);
      expect(screen.getByRole('heading', { name: 'Tổng quan hệ thống' })).toBeTruthy();
      expect(screen.getByRole('status', { name: 'Đang tải tổng tài khoản' })).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'Sức khỏe hệ thống' })).toBeNull();
      const work = screen.getByRole('region', { name: 'Công việc cần xử lý' });
      expect(work.textContent).not.toMatch(/\b0\b/);
      expect(screen.queryByRole('alert')).toBeNull();
      await act(async () => { release(); });
      expect(await screen.findByText('Không có công việc đang chờ xử lý')).toBeTruthy();
    } finally { cleanup(); release(); vi.mocked(fetch).mockImplementation(original); }
  });

  it('keeps the provider heading and skeletons visible without showing zero while data loads', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(fetch).mockImplementation(async (input, init) => { await pending; return original(input, init); });
    try {
      render(<App initialEntries={['/provider']} />);
      expect(screen.getByRole('heading', { name: 'Tổng quan nhà cung cấp' })).toBeTruthy();
      const metrics = screen.getByRole('region', { name: 'Chỉ số hoạt động' });
      expect(metrics.querySelectorAll('.ant-skeleton').length).toBe(4);
      expect(metrics.textContent).not.toMatch(/\b0\b/);
      await act(async () => { release(); });
      await waitFor(() => expect(metrics.querySelector('.ant-skeleton')).toBeNull());
    } finally { cleanup(); release(); vi.mocked(fetch).mockImplementation(original); }
  });

  it.each([
    ['CUSTOMER', '/buyer/checkout?product=DEMO_CLASSROOM_PRO&planId=classroom-plan', '/buyer/checkout?product=DEMO_CLASSROOM_PRO&planId=classroom-plan'],
    ['CUSTOMER', '', '/'],
    ['CUSTOMER', 'https://example.com', '/'],
    ['CUSTOMER', '//example.com', '/'],
    ['PROVIDER_ADMIN', '/buyer/checkout?product=DEMO_CLASSROOM_PRO&planId=classroom-plan', '/provider'],
  ])('resumes an authenticated %s at the appropriate destination for redirect %s', async (role, redirect, expected) => {
    function Destination() {
      const location = useLocation();
      return <output aria-label="Destination">{location.pathname}{location.search}</output>;
    }
    render(
      <AuthProvider skipBootstrap initialUser={{ id: 'test-user', email: 'test@example.com', displayName: 'Test User', role, status: 'ACTIVE' }}>
        <MemoryRouter initialEntries={[`/auth?mode=login&redirect=${encodeURIComponent(redirect)}`]}>
          <Routes>
            <Route path="/auth" element={<AuthScreen />} />
            <Route path="*" element={<Destination />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>,
    );
    expect((await screen.findByLabelText('Destination')).textContent).toBe(expected);
  });

  it('removes inactive public product slides from keyboard interaction', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/products') && (!init?.method || init.method === 'GET')) {
        const response = await original(input, init);
        const products = await response.json() as Array<Record<string, unknown>>;
        return Response.json([...products, { ...products[0], slug: 'fourth-product', name: 'Fourth Product' }]);
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/']} />);
      await screen.findByRole('heading', { name: 'Sản phẩm đang phát hành' });
      const titles = Array.from(document.querySelectorAll('.public-home-carousel h3')).map((element) => element.textContent);
      expect(titles).toEqual(['CloudStudio AI', 'DataGuard SDK', 'Fourth Product', 'SecureDesk Pro']);
      const carousel = document.querySelector<HTMLElement>('.public-home-carousel');
      expect(carousel).toBeTruthy();
      const inactiveSlide = carousel?.querySelector<HTMLElement>('.public-home-page[aria-hidden="true"]');
      expect(inactiveSlide).toBeTruthy();
      expect(inactiveSlide?.hasAttribute('inert')).toBe(true);
      expect(inactiveSlide?.querySelector('a')).toBeTruthy();
    } finally {
      cleanup();
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('provides public guides without requiring login to read them', () => {
    render(<App initialEntries={['/help']} />);
    expect(screen.getByRole('heading', { name: 'Trung tâm hướng dẫn' })).toBeTruthy();
    expect(screen.getByPlaceholderText('Tìm tài liệu hướng dẫn...')).toBeTruthy();
    expect(screen.queryByText('Demo')).toBeNull();
  });

  it('prefills the reset token and confirms successful password reset', async () => {
    render(<App initialEntries={['/auth?mode=reset&token=reset-token-example']} />);
    expect(screen.getByLabelText('Mã đặt lại mật khẩu')).toHaveProperty('value', 'reset-token-example');
    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: 'SecurePassword@123' } });
    fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu mới'), { target: { value: 'SecurePassword@123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đặt lại mật khẩu' }));
    expect(await screen.findByText('Đã đặt lại mật khẩu')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Đăng nhập bằng mật khẩu mới' })).toBeTruthy();
  });
  it('keeps the AI assistant launcher available across routes', async () => {
    render(<App initialEntries={['/verify']} />);
    const launcher = screen.getByRole('button', { name: 'Mở trợ lý AI' });
    expect(launcher.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(launcher);
    expect(await screen.findByRole('dialog', { name: 'Trợ lý AI EmuKey' })).toBeTruthy();
  });

  it('offers customer registration and navigates to the catalog', async () => {
    render(<App initialEntries={['/auth']} />);
    expect(screen.getByRole('heading', { name: 'Quản lý bản quyền phần mềm đa Provider bằng Blockchain' })).toBeTruthy();
    expect(screen.getByText('Quản lý bản quyền đã mua')).toBeTruthy();
    expect(screen.getByText('Theo dõi đơn hàng và thanh toán')).toBeTruthy();
    expect(screen.getByText('Xác minh công khai trên Blockchain')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Đăng ký' })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Về trang chủ EmuKey' }));
    expect(await screen.findByText('SecureDesk Pro')).toBeTruthy();
  });

  it('keeps a license action token through customer login and opens License Hub', async () => {
    render(<App initialEntries={['/auth?mode=licensing-action&token=action-token-123']} />);

    expect(screen.getByRole('heading', { name: 'Xác nhận thao tác License' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'customer@example.com' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'Emu@1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập và tiếp tục' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Khôi phục mã bản quyền', { selector: '.ant-modal-title' })).toBeTruthy();
    expect(within(dialog).getByLabelText('Mật khẩu xác nhận khôi phục')).toBeTruthy();
    expect(within(dialog).queryByLabelText('Mã xác nhận khôi phục')).toBeNull();
  });

  it('rejects a weak password for login', async () => {
    render(<App initialEntries={['/auth']} />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'provider@example.com' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'emu@1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    expect(await screen.findByText('Mật khẩu phải có ít nhất 1 chữ hoa, 1 chữ thường, 1 số và 1 ký tự đặc biệt.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Đăng nhập', exact: true })).toBeTruthy();
  });

  it('registers a Customer account without sending a backup key', async () => {
    render(<App initialEntries={['/auth']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Đăng ký' }));
    fireEvent.change(screen.getByLabelText('Họ và tên'), { target: { value: 'Khách hàng mới' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'buyer@example.com' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'Emu@1234' } });
    fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu'), { target: { value: 'Emu@1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo tài khoản' }));
    expect(await screen.findByRole('heading', { name: 'Xác minh email' })).toBeTruthy();
    const registrationCall = vi.mocked(fetch).mock.calls.find(
      ([input, init]) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        return url.endsWith('/auth/register') && init?.method === 'POST';
      },
    );
    const body = registrationCall?.[1]?.body;
    if (typeof body !== 'string') throw new Error('Registration body missing');
    expect(JSON.parse(body)).toEqual({
      customerType: 'INDIVIDUAL',
      displayName: 'Khách hàng mới',
      email: 'buyer@example.com',
      password: 'Emu@1234',
    });
  });

  it('renders the public catalog API and filters by search text', async () => {
    render(<App initialEntries={['/products']} />);
    expect(await screen.findByText('SecureDesk Pro')).toBeTruthy();
    expect(await screen.findByText('CloudStudio AI')).toBeTruthy();
    expect(await screen.findByText('DataGuard SDK')).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Tìm sản phẩm' }), { target: { value: 'cloud' } });
    const results = within(screen.getByRole('region', { name: 'Danh sách sản phẩm' }));
    expect(results.getByText('CloudStudio AI')).toBeTruthy();
    await waitFor(() => expect(results.queryByText('DataGuard SDK')).toBeNull());
  });

  it('shows the generic forgot-password response for internal accounts', async () => {
    render(<App initialEntries={['/auth']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Quên mật khẩu?' }));
    expect(await screen.findByRole('heading', { name: 'Quên mật khẩu' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'unknown@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi hướng dẫn' }));
    expect(await screen.findByText('Nếu email hợp lệ, hướng dẫn đặt lại mật khẩu đã được gửi.')).toBeTruthy();
    expect(screen.queryByText('unknown@example.com')).toBeNull();
  });

  it('opens a product and renders published plan data', async () => {
    render(<App initialEntries={['/products/securedesk']} />);
    expect(await screen.findByRole('heading', { name: 'SecureDesk Pro' })).toBeTruthy();
    const artwork = screen.getByRole('img', { name: 'Minh họa SecureDesk Pro' });
    expect(artwork.tagName).toBe('IMG');
    expect(artwork.getAttribute('src')).toBe('https://picsum.photos/seed/emukey-securedesk/1200/800');
    expect(screen.getByRole('combobox', { name: 'Gói' })).toBeTruthy();
    expect(screen.getAllByText('10 thiết bị').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Mua ngay' })).toBeTruthy();
  });

  it('sends public guests to login with the selected published plan preserved', async () => {
    function Destination() {
      const location = useLocation();
      return <output aria-label="Destination">{location.pathname}{location.search}</output>;
    }
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AuthProvider skipBootstrap initialUser={null}>
          <MemoryRouter initialEntries={['/products/securedesk']}>
            <Routes>
              <Route path="/products/:slug" element={<ProductDetailScreen />} />
              <Route path="*" element={<Destination />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: 'SecureDesk Pro' });
    fireEvent.click(screen.getByRole('button', { name: 'Mua ngay' }));

    expect((await screen.findByLabelText('Destination')).textContent).toBe(
      '/auth?mode=login&redirect=%2Fbuyer%2Fcheckout%3Fproduct%3Dsecuredesk%26planId%3Dsecuredesk-10',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the shared purchase flow from product detail without creating an order on open', async () => {
    vi.mocked(fetch).mockClear();
    render(<App initialEntries={['/buyer/products/cloudstudio-ai']} />);
    await screen.findByRole('heading', { name: 'CloudStudio AI' });
    fireEvent.click(screen.getByRole('button', { name: 'Mua ngay' }));

    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Mua CloudStudio AI')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Tiếp tục' }) as HTMLButtonElement).disabled).toBe(false);
    expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return url.endsWith('/orders') && init?.method === 'POST';
    })).toHaveLength(0);
  });

  it('opens the shared purchase flow from the authenticated catalog without creating an order', async () => {
    vi.mocked(fetch).mockClear();
    render(<App initialEntries={['/buyer/products']} />);
    await screen.findByText('SecureDesk Pro');
    fireEvent.click(screen.getAllByRole('button', { name: 'Mua gói' })[0]!);

    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('radio', { name: /10 thiết bị/ })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /25 thiết bị/ })).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return url.endsWith('/orders') && init?.method === 'POST';
    })).toHaveLength(0);
  });

  it('compares published plans through the canonical comparison API', async () => {
    render(<App initialEntries={['/compare?ids=securedesk-10,securedesk-25']} />);

    expect(await screen.findByRole('heading', { name: 'So sánh gói bản quyền' })).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'Bảng so sánh gói' })).toBeTruthy();
    expect(screen.getByText('1.266.500 ₫')).toBeTruthy();
    expect(screen.getAllByText('25 thiết bị').length).toBeGreaterThan(0);
  });
});
