import { expect, test } from '@playwright/test';

const customer = {
  accessToken: 'purchase-modal-e2e',
  user: { id: 'purchase-customer', role: 'CUSTOMER', displayName: 'Buyer', email: 'buyer@example.test', status: 'ACTIVE' },
};

const product = {
  slug: 'securedesk',
  name: 'SecureDesk Pro',
  summary: 'Bảo vệ phần mềm desktop.',
  plans: [
    { id: 'plan-monthly', name: 'Gói tháng', priceVnd: 120000, maxActiveDevices: 2, durationMonths: 1, entitlements: { desktop: true } },
    { id: 'plan-yearly', name: 'Gói năm', priceVnd: 1200000, maxActiveDevices: 5, durationMonths: 12, entitlements: { desktop: true, prioritySupport: true } },
  ],
};

const order = {
  id: 'purchase-order',
  orderNumber: 'EMU-PURCHASE-TEST',
  orderStatus: 'WAITING_SERVICE_TERMS_ACCEPTANCE',
  orderType: 'NEW_PURCHASE',
  planId: 'plan-yearly',
  planNameSnapshot: 'Gói năm',
  productNameSnapshot: 'SecureDesk Pro',
  priceVndSnapshot: 1200000,
  billingCycleSnapshot: 'YEARLY',
  durationMonthsSnapshot: 12,
  maxActiveDevicesSnapshot: 5,
  entitlementsSnapshot: { desktop: true, prioritySupport: true },
  paymentDueAt: '2027-10-10T00:00:00.000Z',
  createdAt: '2026-10-10T00:00:00.000Z',
  currency: 'VND',
  customerUserId: customer.user.id,
  planCommitmentSnapshot: `0x${'ab'.repeat(32)}`,
  planVersionSnapshot: 1,
  productId: 'securedesk-product',
  providerNameSnapshot: 'EmuKey Provider',
  providerUserId: 'provider-user',
  serviceTermsVersionSnapshot: 'terms-v3',
  serviceTermsHashSnapshot: `0x${'cd'.repeat(32)}`,
};

const customOrder = { ...order, priceVndSnapshot: 240000, maxActiveDevicesSnapshot: 4, durationMonthsSnapshot: 3,
  purchaseSnapshot: { buyerName: 'Buyer', buyerEmail: 'buyer@example.test', basePriceVnd: 1200000, baseDeviceQuantity: 5, baseDurationMonths: 12,
    requestedDeviceQuantity: 4, requestedDurationMonths: 3 } };

