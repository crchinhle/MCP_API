import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../../../EmuKey/frontend/src/presentation/app/App';
import { orderStatusLabel } from '../../../EmuKey/frontend/src/application/orders/orderQueries';
import { OrderSummary } from '../../../EmuKey/frontend/src/presentation/components/OrderSummary';
import { writeCheckoutIntent } from '../../../EmuKey/frontend/src/application/orders/checkoutIntent';

afterEach(() => {
  cleanup();
  document.querySelectorAll('form[action="https://pay-sandbox.sepay.vn/v1/checkout/init"]').forEach((form) => form.remove());
});

describe('Customer commerce', () => {
  it('keeps the current order results until the 300ms search debounce finishes', async () => {
    render(<App initialEntries={['/buyer/orders']} />);
    const order = await screen.findByText('ORD-2026-0218');
    fireEvent.change(screen.getByLabelText('Tìm đơn hàng'), { target: { value: 'no matching order' } });
    expect(order.isConnected).toBe(true);
    await waitFor(() => expect(screen.queryByText('ORD-2026-0218')).toBeNull());
  });

  it('offers an inline copy control for the full displayed order number without opening the drawer', async () => {
    render(<App initialEntries={['/buyer/orders']} />);
    await screen.findByText('ORD-2026-0218');
    const copyTrigger = screen.getByRole('button', { name: /Nhấn để sao chép mã đơn: ORD-2026-0218/ });
    expect(copyTrigger).toBeTruthy();
    fireEvent.click(copyTrigger);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['/buyer/checkout', '/buyer/checkout?product='])('shows an empty checkout without a product selection at %s', async (path) => {
    vi.mocked(fetch).mockClear();
    render(<App initialEntries={[path]} />);
    expect(await screen.findByText('Chưa có sản phẩm nào được chọn để thanh toán')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Quay về danh mục' }).getAttribute('href')).toBe('/buyer/products');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('/products/'))).toBe(false);
    expect(vi.mocked(fetch).mock.calls.some(([input, init]) => String(input).endsWith('/orders') && init?.method === 'POST')).toBe(false);
  });

  it('resumes the current account checkout intent when the URL has no product', async () => {
    writeCheckoutIntent('test-user', { productSlug: 'securedesk', planId: 'securedesk-25', orderId: '00000000-0000-4000-8000-000000000501' });
    render(<App initialEntries={['/buyer/checkout']} />);
    expect(await screen.findByRole('region', { name: /Điều khoản dịch vụ/ })).toBeTruthy();
    expect(screen.queryByText('Chưa có sản phẩm nào được chọn để thanh toán')).toBeNull();
  });

  it('does not use another account checkout intent', async () => {
    writeCheckoutIntent('other-user', { productSlug: 'securedesk', planId: 'securedesk-25', orderId: '11111111-1111-4111-8111-111111111111' });
    render(<App initialEntries={['/buyer/checkout']} />);
    expect(await screen.findByText('Chưa có sản phẩm nào được chọn để thanh toán')).toBeTruthy();
  });

  it('prioritizes an explicit URL product over the stored checkout intent', async () => {
    writeCheckoutIntent('test-user', { productSlug: 'missing-product', planId: 'old-plan', orderId: 'old-order' });
    render(<App initialEntries={['/buyer/checkout?product=securedesk&planId=securedesk-25']} />);
    expect(await screen.findByRole('button', { name: 'Tiếp tục' })).toBeTruthy();
    expect(screen.queryByText('Sản phẩm chưa sẵn sàng')).toBeNull();
  });

  it('never falls back to another support conversation when the requested conversation is missing', async () => {
    render(<App initialEntries={['/buyer/support?conversation=missing-conversation']} />);
    expect(await screen.findByText('Không tìm thấy hội thoại được yêu cầu.')).toBeTruthy();
    expect(screen.queryByLabelText('Tin nhắn hỗ trợ')).toBeNull();
  });

  it('loads the requested conversation even when it is not first', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const pathname = new URL(String(input), 'http://localhost').pathname;
      if (pathname.endsWith('/conversations')) return Response.json([
        { id: 'first', title: 'Other conversation', status: 'AI_ACTIVE', contextType: 'GENERAL' },
        { id: 'requested', title: 'Requested order', status: 'AI_ACTIVE', contextType: 'ORDER' },
      ]);
      if (pathname.endsWith('/conversations/requested/messages')) return Response.json([{ id: 'message', content: 'Correct order reply', senderType: 'SUPPORT', serverSequence: 1 }]);
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/support?conversation=requested']} />);
      expect(await screen.findByText('Correct order reply')).toBeTruthy();
      expect(vi.mocked(fetch).mock.calls.some(([input]) => new URL(String(input), 'http://localhost').pathname.endsWith('/conversations/first/messages'))).toBe(false);
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it('offers resuming the existing checkout after an unsuccessful redirect', { timeout: 30_000 }, async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => String(input).endsWith('/payment-retry')
      ? Response.json({ allowed: false, canResume: true, reason: 'ATTEMPT_PENDING' }) : original(input, init));
    try {
      render(<App initialEntries={['/buyer/orders/11111111-1111-4111-8111-111111111111/payment?sepay=cancel']} />);
      expect(await screen.findByRole('button', { name: 'Tiếp tục phiên thanh toán' }, { timeout: 15_000 })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Thanh toán lại' })).toBeNull();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });
  it('retries loading the order history after a temporary failure', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (fail && new URL(url, 'http://localhost').pathname.endsWith('/api/v1/orders') && (!init?.method || init.method === 'GET')) {
        fail = false;
        return Response.json({ message: 'Unavailable' }, { status: 500 });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/orders']} />);
      expect(await screen.findByText('Máy chủ đang gặp sự cố. Vui lòng thử lại sau.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      expect(await screen.findByText('ORD-2026-0218')).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });
  it('retries loading order details after a temporary failure', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (fail && url.endsWith('/orders/00000000-0000-4000-8000-000000000501') && (!init?.method || init.method === 'GET')) {
        fail = false;
        return Response.json({ message: 'Unavailable' }, { status: 500 });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/orders']} />);
      fireEvent.click(await screen.findByRole('button', { name: /Chi tiết/ }));
      expect(await screen.findByText('Máy chủ đang gặp sự cố. Vui lòng thử lại sau.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      expect(await screen.findByText('Thông tin chi tiết gói')).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('shows a retryable error without placeholder metrics when initial home data fails', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (fail && url.endsWith('/orders') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({ message: 'Unavailable' }), { status: 500 });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer']} />);
      expect(await screen.findByText('Không thể tải đơn hàng gần đây.')).toBeTruthy();
      expect(screen.getByRole('region', { name: 'Tóm tắt tài khoản' })).toBeTruthy();
      fail = false;
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      expect(await screen.findByText('ORD-2026-0218')).toBeTruthy();
    } finally {
      cleanup();
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('shows excluded documented benefits and keeps unknown entitlement keys private', () => {
    render(<OrderSummary order={{ total: 100000, entitlements: { desktop: false, quota: 0, limits: { seats: 2 } } }} />);
    expect(screen.getByText(/Ứng dụng máy tính: Không/)).toBeTruthy();
    expect(screen.queryByText(/quota: 0/)).toBeNull();
    expect(screen.queryByText(/limits: \{"seats":2\}/)).toBeNull();
  });
  it('reuses the order idempotency key when retrying a lost response', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const keys: (string | null)[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/orders') && init?.method === 'POST') {
        keys.push(new Headers(init.headers).get('Idempotency-Key'));
        if (keys.length === 1) throw new TypeError('Response lost');
      }
      return original(input, init);
    });
try {
      render(<App initialEntries={['/buyer/checkout?product=securedesk&planId=securedesk-25']} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Tiếp tục' }));
      await screen.findByRole('alert');
      fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));
      await screen.findByRole('region', { name: /Điều khoản dịch vụ/ });
      expect(keys).toHaveLength(2);
      expect(keys[0]).toBeTruthy();
      expect(keys[1]).toBe(keys[0]);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });
  it('labels cancelled and expired orders separately from terms acceptance', () => {
    expect(orderStatusLabel({ orderStatus: 'CANCELLED' })).toBe('Đã hủy');
    expect(orderStatusLabel({ orderStatus: 'EXPIRED' })).toBe('Đã hết hạn');
    expect(orderStatusLabel({ orderStatus: 'WAITING_SERVICE_TERMS_ACCEPTANCE' })).toBe('Chờ đồng ý điều khoản');
  });
  it('renders the authenticated Customer home from real API arrays', async () => {
    render(<App initialEntries={['/buyer']} />);

    expect(await screen.findByRole('region', { name: 'Tóm tắt tài khoản' })).toBeTruthy();
    expect(screen.getByLabelText(/Bản quyền đang hoạt động:/)).toBeTruthy();
    expect(screen.getByText('Thiết bị đang sử dụng')).toBeTruthy();
    expect(screen.getByText('Sắp hết hạn trong 30 ngày')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Lối tắt' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Quản lý bản quyền: Xem và gia hạn' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xác minh: Kiểm tra bản quyền' })).toBeTruthy();
  });

  it('reopens the checkout modal after closing it without creating another order', async () => {
    vi.mocked(fetch).mockClear();
    render(<App initialEntries={['/buyer/checkout?product=securedesk&planId=securedesk-25']} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Đóng' }));
    const resume = await screen.findByRole('button', { name: 'Tiếp tục mua' });
    fireEvent.click(resume);
    await waitFor(() => expect(screen.getByRole('dialog').className).not.toContain('ant-zoom-leave'));
    expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return url.endsWith('/orders') && init?.method === 'POST';
    })).toHaveLength(0);
  });

  it('does not offer checkout for an already paid resumed order', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/orders/00000000-0000-4000-8000-000000000501')) {
        return Response.json({ ...await (await original(input, init)).json(), orderStatus: 'PAYMENT_ACCEPTED' });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/checkout?product=securedesk&orderId=00000000-0000-4000-8000-000000000501']} />);
      expect(await screen.findByText(/Đơn hàng này đã được thanh toán/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Thanh toán qua SePay' })).toBeNull();
      expect(vi.mocked(fetch).mock.calls.some(([input]) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        return url.endsWith('/checkout');
      })).toBe(false);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('creates the server snapshot only after explicit intent and asks for Terms acceptance', async () => {
    vi.mocked(fetch).mockClear();
    render(<App initialEntries={['/buyer/checkout?product=securedesk&planId=securedesk-25']} />);

    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByText(/Đơn hàng chỉ được tạo sau khi bạn xác nhận cấu hình/i)).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return url.endsWith('/orders') && init?.method === 'POST';
    })).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    expect(await screen.findByRole('region', { name: /Điều khoản dịch vụ/ })).toBeTruthy();
    expect(screen.getByText(/platform Service Terms/i)).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: /đồng ý với đúng phiên bản điều khoản/i })).toBeTruthy();
  });

  it('creates an order after explicit intent and Terms acceptance and opens payment', async () => {
    vi.mocked(fetch).mockClear();
    render(<App initialEntries={['/buyer/checkout?product=securedesk&planId=securedesk-25']} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Tiếp tục' }));
    fireEvent.click(
      await screen.findByRole('checkbox', {
        name: /đồng ý với đúng phiên bản điều khoản/i,
      }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Tiếp tục thanh toán' }),
    );

    expect(await screen.findByRole('dialog')).toBeTruthy();
    const acceptance = vi.mocked(fetch).mock.calls.find(([input]) => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).endsWith('/accept-service-terms'));
    expect(JSON.parse(typeof acceptance?.[1]?.body === 'string' ? acceptance[1].body : '{}')).toEqual({ accepted: true, version: 'v1', hash: 'a'.repeat(64) });
  });

  it('retries loading a payment order after the initial request fails', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (fail && url.endsWith('/orders/11111111-1111-4111-8111-111111111111') && (!init?.method || init.method === 'GET')) {
        fail = false;
        return Response.json({ message: 'Unavailable' }, { status: 500 });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/orders/11111111-1111-4111-8111-111111111111/payment']} />);
      expect(await screen.findByRole('alert')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      expect(await screen.findByRole('heading', { name: 'Thanh toán đơn hàng' })).toBeTruthy();
      expect(await screen.findByRole('button', { name: 'Thanh toán qua SePay' })).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('submits the signed SePay POST after one explicit payment action', async () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, 'requestSubmit').mockImplementation(() => undefined);
    try {
      render(
        <App
          initialEntries={[
            '/buyer/orders/11111111-1111-4111-8111-111111111111/payment',
          ]}
        />,
      );

      expect(await screen.findByRole('button', { name: 'Thanh toán qua SePay' })).toBeTruthy();
      expect(screen.queryByTestId('sepay-checkout-form')).toBeNull();
      await waitFor(() => expect((screen.getByRole('button', { name: 'Thanh toán qua SePay' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByRole('button', { name: 'Thanh toán qua SePay' }));
      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
      const form = document.querySelector<HTMLFormElement>('form[action="https://pay-sandbox.sepay.vn/v1/checkout/init"]');
      expect(form?.method).toBe('post');
      expect(form?.querySelector<HTMLInputElement>('input[name="signature"]')?.value).toBe('sandbox-signature');
      expect(screen.queryByRole('button', { name: 'Tạo yêu cầu thanh toán' })).toBeNull();
      form?.remove();
    } finally {
      submit.mockRestore();
    }
  });

  it.each(['sandbox', 'production'])('shows %s QR in the checkout page and waits for backend confirmation', async mode => {
    const order = '11111111-1111-4111-8111-111111111111';
    const attemptId = '11111111-1111-4111-8111-111111111112';
    const checkoutRef = mode === 'sandbox' ? 'ET00000001' : 'EMU0123456789ABCDEF';
    const original = vi.mocked(fetch).getMockImplementation()!;
    const submit = vi.spyOn(HTMLFormElement.prototype, 'requestSubmit').mockImplementation(() => undefined);
    const simulation = vi.fn();
    let paid = false;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/orders/${order}/checkout`)) {
        expect(new Headers(init?.headers).get('X-Checkout-Presentation')).toBe('web');
        return Response.json({ checkoutMethod: 'VIETQR', checkoutFields: {}, checkoutReference: checkoutRef,
          checkoutUrl: 'https://emukey.test/checkout', amountVnd: 1_000_000, attemptId,
          expiresAt: new Date(Date.now() + 600_000).toISOString(), expiresWithOrder: false,
          vietQr: { mode, canSimulate: mode === 'sandbox', ...(mode === 'production'
            ? { imageUrl: 'https://vietqr.app/img?test', accountNumber: '12345678', bank: 'ACB' } : {}) },
        });
      }
      if (url.endsWith(`/orders/${order}/payment-attempts/${attemptId}/simulate`)) {
        simulation(init?.method);
        return new Response(null, { status: 204 });
      }
      const response = await original(input, init);
      return paid && url.endsWith(`/orders/${order}`) && response.ok
        ? Response.json({ ...await response.json(), orderStatus: 'PAYMENT_ACCEPTED' }) : response;
    });
    try {
      render(<App initialEntries={[`/buyer/orders/${order}/payment`]} />);
      const start = await screen.findByRole('button', { name: 'Thanh toán qua SePay' });
      await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(start);
      expect(await screen.findByRole('img', { name: mode === 'sandbox' ? 'Mã QR thử nghiệm' : 'Mã VietQR chuyển khoản cho đơn hàng' })).toBeTruthy();
      expect(screen.getByText(checkoutRef)).toBeTruthy();
      expect(submit).not.toHaveBeenCalled();
      if (mode === 'sandbox') {
        const button = screen.getByRole('button', { name: 'Giả lập thanh toán' });
        fireEvent.click(button);
        expect(await screen.findByText('Đang chờ xác nhận giao dịch giả lập từ SePay.')).toBeTruthy();
        expect(simulation).toHaveBeenCalledExactlyOnceWith('POST');
        expect((button as HTMLButtonElement).disabled).toBe(true);
      } else {
        expect(screen.queryByRole('button', { name: 'Giả lập thanh toán' })).toBeNull();
      }
      paid = true;
      fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra lại trạng thái' }));
      expect(await screen.findByRole('heading', { name: 'Thanh toán đã được xác nhận' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Giả lập thanh toán' })).toBeNull();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
      submit.mockRestore();
    }
  });

  it.each(['cancel', 'error'])('offers an explicit retry after server approval following SePay %s without auto checkout', { timeout: 30_000 }, async (status) => {
    vi.mocked(fetch).mockClear();
    render(<App initialEntries={['/buyer/orders/11111111-1111-4111-8111-111111111111/payment?sepay=' + status]} />);
    expect(await screen.findByRole('button', { name: 'Thanh toán lại' }, { timeout: 15_000 })).toBeTruthy();
    expect(screen.queryByText('Đang xác nhận thanh toán')).toBeNull();
    expect(vi.mocked(fetch).mock.calls.filter(([input]) => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).endsWith('/checkout'))).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Thanh toán lại' }));
    expect(await screen.findByRole('button', { name: 'Thanh toán qua SePay' }, { timeout: 15_000 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thanh toán qua SePay' }));
    await waitFor(() => expect(document.querySelector('form[action="https://pay-sandbox.sepay.vn/v1/checkout/init"]')).toBeTruthy(), { timeout: 15_000 });
  });

  it.each(['ATTEMPT_PENDING', 'PAYMENT_REVIEW', 'error'])('blocks spoofed retry redirects when verification returns %s', async (reason) => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockClear();
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith('/payment-retry')) return reason === 'error'
        ? Response.json({ message: 'Unavailable' }, { status: 500 })
        : Response.json({ allowed: false, reason });
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/orders/11111111-1111-4111-8111-111111111111/payment?sepay=error']} />);
      await screen.findByText(reason === 'error' ? 'Chưa thể xác minh an toàn trạng thái thanh toán.' : reason === 'ATTEMPT_PENDING' ? 'Yêu cầu thanh toán trước đang chờ xác nhận hoặc đối soát.' : 'Giao dịch cần được kiểm tra trước khi thanh toán tiếp.');
      expect(screen.queryByRole('button', { name: 'Thanh toán lại' })).toBeNull();
      expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith('/checkout'))).toBe(false);
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it('refreshes retry eligibility with the status refresh action', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let allowed = false;
    vi.mocked(fetch).mockImplementation(async (input, init) => String(input).endsWith('/payment-retry')
      ? Response.json({ allowed, reason: allowed ? 'READY' : 'ATTEMPT_PENDING' })
      : original(input, init));
    try {
      render(<App initialEntries={['/buyer/orders/11111111-1111-4111-8111-111111111111/payment?sepay=cancel']} />);
      await screen.findByText('Yêu cầu thanh toán trước đang chờ xác nhận hoặc đối soát.');
      allowed = true;
      fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra lại trạng thái' }));
      expect(await screen.findByRole('button', { name: 'Thanh toán lại' })).toBeTruthy();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it('continues from accepted payment to trusted license without retrieving a key automatically', async () => {
    render(
      <App
        initialEntries={[
          '/buyer/orders/00000000-0000-4000-8000-000000000502/payment',
        ]}
      />,
    );

    expect(await screen.findByRole('heading', { name: 'Bản quyền đã sẵn sàng' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nhận mã bản quyền' })).toBeTruthy();
    expect(screen.queryByText('0x' + '12'.repeat(32))).toBeNull();
    expect(
      vi.mocked(fetch).mock.calls.filter(([input, init]) =>
        (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).includes('/activation-key/retrieve') &&
        init?.method === 'POST',
      ),
    ).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Nhận mã bản quyền' }));
    expect(await screen.findByLabelText('Mã bản quyền')).toBeTruthy();
    const keyInput = screen.getByLabelText('Mã bản quyền') as HTMLInputElement;
    expect(keyInput.value).toBe('0x' + '12'.repeat(32));
    const keyDialog = keyInput.closest('.ant-modal');
    expect(keyDialog).toBeTruthy();
    fireEvent.click((keyDialog as HTMLElement).querySelector('button.ant-btn-primary')!);
    await waitFor(() => expect(screen.queryByLabelText('Mã bản quyền')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Xem mã bản quyền' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Chi tiết đơn hàng', level: 1 })).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.some(([input, init]) => String(input).endsWith('/activation-key/ack') && init?.method === 'POST')).toBe(true);
  });

  it('opens /buyer/orders/:id with order timeline, terms acceptance, and cancel modal from the orders list', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let currentStatus = 'WAITING_SERVICE_TERMS_ACCEPTANCE';
    let termsAcceptedAt: string | null = null;
    const orderId = '00000000-0000-4000-8000-000000000599';
    const makeOrder = () => ({
      id: orderId,
      orderNumber: 'ORD-2026-TERMS',
      planId: 'securedesk-25',
      planNameSnapshot: 'Business',
      planVersionSnapshot: 2,
      productNameSnapshot: 'SecureDesk Pro',
      providerNameSnapshot: 'Emukey Software',
      durationMonthsSnapshot: 12,
      maxActiveDevicesSnapshot: 5,
      entitlementsSnapshot: { desktop: true },
      orderType: 'NEW_PURCHASE',
      orderStatus: currentStatus,
      serviceTermsAcceptedAt: termsAcceptedAt,
      priceVndSnapshot: 2_082_500,
      paymentDueAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      createdAt: '2026-09-30T00:00:00.000Z',
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method?.toUpperCase() ?? 'GET';
      const pathname = new URL(url, 'http://localhost').pathname;
      if (pathname.endsWith('/orders') && method === 'GET') return Response.json([makeOrder()]);
      if (url.endsWith(`/orders/${orderId}`) && method === 'GET') return Response.json(makeOrder());
      if (url.endsWith(`/orders/${orderId}/accept-service-terms`) && method === 'POST') {
        currentStatus = 'WAITING_PAYMENT';
        termsAcceptedAt = '2026-09-30T00:05:00.000Z';
        return Response.json(makeOrder());
      }
      if (url.endsWith(`/orders/${orderId}/cancel`) && method === 'POST') {
        currentStatus = 'CANCELLED';
        return Response.json(makeOrder());
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/orders']} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Xem chi tiết' }));

      expect(await screen.findByRole('heading', { name: 'Chi tiết đơn hàng', level: 1 })).toBeTruthy();
      expect(await screen.findByRole('list', { name: 'Tiến trình đơn hàng' })).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByRole('heading', { name: 'Thông tin chi tiết gói' })).toBeTruthy();

      const confirmTermsBtn = await screen.findByRole<HTMLButtonElement>('button', { name: 'Đồng ý và tiếp tục thanh toán' });
      expect(confirmTermsBtn.disabled).toBe(true);
      fireEvent.click(screen.getByRole('checkbox', { name: /đồng ý với đúng phiên bản điều khoản/ }));
      await waitFor(() => expect(confirmTermsBtn.disabled).toBe(false));
      fireEvent.click(confirmTermsBtn);

      expect(await screen.findByRole('button', { name: 'Thanh toán qua SePay' })).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Hủy đơn' }));
      const modal = await screen.findByRole('dialog');
      expect(modal.textContent).toContain('ORD-2026-TERMS');
      fireEvent.click(modal.querySelector('button.ant-btn-dangerous')!);

      expect(await screen.findByText('Đơn hàng đã bị hủy')).toBeTruthy();
      expect(within(screen.getByRole('main')).queryByRole('button', { name: 'Hủy đơn' })).toBeNull();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it.each([200, 409, 503])('clears a slow cancellation overlay after HTTP %i and allows retry on error', async (status) => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const orderPath = '/orders/00000000-0000-4000-8000-000000000501';
    const firstCancellation = Promise.withResolvers<void>();
    const errorMessage = status === 503
      ? 'Máy chủ đang gặp sự cố. Vui lòng thử lại sau.'
      : 'Thao tác xung đột với trạng thái hiện tại.';
    let cancelled = false;
    let cancelAttempts = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith(`${orderPath}/cancel`) && init?.method === 'POST') {
        cancelAttempts++;
        if (cancelAttempts === 1) {
          await firstCancellation.promise;
          if (status !== 200) {
            const code = status === 503 ? 'ORDER_CANCELLATION_BUSY' : 'ORDER_NOT_CANCELLABLE';
            return Response.json({ error: { code, message: errorMessage } }, { status });
          }
        }
        cancelled = true;
        return original(input, init);
      }
      const response = await original(input, init);
      if (url.endsWith(orderPath)) {
        return Response.json({
          ...await response.json() as Record<string, unknown>,
          orderStatus: cancelled ? 'CANCELLED' : 'WAITING_SERVICE_TERMS_ACCEPTANCE',
        });
      }
      return response;
    });

    try {
      // jsdom does not finish CSS exit animations.
      render(
        <ConfigProvider theme={{ token: { motion: false } }}>
          <App initialEntries={[`/buyer${orderPath}`]} />
        </ConfigProvider>,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Hủy đơn' }));
      const confirmation = await screen.findByRole('dialog');
      expect(within(confirmation).getByText('Xác nhận hủy đơn hàng')).toBeTruthy();
      fireEvent.click(confirmation.querySelector('button.ant-btn-dangerous')!);

      const loadingDialog = (await screen.findByText('Đang xử lý yêu cầu')).closest('[role="dialog"]');
      expect(screen.getAllByRole('dialog')).toContain(loadingDialog);
      firstCancellation.resolve();

      if (status !== 200) {
        expect(await within(confirmation).findByText(errorMessage)).toBeTruthy();
        await waitFor(() => expect(screen.queryAllByRole('dialog')).not.toContain(loadingDialog));
        expect(cancelAttempts).toBe(1);
        fireEvent.click(within(confirmation).getByRole('button', { name: 'Thử lại' }));
      }

      expect(await screen.findByText('Đơn hàng đã bị hủy')).toBeTruthy();
      expect(screen.getAllByText('Đã hủy').length).toBeGreaterThan(0);
      await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
      expect(cancelAttempts).toBe(status === 200 ? 1 : 2);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('shows detailed blockchain progress and elapsed waiting time for a non-provider renewal without fabricating missing timestamps', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const renewalOrderId = '00000000-0000-4000-8000-000000000588';
    const targetLicenseId = '00000000-0000-4000-8000-000000000401';
    let includePaymentTimestamp = true;
    const paidAtIso = new Date(Date.now() - 8 * 60_000 - 10_000).toISOString();

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith(`/orders/${renewalOrderId}`)) {
        return Response.json({
          id: renewalOrderId,
          orderNumber: 'ORD-RENEW-CHAIN',
          planId: 'securedesk-25',
          planNameSnapshot: 'Business',
          planVersionSnapshot: 1,
          productNameSnapshot: 'SecureDesk Pro',
          providerNameSnapshot: 'Emukey Software',
          durationMonthsSnapshot: 12,
          maxActiveDevicesSnapshot: 3,
          entitlementsSnapshot: {},
          orderType: 'RENEWAL',
          orderStatus: 'PAYMENT_ACCEPTED',
          renewalStatus: 'SUBMITTED',
          renewalExpiresAt: '2028-09-08T00:00:00.000Z',
          targetLicenseId,
          serviceTermsAcceptedAt: '2026-09-30T00:00:00.000Z',
          priceVndSnapshot: 2_500_000,
          paymentDueAt: '2026-09-30T00:30:00.000Z',
          createdAt: '2026-09-30T00:00:00.000Z',
        });
      }
      if (url.endsWith('/payments/history')) {
        return Response.json(
          includePaymentTimestamp
            ? [
                {
                  transactionId: 'tx-renew',
                  providerEventId: 'evt-renew',
                  amountVnd: 2_500_000,
                  classification: 'MATCHED',
                  orderId: renewalOrderId,
                  receivedAt: paidAtIso,
                  providerOccurredAt: paidAtIso,
                  reviewStatus: null,
                },
              ]
            : [],
        );
      }
      return original(input, init);
    });

    try {
      render(<App initialEntries={[`/buyer/orders/${renewalOrderId}`]} />);
      expect(await screen.findByRole('heading', { name: 'Chi tiết đơn hàng', level: 1 })).toBeTruthy();
      const timeline = await screen.findByRole('list', { name: 'Tiến trình đơn hàng' });
      expect(screen.queryByRole('dialog')).toBeNull();

      expect(timeline.textContent).toContain('Ghi lên blockchain');
      expect(timeline.textContent).toContain('Đã gửi');
      expect(timeline.textContent).toContain('Xác nhận blockchain');
      expect(timeline.textContent).toContain('Đang xác nhận');
      expect(timeline.textContent).toContain('Cập nhật hạn dùng');
      expect(timeline.textContent).toContain('Chờ xác nhận blockchain');
      expect(await screen.findByText('Đang chờ 8 phút')).toBeTruthy();
      expect(screen.getByText('Ghi blockchain có thể mất vài phút; trang tự cập nhật.')).toBeTruthy();

      cleanup();
      includePaymentTimestamp = false;
      render(<App initialEntries={[`/buyer/orders/${renewalOrderId}`]} />);
      expect(await screen.findByText('Ghi blockchain có thể mất vài phút; trang tự cập nhật.')).toBeTruthy();
      expect(screen.queryByText(/Đang chờ \d+ phút/)).toBeNull();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('creates a renewal order without asking for or sending the license secret', async () => {
    vi.mocked(fetch).mockClear();
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const response = await original(input, init);
      if ((typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).endsWith('/orders/00000000-0000-4000-8000-000000000501') && !init?.method) {
        return Response.json({ ...await response.json() as Record<string, unknown>, orderStatus: 'WAITING_SERVICE_TERMS_ACCEPTANCE' });
      }
      return response;
    });
    try {
    render(
      <App
        initialEntries={[
          '/buyer/licenses/00000000-0000-4000-8000-000000000401/renew',
        ]}
      />,
    );

    const create = await screen.findByRole('button', { name: 'Tạo đơn gia hạn' });
    expect(screen.getByRole('heading', { name: 'Chi tiết đơn hàng' }).closest('section')?.textContent).toContain('2.500.000 ₫');
    fireEvent.click(create);

    expect(
      await screen.findByRole('heading', { name: 'Điều khoản gia hạn' }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Gia hạn bản quyền' })).toBeTruthy();
    const request = vi.mocked(fetch).mock.calls.find(([input, init]) => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).endsWith('/orders') && init?.method === 'POST');
    expect(request).toBeTruthy();
    expect(new Headers(request?.[1]?.headers).has('X-License-Key')).toBe(false);
    expect(screen.queryByLabelText('Mã bản quyền hiện tại')).toBeNull();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it.each(['WAITING_PAYMENT', 'PAYMENT_ACCEPTED'])('resumes an existing renewal in %s without creating another order', async (orderStatus) => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let creates = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (url.endsWith('/orders') && init?.method === 'POST') creates++;
      const response = await original(input, init);
      const pendingOrder = { id: '00000000-0000-4000-8000-000000000501', orderType: 'RENEWAL', orderStatus, priceVndSnapshot: 2_082_500, planNameSnapshot: 'Business', durationMonthsSnapshot: 12 };
      if (url.includes('/renewal-preview/')) return Response.json({ ...await response.json(), pendingOrder });
      if (url.endsWith('/orders/' + pendingOrder.id) && !init?.method) return Response.json({ ...await response.json(), ...pendingOrder });
      return response;
    });
    try {
      render(<App initialEntries={['/buyer/licenses/00000000-0000-4000-8000-000000000401/renew']} />);
      expect(await screen.findByRole('button', { name: orderStatus === 'WAITING_PAYMENT' ? 'Tiếp tục thanh toán' : 'Theo dõi gia hạn' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Tạo đơn gia hạn' })).toBeNull();
      expect(screen.getByRole('heading', { name: 'Chi tiết đơn hàng' }).closest('section')?.textContent).toContain('2.082.500 ₫');
      expect(creates).toBe(0);
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it('disables creating a renewal for an unavailable offer', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const response = await original(input, init);
      return (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).includes('/renewal-preview/') ? Response.json({ ...await response.json(), canRenew: false }) : response;
    });
    try {
      render(<App initialEntries={['/buyer/licenses/00000000-0000-4000-8000-000000000401/renew']} />);
      expect((await screen.findByRole<HTMLButtonElement>('button', { name: 'Tạo đơn gia hạn' })).disabled).toBe(true);
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });
});
