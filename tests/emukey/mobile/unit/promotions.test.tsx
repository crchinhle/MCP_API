import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { CustomerSessionProvider } from '../../../../EmuKey/mobile/src/application/auth/useCustomerSession';
import { CartProvider } from '../../../../EmuKey/mobile/src/application/cart/cartContext';
import { resetProductCatalogCacheForTests } from '../../../../EmuKey/mobile/src/application/catalog/useCatalog';
import {
  MobileApiError,
  createOrder,
  getOrder,
  getOrderTerms,
  getProductPromotions,
  getRenewalPreview,
  listProducts,
  listPublicKnowledge,
  quotePromotion,
  restoreSession,
  subscribeSession,
  type MobileOrderDetail,
  type MobileProduct,
} from '../../../../EmuKey/mobile/src/infrastructure/api/client';
import { OrderCard } from '../../../../EmuKey/mobile/src/presentation/components/OrderCard';
import { ProductDetailScreen } from '../../../../EmuKey/mobile/src/presentation/screens/catalog/ProductDetailScreen';
import { CheckoutReviewScreen } from '../../../../EmuKey/mobile/src/presentation/screens/commerce/CheckoutReviewScreen';
import { RenewalScreen } from '../../../../EmuKey/mobile/src/presentation/screens/licenses/RenewalScreen';

jest.mock('../../../../EmuKey/mobile/src/infrastructure/api/client', () => {
  const actual = jest.requireActual<
    typeof import('../../../../EmuKey/mobile/src/infrastructure/api/client')
  >('../../../../EmuKey/mobile/src/infrastructure/api/client');
  return {
    MobileApiError: actual.MobileApiError,
    subscribeSession: jest.fn(() => () => {}),
    restoreSession: jest.fn().mockResolvedValue(null),
    logout: jest.fn().mockResolvedValue(undefined),
    listProducts: jest.fn().mockResolvedValue([]),
    listPublicKnowledge: jest.fn().mockResolvedValue({ items: [], nextCursor: null }),
    getProductPromotions: jest.fn().mockResolvedValue([]),
    quotePromotion: jest.fn(),
    createOrder: jest.fn(),
    getOrder: jest.fn(),
    getOrderTerms: jest.fn(),
    getRenewalPreview: jest.fn(),
    acceptServiceTerms: jest.fn(),
  };
});

function makeOrder(overrides: Partial<MobileOrderDetail> = {}): MobileOrderDetail {
  return {
    id: 'order-1',
    orderNumber: 'ORD-2026-001',
    customerUserId: 'user-1',
    productId: 'prod-1',
    productNameSnapshot: 'EmuKey Pro',
    planId: 'plan-1',
    planNameSnapshot: 'Chuyên nghiệp',
    planVersionSnapshot: 1,
    providerNameSnapshot: 'Nhà cung cấp A',
    billingCycleSnapshot: 'ANNUAL',
    planCommitmentSnapshot: '12 tháng',
    currency: 'VND',
    durationMonthsSnapshot: 12,
    maxActiveDevicesSnapshot: 3,
    entitlementsSnapshot: {},
    priceVndSnapshot: 800_000,
    listPriceVnd: 1_000_000,
    discountVnd: 200_000,
    promotionCode: 'SALE20',
    orderType: 'NEW_PURCHASE',
    orderStatus: 'WAITING_SERVICE_TERMS_ACCEPTANCE',
    paymentDueAt: '2026-12-09T10:00:00Z',
    createdAt: '2026-12-08T10:00:00Z',
    ...overrides,
  } as MobileOrderDetail;
}

