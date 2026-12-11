/**
 * Tầng presentation: Layout khu vực người mua (`/buyer/*`), bọc `AppShell` với thanh tìm kiếm nhanh
 * và danh sách mục điều hướng dành riêng cho vai trò `CUSTOMER`.
 */
import {
  AppstoreOutlined,
  ArrowRightOutlined,
  CustomerServiceOutlined,
  DashboardOutlined,
  KeyOutlined,
  ShoppingCartOutlined,
} from '@ant-design/icons';
import { useEffect, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';

import { useProducts } from '../../application/catalog/catalogQueries';
import { AppShell, type AppShellNavItem } from './AppShell';
import { CatalogSearchBox } from './CatalogSearchBox';

const buyerNavDefinitions = [
  { label: 'Tổng quan', to: '/buyer', end: true, icon: <DashboardOutlined aria-hidden="true" /> },
  { label: 'Sản phẩm', to: '/buyer/products', icon: <AppstoreOutlined aria-hidden="true" /> },
  { label: 'Đơn hàng', to: '/buyer/orders', icon: <ShoppingCartOutlined aria-hidden="true" /> },
  { label: 'Bản quyền', to: '/buyer/licenses', icon: <KeyOutlined aria-hidden="true" /> },
  { label: 'Hỗ trợ', to: '/buyer/support', icon: <CustomerServiceOutlined aria-hidden="true" /> },
] as const;

/**
 * Khung trang cho toàn bộ các route dưới `/buyer`: hiển thị sidebar người mua,
 * ô tìm kiếm cửa hàng trên top bar (ẩn khi đang ở trang danh mục) và `<Outlet />` cho màn hình con.
 */
export function CustomerLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchText, setSearchText] = useState('');
  const onCatalog = ['/catalog', '/products', '/buyer/products'].includes(
    location.pathname.replace(/\/$/, ''),
  );
  // Chỉ gọi API tải danh sách sản phẩm gợi ý khi không ở trang danh mục và người dùng đã gõ từ khóa.
  const { data: searchProducts = [] } = useProducts(!onCatalog && Boolean(searchText.trim()));

  // Xóa từ khóa tìm kiếm khi người dùng điều hướng sang route khác.
  useEffect(() => {
    setSearchText('');
  }, [location.pathname]);

  // Mục "Sản phẩm" cũng được đánh dấu active khi người dùng đang ở bước thanh toán (`/buyer/checkout`).
  const isItemActive = (to: string, end?: boolean) => {
    if (end) return location.pathname === to;
    if (to === '/buyer/products') {
      return (
        location.pathname.startsWith('/buyer/products') ||
        location.pathname === '/buyer/checkout'
      );
    }
    return location.pathname.startsWith(to);
  };

  const navItems: AppShellNavItem[] = buyerNavDefinitions.map((item) => ({
    label: item.label,
    to: item.to,
    icon: item.icon,
    active: isItemActive(item.to, 'end' in item ? item.end : undefined),
  }));

  const topBar = (
    <div className="buyer-shell-topbar">
      <div className="buyer-shell-topbar-inner">
        {!onCatalog ? (
          <CatalogSearchBox
            className="buyer-shell-search"
            key={location.pathname}
            label="Tìm kiếm cửa hàng"
            placeholder="Tìm phần mềm"
            products={searchProducts}
            value={searchText}
            onChange={setSearchText}
            onSubmit={() => {
              const query = searchText.trim();
              void navigate(
                query
                  ? `/buyer/products?${new URLSearchParams({ q: query })}`
                  : '/buyer/products',
              );
            }}
            onSelect={(id) => void navigate(`/buyer/products/id/${encodeURIComponent(id)}`)}
          />
        ) : (
          <span className="buyer-shell-topbar-spacer" />
        )}
        <Link className="buyer-topbar-public-link" to="/">
          <span>Trang công khai</span>
          <ArrowRightOutlined aria-hidden="true" />
        </Link>
      </div>
    </div>
  );

  return (
    <AppShell
      role="CUSTOMER"
      zoneLabel="Khu vực người mua"
      navAriaLabel="Điều hướng khách hàng"
      items={navItems}
      mainId="customer-content"
      shellClassName="role-shell--customer customer-layout"
      topBar={topBar}
    >
      <Outlet />
    </AppShell>
  );
}
