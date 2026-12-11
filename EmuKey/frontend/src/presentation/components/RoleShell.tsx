/**
 * Định nghĩa cấu hình menu điều hướng theo từng vai trò (Buyer, Provider, Support, System Admin)
 * và component `RoleShell` bọc `AppShell` cùng `<Outlet />` trong tầng presentation.
 */
import {
  ApiOutlined,
  AppstoreOutlined,
  BarChartOutlined,
  BlockOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CreditCardOutlined,
  CustomerServiceOutlined,
  DashboardOutlined,
  FileTextOutlined,
  InboxOutlined,
  KeyOutlined,
  ShoppingCartOutlined,
  ShoppingOutlined,
  TagOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { Outlet, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';

import type { RoleShellConfig } from '../../domain/workspace';
import { AppShell, type AppShellNavItem, type AppShellRole } from './AppShell';

export const buyerShell: RoleShellConfig = {
  role: 'CUSTOMER',
  items: [
    { label: 'Tổng quan', to: '/buyer', end: true },
    { label: 'Sản phẩm & gói', to: '/buyer/products' },
    { label: 'Đơn hàng & thanh toán', ariaLabel: 'Đơn hàng', to: '/buyer/orders' },
    { label: 'Bản quyền', to: '/buyer/licenses' },
    { label: 'Hỗ trợ & AI', to: '/buyer/support' },
  ],
};

export const providerShell: RoleShellConfig = {
  role: 'PROVIDER_ADMIN',
  items: [
    { label: 'Tổng quan', to: '/provider', end: true },
    { label: 'Sản phẩm & gói', to: '/provider/catalog' },
    { label: 'Khuyến mãi', to: '/provider/promotions' },
    { label: 'Thống kê', to: '/provider/statistics' },
    { label: 'Bản quyền', to: '/provider/licenses' },
    { label: 'Tích hợp', to: '/provider/integration' },
    { label: 'Thanh toán & đối soát', to: '/provider/operations' },
    { label: 'Tài liệu sản phẩm', to: '/provider/knowledge' },
  ],
};

export const supportShell: RoleShellConfig = {
  role: 'SUPPORT_STAFF',
  items: [
    { label: 'Hàng đợi', to: '/support', end: true },
    { label: 'Đang xử lý', to: '/support?view=active' },
    { label: 'Đã giải quyết', to: '/support?view=resolved' },
    { label: 'Lịch sử thanh toán', to: '/support/payments' },
  ],
};

export const systemShell: RoleShellConfig = {
  role: 'SYSTEM_ADMIN',
  items: [
    { label: 'Tổng quan', to: '/system/console', end: true },
    { label: 'Người dùng', to: '/system/console?view=users' },
    { label: 'Thanh toán', to: '/system/console?view=payments' },
    { label: 'Blockchain', to: '/system/console?view=blockchain' },
    { label: 'Khuyến mãi', to: '/system/console/promotions' },
    { label: 'Thống kê', to: '/system/console/statistics' },
    { label: 'Duyệt tài liệu', to: '/system/console/knowledge' },
  ],
};

const roleZoneLabels: Record<AppShellRole, string> = {
  CUSTOMER: 'Khu vực người mua',
  PROVIDER_ADMIN: 'Khu vực nhà cung cấp',
  SUPPORT_STAFF: 'Khu vực hỗ trợ',
  SYSTEM_ADMIN: 'Khu vực quản trị',
};

/** Ánh xạ đường dẫn điều hướng sang biểu tượng tương ứng trong thanh menu. */
function navIconForPath(to: string): ReactNode {
  if (to === '/buyer' || to === '/provider' || to === '/system/console') return <DashboardOutlined aria-hidden="true" />;
  if (to === '/catalog') return <ShoppingOutlined aria-hidden="true" />;
  if (to === '/buyer/products' || to === '/provider/catalog') return <AppstoreOutlined aria-hidden="true" />;
  if (to === '/buyer/orders') return <ShoppingCartOutlined aria-hidden="true" />;
  if (to === '/buyer/licenses' || to === '/provider/licenses') return <KeyOutlined aria-hidden="true" />;
  if (to === '/buyer/support') return <CustomerServiceOutlined aria-hidden="true" />;
  if (to === '/provider/integration') return <ApiOutlined aria-hidden="true" />;
  if (to === '/provider/operations' || to === '/support/payments' || to === '/system/console?view=payments') return <CreditCardOutlined aria-hidden="true" />;
  if (to === '/provider/knowledge' || to === '/system/console/knowledge') return <FileTextOutlined aria-hidden="true" />;
  if (to === '/provider/promotions' || to === '/system/console/promotions') return <TagOutlined aria-hidden="true" />;
  if (to === '/provider/statistics' || to === '/system/console/statistics') return <BarChartOutlined aria-hidden="true" />;
  if (to === '/support') return <InboxOutlined aria-hidden="true" />;
  if (to === '/support?view=active') return <ClockCircleOutlined aria-hidden="true" />;
  if (to === '/support?view=resolved') return <CheckCircleOutlined aria-hidden="true" />;
  if (to === '/system/console?view=users') return <TeamOutlined aria-hidden="true" />;
  if (to === '/system/console?view=blockchain') return <BlockOutlined aria-hidden="true" />;
  return <AppstoreOutlined aria-hidden="true" />;
}

/**
 * Khung giao diện theo vai trò người dùng, xác định trạng thái active của từng mục menu và render route con qua `<Outlet />`.
 */
export function RoleShell({ config }: { readonly config: RoleShellConfig }) {
  const location = useLocation();
  const current = `${location.pathname}${location.search}`;
  const isSystem = config.role === 'SYSTEM_ADMIN';
  const normalizedPathname = location.pathname.replace(/\/$/, '') || '/';

  // Các mục trong System Console dùng chung pathname và phân biệt bằng query param `view`.
  const systemItemActive = (to: string) => {
    const [pathname, search] = to.split('?');
    return (
      location.pathname === pathname &&
      (new URLSearchParams(location.search).get('view') ?? '') ===
        (new URLSearchParams(search).get('view') ?? '')
    );
  };

  const isNavItemActive = (to: string, end?: boolean) => {
    if (isSystem) return systemItemActive(to);
    if (to.includes('?')) return current === to;
    if (end) return normalizedPathname === to && !location.search;
    return normalizedPathname === to || normalizedPathname.startsWith(`${to}/`);
  };

  const navItems: AppShellNavItem[] = config.items.map((item) => ({
    label: item.label,
    to: item.to,
    ...(item.ariaLabel ? { ariaLabel: item.ariaLabel } : {}),
    icon: navIconForPath(item.to),
    active: isNavItemActive(item.to, item.end),
  }));

  const shellClassName =
    config.role === 'PROVIDER_ADMIN'
      ? 'role-shell--provider'
      : isSystem
        ? 'role-shell--system'
        : config.role === 'SUPPORT_STAFF'
          ? 'role-shell--support'
          : 'role-shell--customer';

  return (
    <AppShell
      role={config.role}
      zoneLabel={roleZoneLabels[config.role]}
      navAriaLabel={`Điều hướng ${config.role}`}
      items={navItems}
      shellClassName={shellClassName}
    >
      <Outlet />
    </AppShell>
  );
}