describe('mobile promotions flow', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    resetProductCatalogCacheForTests();
    await AsyncStorage.clear();
    jest.mocked(subscribeSession).mockImplementation(() => () => {});
    jest.mocked(restoreSession).mockResolvedValue({
      accessToken: 'token-1',
      refreshToken: 'refresh-1',
      user: {
        id: 'user-1',
        email: 'buyer@emukey.app',
        displayName: 'Người mua',
        role: 'CUSTOMER',
        status: 'ACTIVE',
      },
    });
    jest.mocked(listProducts).mockResolvedValue([]);
    jest.mocked(listPublicKnowledge).mockResolvedValue({ items: [], nextCursor: null });
    jest.mocked(getProductPromotions).mockResolvedValue([]);
  });

  it('quotes promotion, displays price breakdown, and sends promotionCode to createOrder', async () => {
    jest.mocked(quotePromotion).mockResolvedValue({
      code: 'SALE20',
      listPriceVnd: 1_000_000,
      discountVnd: 200_000,
      payableVnd: 800_000,
      promotion: {
        name: 'Giảm 20% cuối năm',
        discountType: 'PERCENT',
        discountValue: 20,
      },
    });
    jest.mocked(createOrder).mockResolvedValue(makeOrder());
    jest.mocked(getOrderTerms).mockResolvedValue({
      orderId: 'order-1',
      version: '1.0',
      hash: 'hash-1',
      content: 'Điều khoản',
    } as never);

    const onOpenTerms = jest.fn();
    await render(
      <CustomerSessionProvider>
        <CartProvider>
          <CheckoutReviewScreen
            deviceQuantity={3}
            durationMonths={12}
            onBack={jest.fn()}
            onOpenPayment={jest.fn()}
            onOpenTerms={onOpenTerms}
            planId="plan-1"
            planName="Chuyên nghiệp"
            priceVnd={1_000_000}
            productId="prod-1"
            productName="EmuKey Pro"
          />
        </CartProvider>
      </CustomerSessionProvider>,
    );

    const input = screen.getByLabelText('Mã khuyến mãi');
    await fireEvent.changeText(input, 'sale20');
    await fireEvent.press(screen.getByRole('button', { name: 'Áp dụng' }));

    await waitFor(() => {
      expect(quotePromotion).toHaveBeenCalledWith({
        planId: 'plan-1',
        code: 'SALE20',
      });
    });

    expect(await screen.findByText('Giá gốc')).toBeOnTheScreen();
    expect(screen.getByText('Giảm giá')).toBeOnTheScreen();
    expect(screen.getAllByText('Cần thanh toán').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Giảm 20% cuối năm')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Xác nhận cấu hình' }));

    await waitFor(() => {
      expect(createOrder).toHaveBeenCalledWith(
        {
          planId: 'plan-1',
          promotionCode: 'SALE20',
        },
        undefined,
        { userId: 'user-1' },
      );
    });
    expect(onOpenTerms).toHaveBeenCalledWith('order-1');
  });

  it('displays server Vietnamese 422 error message in InlineNotice', async () => {
    jest.mocked(quotePromotion).mockRejectedValue(
      new MobileApiError(
        422,
        'Mã khuyến mãi đã hết hạn sử dụng.',
        'PROMOTION_EXPIRED',
      ),
    );

    await render(
      <CustomerSessionProvider>
        <CartProvider>
          <CheckoutReviewScreen
            onBack={jest.fn()}
            onOpenPayment={jest.fn()}
            onOpenTerms={jest.fn()}
            planId="plan-1"
            planName="Chuyên nghiệp"
            priceVnd={1_000_000}
            productId="prod-1"
            productName="EmuKey Pro"
          />
        </CartProvider>
      </CustomerSessionProvider>,
    );

    await fireEvent.changeText(screen.getByLabelText('Mã khuyến mãi'), 'EXPIRED');
    await fireEvent.press(screen.getByRole('button', { name: 'Áp dụng' }));

    expect(
      await screen.findByText('Mã khuyến mãi đã hết hạn sử dụng.'),
    ).toBeOnTheScreen();
  });

  it('removes applied promotion code and omits promotionCode when creating order', async () => {
    jest.mocked(quotePromotion).mockResolvedValue({
      code: 'SAVE100K',
      listPriceVnd: 1_000_000,
      discountVnd: 100_000,
      payableVnd: 900_000,
      promotion: {
        name: 'Giảm 100k',
        discountType: 'FIXED',
        discountValue: 100_000,
      },
    });
    jest.mocked(createOrder).mockResolvedValue(
      makeOrder({
        priceVndSnapshot: 1_000_000,
        listPriceVnd: 1_000_000,
        discountVnd: 0,
        promotionCode: null,
      }),
    );
    jest.mocked(getOrderTerms).mockResolvedValue({
      orderId: 'order-1',
      version: '1.0',
      hash: 'hash-1',
      content: 'Điều khoản',
    } as never);

    await render(
      <CustomerSessionProvider>
        <CartProvider>
          <CheckoutReviewScreen
            onBack={jest.fn()}
            onOpenPayment={jest.fn()}
            onOpenTerms={jest.fn()}
            planId="plan-1"
            planName="Chuyên nghiệp"
            priceVnd={1_000_000}
            productId="prod-1"
            productName="EmuKey Pro"
          />
        </CartProvider>
      </CustomerSessionProvider>,
    );

    await fireEvent.changeText(screen.getByLabelText('Mã khuyến mãi'), 'SAVE100K');
    await fireEvent.press(screen.getByRole('button', { name: 'Áp dụng' }));
    await screen.findByText('Giảm 100k');

    await fireEvent.press(screen.getByRole('button', { name: 'Gỡ mã' }));
    expect(screen.queryByText('Giảm 100k')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Gỡ mã' })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Xác nhận cấu hình' }));
    await waitFor(() => {
      expect(createOrder).toHaveBeenCalledWith(
        { planId: 'plan-1' },
        undefined,
        { userId: 'user-1' },
      );
    });
  });

  it('clears applied promotion when checkout configuration changes', async () => {
    jest.mocked(quotePromotion).mockResolvedValue({
      code: 'SALE20',
      listPriceVnd: 1_000_000,
      discountVnd: 200_000,
      payableVnd: 800_000,
      promotion: {
        name: 'Giảm 20%',
        discountType: 'PERCENT',
        discountValue: 20,
      },
    });

    const view = await render(
      <CustomerSessionProvider>
        <CartProvider>
          <CheckoutReviewScreen
            customized
            deviceQuantity={3}
            durationMonths={12}
            onBack={jest.fn()}
            onOpenPayment={jest.fn()}
            onOpenTerms={jest.fn()}
            planId="plan-1"
            planName="Chuyên nghiệp"
            priceVnd={1_000_000}
            productId="prod-1"
            productName="EmuKey Pro"
          />
        </CartProvider>
      </CustomerSessionProvider>,
    );

    await fireEvent.changeText(screen.getByLabelText('Mã khuyến mãi'), 'SALE20');
    await fireEvent.press(screen.getByRole('button', { name: 'Áp dụng' }));
    await screen.findByText('Giảm 20%');

    await view.rerender(
      <CustomerSessionProvider>
        <CartProvider>
          <CheckoutReviewScreen
            customized
            deviceQuantity={5}
            durationMonths={12}
            onBack={jest.fn()}
            onOpenPayment={jest.fn()}
            onOpenTerms={jest.fn()}
            planId="plan-1"
            planName="Chuyên nghiệp"
            priceVnd={1_000_000}
            productId="prod-1"
            productName="EmuKey Pro"
          />
        </CartProvider>
      </CustomerSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByText('Giảm 20%')).toBeNull();
    });
  });

  it('applies promotion code on RenewalScreen and passes promotionCode when creating renewal order', async () => {
    jest.mocked(getRenewalPreview).mockResolvedValue({
      licenseId: 'lic-1',
      canRenew: true,
      productName: 'EmuKey Pro',
      planId: 'plan-1',
      planName: 'Chuyên nghiệp',
      priceVnd: 1_000_000,
      durationMonths: 12,
      currentExpiresAt: '2026-12-31T00:00:00Z',
      estimatedExpiresAt: '2027-12-31T00:00:00Z',
      pendingOrder: null,
    } as never);
    jest.mocked(quotePromotion).mockResolvedValue({
      code: 'RENEW10',
      listPriceVnd: 1_000_000,
      discountVnd: 100_000,
      payableVnd: 900_000,
      promotion: {
        name: 'Ưu đãi gia hạn 10%',
        discountType: 'PERCENT',
        discountValue: 10,
      },
    });
    jest.mocked(createOrder).mockResolvedValue(
      makeOrder({
        orderType: 'RENEWAL',
        priceVndSnapshot: 900_000,
        listPriceVnd: 1_000_000,
        discountVnd: 100_000,
        promotionCode: 'RENEW10',
      }),
    );
    jest.mocked(getOrderTerms).mockResolvedValue({
      orderId: 'order-1',
      version: '1.0',
      hash: 'hash-1',
      content: 'Điều khoản gia hạn',
    } as never);

    await render(
      <CustomerSessionProvider>
        <RenewalScreen
          navigation={{ replace: jest.fn(), goBack: jest.fn() }}
          route={{ params: { licenseId: 'lic-1', productName: 'EmuKey Pro' } }}
        />
      </CustomerSessionProvider>,
    );

    await screen.findByText('Tạo đơn gia hạn');
    await fireEvent.changeText(screen.getByLabelText('Mã khuyến mãi'), 'RENEW10');
    await fireEvent.press(screen.getByRole('button', { name: 'Áp dụng' }));

    await waitFor(() => {
      expect(quotePromotion).toHaveBeenCalledWith({
        planId: 'plan-1',
        code: 'RENEW10',
        targetLicenseId: 'lic-1',
      });
    });
    expect(await screen.findByText('Ưu đãi gia hạn 10%')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Tạo đơn gia hạn' }));
    await waitFor(() => {
      expect(createOrder).toHaveBeenCalledWith(
        {
          planId: 'plan-1',
          targetLicenseId: 'lic-1',
          promotionCode: 'RENEW10',
        },
        undefined,
        { userId: 'user-1' },
      );
    });
  });

  it('displays public promotions card on ProductDetailScreen and copies code to clipboard', async () => {
    const product: MobileProduct = {
      id: 'prod-1',
      code: 'EMK',
      slug: 'emukey-pro',
      providerId: 'prov-1',
      name: 'EmuKey Pro',
      summary: 'Bộ công cụ quản lý bản quyền.',
      plans: [
        {
          id: 'plan-1',
          name: 'Chuyên nghiệp',
          priceVnd: 1_000_000,
          durationMonths: 12,
          maxActiveDevices: 3,
          billingCycle: 'ANNUAL',
          entitlements: {},
        } as never,
      ],
    };
    jest.mocked(listProducts).mockResolvedValue([product]);
    jest.mocked(getProductPromotions).mockResolvedValue([
      {
        code: 'WELCOME15',
        name: 'Chào mừng thành viên mới',
        description: 'Giảm ngay 15% cho đơn hàng đầu tiên.',
        discountType: 'PERCENT',
        discountValue: 15,
        maxDiscountVnd: 300_000,
        minOrderVnd: 500_000,
        planId: null,
        appliesTo: 'NEW_PURCHASE',
        endsAt: '2026-12-31T00:00:00Z',
      },
    ]);

    await render(
      <ProductDetailScreen
        onAddToCart={jest.fn()}
        onBack={jest.fn()}
        onBuyNow={jest.fn()}
        onOpenCompare={jest.fn()}
        onOpenHelpDocument={jest.fn()}
        productId="prod-1"
      />,
    );

    expect(await screen.findByRole('header', { name: 'Ưu đãi đang có' })).toBeOnTheScreen();
    expect(screen.getByText('WELCOME15')).toBeOnTheScreen();
    expect(screen.getByText('Chào mừng thành viên mới')).toBeOnTheScreen();
    expect(screen.getByText('Giảm ngay 15% cho đơn hàng đầu tiên.')).toBeOnTheScreen();
    expect(screen.getByText(/Áp dụng cho đơn mua mới/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Sao chép mã WELCOME15' }));
    await waitFor(() => {
      expect(Clipboard.setStringAsync).toHaveBeenCalledWith('WELCOME15');
    });
    expect(await screen.findByText('Đã sao chép')).toBeOnTheScreen();
  });

  it('renders original strikethrough price, discount line, and payable price on OrderCard when discountVnd > 0', async () => {
    await render(
      <OrderCard
        onOpenDetail={jest.fn()}
        order={makeOrder({
          priceVndSnapshot: 800_000,
          listPriceVnd: 1_000_000,
          discountVnd: 200_000,
          promotionCode: 'SALE20',
        })}
      />,
    );

    expect(screen.getByText(/1\.000\.000/)).toBeOnTheScreen();
    expect(screen.getByText(/Giảm giá: -200\.000.*\(SALE20\)/)).toBeOnTheScreen();
    expect(screen.getByText(/800\.000/)).toBeOnTheScreen();
  });

  it('does not render discount line on OrderCard for legacy orders without discount', async () => {
    await render(
      <OrderCard
        onOpenDetail={jest.fn()}
        order={makeOrder({
          priceVndSnapshot: 1_000_000,
          listPriceVnd: undefined,
          discountVnd: undefined,
          promotionCode: undefined,
        })}
      />,
    );

    expect(screen.queryByText(/Giảm giá:/)).toBeNull();
    expect(screen.getByText(/1\.000\.000/)).toBeOnTheScreen();
  });
});

// Keep getOrder imported reference clean for mocked client checks
void getOrder;