for (const width of [320, 390, 768, 1024, 1440]) {
  test(`purchase modal keeps selection and actions usable at ${width}px`, async ({ page }) => {
    const order = { ...customOrder };
    let creates = 0;
    let termsAcceptances = 0;
    let checkoutPreparations = 0;
    let capturedCheckout: { method: string; body: string } | undefined;
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/api/v1/**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace('/api/v1', '');
      if (path === '/auth/refresh') return route.fulfill({ json: customer });
      if (path === '/products') return route.fulfill({ json: [product] });
      if (path === '/products/securedesk') return route.fulfill({ json: product });
      if (path === '/orders' && request.method() === 'POST') {
        creates++;
        expect(request.postDataJSON()).toEqual({ planId: 'plan-yearly', deviceQuantity: 4, durationMonths: 3 });
        return route.fulfill({ status: 201, json: order });
      }
      if (path === '/orders/purchase-order') return route.fulfill({ json: { ...order, ...(termsAcceptances ? { orderStatus: 'WAITING_PAYMENT', serviceTermsAcceptedAt: '2026-10-10T00:01:00Z' } : {}) } });
      if (path.endsWith('/payment-retry')) return route.fulfill({ json: { allowed: true, canResume: false, reason: 'READY' } });
      if (path === '/orders/purchase-order/service-terms') return route.fulfill({ json: {
        version: 'terms-v3', hash: order.serviceTermsHashSnapshot, content: 'Điều khoản của đơn hàng thử nghiệm.',
      } });
      if (path === '/orders/purchase-order/accept-service-terms' && request.method() === 'POST') {
        termsAcceptances++;
        expect(request.postDataJSON()).toEqual({ accepted: true, version: 'terms-v3', hash: order.serviceTermsHashSnapshot });
        return route.fulfill({ json: {
          ...order, orderStatus: 'WAITING_PAYMENT', serviceTermsAcceptedAt: '2026-10-10T00:01:00.000Z',
        } });
      }
      if (path === '/orders/purchase-order/checkout' && request.method() === 'POST') {
        checkoutPreparations++;
        return route.fulfill({ json: {
        amountVnd: order.priceVndSnapshot,
        attemptId: 'attempt-purchase-test',
        checkoutFields: { merchant: 'EM-TEST', order_amount: '240000', signature: 'signed-test-fields' },
        checkoutMethod: 'POST',
        checkoutReference: 'EMU-CHECKOUT-TEST',
        checkoutUrl: 'https://pay-sandbox.sepay.vn/v1/checkout/init',
        expiresAt: order.paymentDueAt,
        expiresWithOrder: true,
        } });
      }
      if (path === '/payments/history' || path === '/orders') return route.fulfill({ json: [] });
      return route.fulfill({ json: [] });
    });
    await page.route('https://pay-sandbox.sepay.vn/**', async (route) => {
      capturedCheckout = { method: route.request().method(), body: route.request().postData() ?? '' };
      await route.fulfill({ contentType: 'text/html', body: '<title>SePay test endpoint</title><h1>SePay POST received</h1>' });
    });

    await page.goto('/buyer/products/securedesk');
    await page.getByRole('button', { name: 'Mua ngay' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Tiếp tục' })).toBeEnabled();
    expect(creates).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const initialDialogBounds = await dialog.boundingBox();
    expect(initialDialogBounds).not.toBeNull();
    expect(initialDialogBounds!.width).toBeLessThanOrEqual(width);
    expect(initialDialogBounds!.x).toBeGreaterThanOrEqual(0);

    await dialog.getByRole('radio', { name: /Gói năm/ }).check();
    await dialog.getByRole('spinbutton', { name: 'Số lượng thiết bị' }).fill('4');
    await dialog.getByRole('combobox', { name: 'Thời hạn sử dụng' }).selectOption('3');
    await dialog.getByRole('button', { name: 'Tiếp tục' }).click();
    await expect(dialog.getByRole('region', { name: 'Điều khoản dịch vụ' })).toBeVisible();
    await expect(dialog.getByRole('heading', { name: `Xác nhận ${product.name}`, exact: true })).toBeFocused();
    expect(creates).toBe(1);
    await expect(dialog.getByRole('table', { name: 'Chi tiết đơn hàng' }).locator('tfoot')).toContainText('240.000');
    await expect(dialog.getByText('buyer@example.test', { exact: true })).toBeVisible();
    await expect(dialog.getByText('EmuKey Provider', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: '4 thiết bị' })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: '3 tháng' })).toBeVisible();
    const payment = dialog.getByRole('button', { name: 'Tiếp tục thanh toán' });
    await payment.click();
    await expect(dialog.getByText('Bạn cần đồng ý đúng phiên bản điều khoản của đơn hàng trước khi thanh toán.')).toBeVisible();
    expect(termsAcceptances).toBe(0);
    expect(checkoutPreparations).toBe(0);
    const termsScroll = dialog.locator('.purchase-flow-modal__terms-scroll');
    await termsScroll.focus();
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('checkbox', { name: /đồng ý với đúng phiên bản điều khoản/i })).toBeFocused();
    await dialog.getByRole('checkbox', { name: /đồng ý với đúng phiên bản điều khoản/i }).check();
    await expect(payment).toBeEnabled();
    const termsDialogBounds = await dialog.boundingBox();
    expect(termsDialogBounds).not.toBeNull();
    expect(termsDialogBounds!.width).toBeLessThanOrEqual(width);
    expect(termsDialogBounds!.x).toBeGreaterThanOrEqual(0);
    expect(await dialog.locator('.ant-modal-body').evaluate((body) => body.scrollWidth <= body.clientWidth)).toBe(true);
    if (width === 390) await expect(dialog.locator('.purchase-flow-modal__mobile-total')).toBeInViewport();
    // The floating support launcher must not intercept any part of the CTA.
    expect(await payment.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return [0.1, 0.5, 0.9].every((x) => [0.1, 0.5, 0.9].every((y) =>
        button.contains(document.elementFromPoint(rect.x + rect.width * x, rect.y + rect.height * y))));
    })).toBe(true);
    if (width === 390) await page.screenshot({ path: test.info().outputPath('purchase-mobile.png'), fullPage: true });
    await payment.click();
    await page.waitForURL(/pay-sandbox\.sepay\.vn/);
    expect(capturedCheckout?.method).toBe('POST');
    expect(capturedCheckout?.body).toContain('signature=signed-test-fields');
    expect(capturedCheckout?.body).toContain('order_amount=240000');
    expect(creates).toBe(1);
    expect(termsAcceptances).toBe(1);
    expect(checkoutPreparations).toBe(1);
  });
}

for (const scenario of ['cancelled', 'cancelled-deeplink', 'switch-plan-deeplink', 'expired-pending', 'paid-elsewhere', 'decision-changed', 'checkout-conflict'] as const) {
  test(`purchase recovery handles ${scenario}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    let status = scenario.startsWith('cancelled') ? 'CANCELLED' : 'WAITING_PAYMENT';
    let canResume = scenario !== 'expired-pending';
    let replacement = { ...order, id: 'replacement-order' };
    let creates = 0;
    let checkouts = 0;
    await page.addInitScript(() => sessionStorage.setItem('emukey:checkout-intent:purchase-customer', JSON.stringify({
      orderId: 'purchase-order', planId: 'plan-yearly', productSlug: 'securedesk',
    })));
    await page.route('**/api/v1/**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace('/api/v1', '');
      let data: unknown = [];
      if (path === '/auth/refresh') data = customer;
      if (path === '/products/securedesk') data = product;
      if (path === '/orders/purchase-order') data = { ...order, orderStatus: status, serviceTermsAcceptedAt: '2026-10-10T00:01:00Z' };
      if (path.endsWith('/service-terms')) data = { version: 'terms-v3', hash: order.serviceTermsHashSnapshot, content: 'Điều khoản của đơn hàng.' };
      if (path.endsWith('/payment-retry')) data = { allowed: false, canResume, reason: 'ATTEMPT_PENDING' };
      if (path.endsWith('/checkout')) {
        checkouts++;
        if (scenario === 'checkout-conflict') {
          canResume = false;
          return route.fulfill({ status: 409, json: { message: 'PAYMENT_ATTEMPT_NOT_RETRYABLE' } });
        }
      }
      if (path === '/orders' && request.method() === 'POST') {
        creates++;
        const plan = product.plans.find((item) => item.id === request.postDataJSON().planId)!;
        replacement = { ...order, id: 'replacement-order', planId: plan.id, planNameSnapshot: plan.name, priceVndSnapshot: plan.priceVnd };
        data = replacement;
      }
      if (path === '/orders/replacement-order') data = replacement;
      await route.fulfill({ json: data });
    });
    if (scenario.endsWith('deeplink')) {
      await page.goto('/buyer/checkout?product=securedesk&orderId=purchase-order');
    } else {
      await page.goto('/buyer/products/securedesk');
      await page.getByRole('button', { name: 'Mua ngay' }).click();
    }
    const dialog = page.getByRole('dialog');
    if (scenario.startsWith('cancelled')) {
      await dialog.getByRole('button', { name: 'Chọn gói khác' }).click();
      await expect(dialog.getByRole('button', { name: 'Tiếp tục', exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: 'Tiếp tục', exact: true }).click();
      await expect(dialog.getByRole('checkbox')).toBeVisible();
      expect(creates).toBe(1);
    } else if (scenario === 'switch-plan-deeplink') {
      await dialog.getByRole('button', { name: 'Chỉnh gói' }).click();
      await dialog.getByRole('radio', { name: /Gói tháng/ }).check();
      await dialog.getByRole('button', { name: 'Tiếp tục', exact: true }).click();
      await expect(dialog.getByRole('checkbox')).toBeVisible();
      expect(creates).toBe(1);
      await expect(page).toHaveURL(/orderId=replacement-order/);
      await page.reload();
      await expect(page.getByRole('dialog').getByRole('checkbox')).toBeVisible();
      await expect(page.getByRole('dialog').getByRole('table', { name: 'Chi tiết đơn hàng' }).locator('tfoot')).toContainText('120.000 ₫');
      expect(creates).toBe(1);
    } else if (scenario === 'checkout-conflict') {
      await dialog.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true }).click();
      await expect(dialog.getByText('Trạng thái đơn hoặc phiên thanh toán đã thay đổi. Hãy kiểm tra trạng thái đơn hàng trước khi tiếp tục.')).toBeVisible();
      await expect(dialog.getByText('PAYMENT_ATTEMPT_NOT_RETRYABLE')).toHaveCount(0);
      await expect(dialog.getByRole('link', { name: 'Mở trạng thái đơn hàng' })).toBeVisible();
      expect(checkouts).toBe(1);
    } else if (scenario === 'decision-changed') {
      const resume = dialog.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true });
      await expect(resume).toBeEnabled();
      canResume = false;
      await resume.click();
      await expect(resume).toBeDisabled();
      await expect(dialog.getByText('Phiên thanh toán cần được xác nhận hoặc đối soát. Nếu đã chuyển tiền, không thanh toán lại.')).toBeVisible();
      expect(checkouts).toBe(0);
    } else if (scenario === 'expired-pending') {
      await expect(dialog.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true })).toBeDisabled();
      await expect(dialog.getByRole('link', { name: 'Mở trạng thái đơn hàng' })).toHaveAttribute('href', '/buyer/orders/purchase-order/payment');
      expect(checkouts).toBe(0);
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    } else {
      await expect(dialog.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true })).toBeVisible();
      status = 'PAYMENT_ACCEPTED';
      await expect(dialog.getByRole('link', { name: 'Theo dõi cấp bản quyền' })).toBeVisible({ timeout: 6000 });
      await expect(dialog.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true })).toHaveCount(0);
      expect(checkouts).toBe(0);
    }
  });
}
