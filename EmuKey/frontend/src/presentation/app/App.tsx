import { InboxOutlined, SwapRightOutlined } from '@ant-design/icons';
import { useEffect } from 'react';
import { Button, ConfigProvider } from 'antd';
import type { ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  BrowserRouter,
  MemoryRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';

import { AuthScreen } from '../screens/AuthScreen';
import { AccountProfileScreen } from '../screens/AccountProfileScreen';
import { BuyerCheckoutScreen } from '../screens/BuyerCheckoutScreen';
import { BuyerHomeScreen } from '../screens/BuyerHomeScreen';
import { BuyerAssistanceScreen } from '../screens/BuyerAssistanceScreen';
import { BuyerLicenseEmailRoutes } from '../screens/BuyerLicenseEmailRoutes';
import { BuyerLicenseHubScreen } from '../screens/BuyerLicenseHubScreen';
import { BuyerLicenseInfoScreen } from '../screens/BuyerLicenseInfoScreen';
import { BuyerLicenseManageScreen } from '../screens/BuyerLicenseManageScreen';
import { BuyerOrdersScreen } from '../screens/BuyerOrdersScreen';
import { BuyerPaymentHistoryScreen } from '../screens/BuyerPaymentHistoryScreen';
import { BuyerRenewalScreen } from '../screens/BuyerRenewalScreen';
import { CatalogScreen } from '../screens/CatalogScreen';
import { PublicHomeScreen } from '../screens/PublicHomeScreen';
import { ComparePlansScreen } from '../screens/ComparePlansScreen';
import { PaymentStatusScreen } from '../screens/PaymentStatusScreen';
import { ProductDetailScreen } from '../screens/ProductDetailScreen';
import { PublicVerificationScreen } from '../screens/PublicVerificationScreen';
import { AiKnowledgeScreen } from '../screens/AiKnowledgeScreen';
import { ProviderCatalogScreen } from '../screens/ProviderCatalogScreen';
import { ProviderLicensesScreen } from '../screens/ProviderLicensesScreen';
import { ProviderDashboardScreen } from '../screens/ProviderDashboardScreen';
import { ProviderIntegrationScreen } from '../screens/ProviderIntegrationScreen';
import { ProviderOperationsScreen } from '../screens/ProviderOperationsScreen';
import { SupportConsoleScreen } from '../screens/SupportConsoleScreen';
import { SupportPaymentsScreen } from '../screens/SupportPaymentsScreen';
import { SystemConsoleScreen } from '../screens/SystemConsoleScreen';
import { PublicHelpScreen } from '../screens/PublicHelpScreen';
import { PublicHelpDetailScreen } from '../screens/PublicHelpDetailScreen';
import { CustomerLayout } from '../components/CustomerLayout';
import {
  providerShell,
  RoleShell,
  supportShell,
  systemShell,
} from '../components/RoleShell';
import { AiAssistantLauncher } from '../components/AiAssistantLauncher';
import { AppErrorBoundary } from '../components/AppErrorBoundary';
import { ForbiddenPage } from '../components/ForbiddenPage';
import { NotFoundPage } from '../components/NotFoundPage';
import { EmptyState, PageLoading } from '../components/WorkspacePrimitives';
import { antTheme, themeCssVariables, themeRootCss } from '../theme';
import { AuthProvider, useAuth } from '../../application/auth/authContext';

interface AppProps {
  readonly initialEntries?: readonly string[];
}

function testUserForEntries(initialEntries: readonly string[] | undefined) {
  if (!initialEntries) return undefined;
  const path = initialEntries[0] ?? '';
  const role = path.startsWith('/provider')
      ? 'PROVIDER_ADMIN'
      : path.startsWith('/buyer')
        ? 'CUSTOMER'
      : path.startsWith('/support')
        ? 'SUPPORT_STAFF'
        : path.startsWith('/system')
          ? 'SYSTEM_ADMIN'
          : null;
  return role
    ? { id: 'test-user', email: 'test@example.com', displayName: 'Test User', role, status: 'ACTIVE' }
    : null;
}

function ProtectedRoute({ children, roles }: { readonly children: ReactElement; readonly roles: string[] }) {
  const { loading, retrySessionCheck, sessionCheckError, user } = useAuth();
  const location = useLocation();
  if (loading) return <PageLoading label="Đang khôi phục phiên đăng nhập..." />;
  if (sessionCheckError && !user) {
    return (
      <main role="alert" className="page-loading-state" id="main-content" tabIndex={-1}>
        <div className="page-loading-indicator">
          <p>Không thể kiểm tra phiên đăng nhập. Thử lại.</p>
          <Button type="primary" onClick={retrySessionCheck}>Thử lại</Button>
        </div>
      </main>
    );
  }
  if (user && roles.includes(user.role)) return children;
  // A known authenticated user with a different role must not flash the login
  // screen; keep the intended URL visible on a dedicated 403 page.
  if (user) return <ForbiddenPage />;
  const redirect = `${location.pathname}${location.search}`;
  return <Navigate replace to={`/auth?redirect=${encodeURIComponent(redirect)}`} />;
}

function DocumentTitle() {
  const location = useLocation();
  useEffect(() => {
    const titles: Record<string, string> = {
      '/': 'EmuKey — Quản lý bản quyền',
      '/auth': 'Đăng nhập — EmuKey',
      '/help': 'Hướng dẫn sử dụng — EmuKey',
      '/products': 'Sản phẩm & gói — EmuKey',
      '/catalog': 'Sản phẩm & gói — EmuKey',
      '/verify': 'Xác minh License — EmuKey',
    };
    document.title = titles[location.pathname]
      ?? (location.pathname.startsWith('/buyer') ? 'Khu vực người mua — EmuKey' : location.pathname.startsWith('/provider') ? 'Khu vực Provider — EmuKey' : location.pathname.startsWith('/support') ? 'Hỗ trợ — EmuKey' : location.pathname.startsWith('/system') ? 'Quản trị hệ thống — EmuKey' : 'EmuKey');
  }, [location.pathname]);
  return null;
}

function AppRoutes() {
  return (
    <>
      <DocumentTitle />
      <Routes>
      <Route element={<PublicHomeScreen />} path="/" />
      <Route element={<AuthScreen />} path="/auth" />
      <Route element={<CatalogScreen />} path="/products" />
      <Route element={<CatalogScreen />} path="/catalog" />
      <Route element={<ComparePlansScreen />} path="/compare" />
      <Route element={<ProductDetailScreen />} path="/products/id/:productId" />
      <Route element={<ProductDetailScreen />} path="/products/:slug" />
      <Route element={<PublicVerificationScreen />} path="/verify" />
      <Route element={<PublicHelpScreen />} path="/help" />
      <Route element={<PublicHelpDetailScreen />} path="/help/:id" />
      <Route element={<ProtectedRoute roles={['CUSTOMER']}><CustomerLayout /></ProtectedRoute>} path="/buyer">
        <Route index element={<BuyerHomeScreen />} />
        <Route element={<CatalogScreen authenticated />} path="products" />
        <Route element={<ProductDetailScreen authenticated />} path="products/id/:productId" />
        <Route element={<ProductDetailScreen authenticated />} path="products/:slug" />
        <Route element={<BuyerCheckoutScreen />} path="checkout" />
        <Route element={<PaymentStatusScreen />} path="orders/:id/payment" />
        <Route element={<BuyerPaymentHistoryScreen />} path="orders/history" />
        <Route element={<PaymentStatusScreen />} path="orders/:id" />
        <Route element={<BuyerOrdersScreen />} path="orders" />
        <Route path="licenses" element={<BuyerLicenseEmailRoutes />}>
          <Route index element={<BuyerLicenseHubScreen />} />
          <Route element={<BuyerLicenseInfoScreen />} path=":licenseId" />
          <Route element={<BuyerLicenseManageScreen />} path=":licenseId/manage" />
        </Route>
        <Route element={<BuyerRenewalScreen />} path="licenses/:licenseId/renew" />
        <Route element={<BuyerAssistanceScreen />} path="support" />
        <Route element={<AccountProfileScreen />} path="profile" />
      </Route>
      <Route element={<ProtectedRoute roles={['PROVIDER_ADMIN']}><RoleShell config={providerShell} /></ProtectedRoute>} path="/provider">
        <Route index element={<ProviderDashboardScreen />} />
        <Route element={<ProviderCatalogScreen />} path="catalog" />
        <Route element={<ProviderLicensesScreen />} path="licenses" />
        <Route element={<ProviderIntegrationScreen />} path="integration" />
        <Route element={<AccountProfileScreen />} path="profile" />
        <Route element={<AiKnowledgeScreen />} path="knowledge" />
        <Route element={<ProviderOperationsScreen />} path="operations" />
      </Route>
      <Route element={<ProtectedRoute roles={['SUPPORT_STAFF']}><RoleShell config={supportShell} /></ProtectedRoute>} path="/support">
        <Route index element={<SupportConsoleScreen />} />
        <Route element={<SupportPaymentsScreen />} path="payments" />
        <Route element={<AccountProfileScreen />} path="profile" />
      </Route>
      <Route
        element={<ProtectedRoute roles={['SYSTEM_ADMIN']}><RoleShell config={systemShell} /></ProtectedRoute>}
        path="/system/console"
      >
        <Route index element={<SystemConsoleScreen />} />
        <Route element={<AiKnowledgeScreen />} path="knowledge" />
        <Route element={<AccountProfileScreen />} path="profile" />
      </Route>
      <Route element={<NotFoundPage />} path="*" />
      </Routes>
    </>
  );
}

export function App({ initialEntries }: AppProps) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const testUser = testUserForEntries(initialEntries);
  const routes = initialEntries ? (
    <MemoryRouter initialEntries={[...initialEntries]}>
      <AppRoutes />
      <AiAssistantLauncher />
    </MemoryRouter>
  ) : (
    <BrowserRouter>
      <AppRoutes />
      <AiAssistantLauncher />
    </BrowserRouter>
  );

  return (
      <QueryClientProvider client={queryClient}>
      <AuthProvider {...(testUser === undefined ? {} : { initialUser: testUser })} skipBootstrap={initialEntries !== undefined}>
      <ConfigProvider theme={antTheme} renderEmpty={() => <EmptyState compact />} empty={{ image: <InboxOutlined aria-hidden="true" className="empty-state-icon" /> }} collapse={{ expandIcon: ({ isActive }) => isActive ? '−' : '+' }} rangePicker={{ separator: <SwapRightOutlined aria-hidden="true" /> }} tooltip={{ arrow: false }} popover={{ arrow: false }} popconfirm={{ arrow: false }}>
      <style>{themeRootCss}</style>
         <div className="app-theme" style={themeCssVariables}>
           <AppErrorBoundary>
             {routes}
           </AppErrorBoundary>
         </div>
      </ConfigProvider>
      </AuthProvider>
      </QueryClientProvider>
  );
}
