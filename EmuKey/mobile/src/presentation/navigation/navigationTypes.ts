/**
 * Tầng presentation/navigation: định nghĩa kiểu tham số (ParamList) cho toàn bộ stack và tab navigator.
 * Bao gồm 4 tab stack của khách hàng, `RootStackParamList` (đã đăng nhập) và `PublicStackParamList` (chưa đăng nhập).
 */
import type { NavigatorScreenParams } from '@react-navigation/native';

import type { SupportContextType } from '../../application/assistance/useSupportRequests';
import type { MobileCheckoutSession } from '../../infrastructure/api/client';

/** Các màn hình trong stack thuộc tab Trang chủ (Home, danh mục, chi tiết và so sánh gói). */
export type HomeStackParamList = {
  Home: undefined;
  Catalog: { initialQuery?: string } | undefined;
  ProductDetail: { productId: string };
  ComparePlans: { ids: string[] };
};

/** Stack đơn cho tab Giỏ hàng. */
export type CartStackParamList = {
  Cart: undefined;
};

/** Các màn hình trong stack thuộc tab Đơn hàng và lịch sử thanh toán. */
export type OrdersStackParamList = {
  Orders: undefined;
  OrderDetail: { id: string };
  PaymentHistory: undefined;
};

/** Các màn hình trong stack thuộc tab Tài khoản, bản quyền, hỗ trợ và trợ giúp. */
export type AccountStackParamList = {
  Account: undefined;
  Licenses: { licenseId?: string; filter?: string } | undefined;
  Profile: undefined;
  ChangePassword: undefined;
  SupportList: undefined;
  CreateSupportRequest:
    | {
        contextType?: SupportContextType;
        contextId?: string;
        contextLabel?: string;
        initialTitle?: string;
      }
    | undefined;
  HelpList: { productId?: string } | undefined;
  VerifyLicense: undefined;
};

/** Tham số lồng nhau cho 4 tab đáy của phiên khách hàng đã đăng nhập. */
export type CustomerTabParamList = {
  HomeTab: NavigatorScreenParams<HomeStackParamList>;
  CartTab: NavigatorScreenParams<CartStackParamList>;
  OrdersTab: NavigatorScreenParams<OrdersStackParamList>;
  AccountTab: NavigatorScreenParams<AccountStackParamList>;
};

/** Stack gốc sau đăng nhập: chứa `CustomerTabs` cùng các luồng toàn màn hình (mua hàng, bản quyền, hỗ trợ, thông báo). */
export type RootStackParamList = {
  CustomerTabs: NavigatorScreenParams<CustomerTabParamList> | undefined;
  PurchaseConfiguration: {
    productId: string;
    planId?: string;
    draftId?: string;
    deviceQuantity?: number;
    durationMonths?: 1 | 2 | 3 | 6 | 12;
    action?: 'cart' | 'checkout';
  };
  CheckoutReview: {
    draftId?: string;
    orderId?: string;
    productId?: string;
    planId?: string;
    deviceQuantity?: number;
    durationMonths?: 1 | 2 | 3 | 6 | 12;
    customized?: boolean;
    planName?: string;
    productName?: string;
    priceVnd?: number;
  };
  ServiceTerms: { orderId: string };
  Payment: { orderId: string };
  PaymentGateway: { orderId: string; checkout: MobileCheckoutSession };
  LicenseDetail: { licenseId: string };
  ActivationKey: { licenseId: string };
  Devices: { licenseId: string };
  Renewal: {
    licenseId: string;
    originOrderId?: string;
    productName?: string;
  };
  Notifications: undefined;
  AiAssistant: { productId?: string; productName?: string } | undefined;
  ConversationThread: { conversationId: string };
  HelpDetail: { documentId: string };
  // Compatibility aliases for deep links & existing screen callers:
  Licenses: { licenseId?: string; filter?: string } | undefined;
  OrderDetail: { id: string };
  Catalog: undefined;
  ComparePlans: { ids: string[] };
  Checkout: {
    orderId?: string;
    planId: string;
    planName: string;
    priceVnd: number;
    productName: string;
  };
  Assistance: { conversationId?: string } | undefined;
  VerifyLicense: undefined;
};

/** Stack công khai trước khi đăng nhập (xác thực, xem danh mục, trợ giúp và trợ lý AI cho khách). */
export type PublicStackParamList = {
  Login: undefined;
  Register: undefined;
  EmailVerification: { email?: string; token?: string };
  ForgotPassword: undefined;
  ResetPassword: { token?: string };
  PublicCatalog: undefined;
  PublicProductDetail: { productId: string };
  PublicComparePlans: { ids: string[] };
  PublicHelpList: { productId?: string } | undefined;
  PublicHelpDetail: { documentId: string };
  PublicVerifyLicense: undefined;
  GuestAiAssistant: undefined;
};
