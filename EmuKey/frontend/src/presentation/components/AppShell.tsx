/**
 * Tầng presentation: Khung giao diện (App Shell) dùng chung cho tất cả khu vực đã đăng nhập
 * (Khách hàng, Nhà cung cấp, Hỗ trợ, Quản trị hệ thống) gồm sidebar, mobile drawer và menu tài khoản.
 */
import {
  CloseOutlined,
  DownOutlined,
  LockOutlined,
  LogoutOutlined,
  MenuOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { Button, Dropdown, Tooltip } from 'antd';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { roleSettingsPath, type RoleShellConfig } from '../../domain/workspace';
import { useOptionalAuth } from '../../application/auth/authContext';
import { computeInitials } from './Avatar';
import { Brand } from './Brand';
import { NotificationCenter } from './NotificationCenter';

export type AppShellRole = RoleShellConfig['role'];

export interface AppShellNavItem {
  readonly label: string;
  readonly to: string;
  readonly ariaLabel?: string;
  readonly icon: ReactNode;
  readonly active: boolean;
}

export interface AppShellProps {
  readonly role: AppShellRole;
  readonly zoneLabel: string;
  readonly navAriaLabel: string;
  readonly items: readonly AppShellNavItem[];
  readonly mainId?: string;
  readonly shellClassName?: string;
  readonly topBar?: ReactNode;
  readonly children: ReactNode;
}

/** Role names shown in the account footer; reuse them wherever a role is displayed. */
export const roleDisplayLabels: Record<AppShellRole, string> = {
  CUSTOMER: 'Khách hàng',
  PROVIDER_ADMIN: 'Nhà cung cấp',
  SUPPORT_STAFF: 'Nhân viên hỗ trợ',
  SYSTEM_ADMIN: 'Quản trị viên',
};

const accountMenuAriaLabels: Record<AppShellRole, string> = {
  CUSTOMER: 'Tài khoản khách hàng',
  PROVIDER_ADMIN: 'Tài khoản nhà cung cấp',
  SUPPORT_STAFF: 'Tài khoản hỗ trợ',
  SYSTEM_ADMIN: 'Tài khoản quản trị',
};

/**
 * Unified App Shell shared by every authenticated workspace role
 * (Buyer, Provider, Support, System Admin).
 *
 * - Desktop (>= 992px): full-height dark sidebar (264px) with sticky inner
 *   navigation and an identical account footer across all roles; canvas content
 *   area capped at 1200px.
 * - Mobile (< 992px): sticky dark top bar (Brand, AI launcher slot,
 *   notification bell, 84px Menu button) with an accessible slide-over
 *   navigation drawer containing all links and account actions. The empty
 *   `.role-ai-slot` only reserves room: the global AI launcher (rendered in
 *   App.tsx) is positioned over it by components/AiAssistant.css.
 */
// Các đường dẫn dùng query `?view=` để chuyển tab nội bộ, cần đưa vào key animation chuyển trang.
const MENU_VIEW_PATHS = new Set(['/system/console', '/support']);

/**
 * Tạo key cho wrapper `.page-enter` dựa trên pathname (và `?view=` với các màn console)
 * để kích hoạt hiệu ứng chuyển cảnh đúng lúc khi đổi màn hình hoặc tab.
 */
function routeTransitionKey(pathname: string, search: string): string {
  const normalizedPath = pathname.replace(/\/$/, '') || '/';
  if (!MENU_VIEW_PATHS.has(normalizedPath)) return normalizedPath;
  const view = new URLSearchParams(search).get('view')?.trim() ?? '';
  return view ? `${normalizedPath}?view=${view}` : normalizedPath;
}

/**
 * Layout chính của không gian làm việc theo vai trò: hiển thị sidebar điều hướng,
 * trung tâm thông báo, menu tài khoản (hồ sơ, đổi mật khẩu, đăng xuất) và drawer truy cập bàn phím trên mobile.
 */
export function AppShell({
  role,
  zoneLabel,
  navAriaLabel,
  items,
  mainId = 'main-content',
  shellClassName,
  topBar,
  children,
}: AppShellProps) {
  const location = useLocation();
  const auth = useOptionalAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);

  // Tự động đóng mobile drawer mỗi khi người dùng điều hướng sang route hoặc query khác.
  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname, location.search]);

  // Khi mở mobile drawer: khóa cuộn nền, đặt focus vào nút đóng, hỗ trợ thoát bằng Escape và giữ focus trap bằng phím Tab.
  useEffect(() => {
    if (!menuOpen) return;
    const focusable = () =>
      Array.from(
        mobileMenuRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex="0"]',
        ) ?? [],
      );
    mobileCloseRef.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
      if (event.key === 'Tab') {
        const elements = focusable();
        const first = elements[0];
        const last = elements.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', closeOnEscape);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', closeOnEscape);
      document.body.style.overflow = previousOverflow;
    };
  }, [menuOpen]);

  const user = auth?.user ?? null;
  const initials = user ? computeInitials(user.displayName) : '';
  const roleLabel = roleDisplayLabels[role];

  const navigation = (
    <nav aria-label={navAriaLabel} className="role-nav">
      {items.map((item) => (
        <Link
          key={`${item.to}-${item.label}`}
          className={item.active ? 'active' : ''}
          aria-current={item.active ? 'page' : undefined}
          aria-label={item.ariaLabel}
          onClick={() => setMenuOpen(false)}
          to={item.to}
        >
          <span aria-hidden="true" className="role-nav-icon">
            {item.icon}
          </span>
          <span>{item.label}</span>
        </Link>
      ))}
    </nav>
  );

  const shellClasses = ['role-shell', 'app-shell', shellClassName]
    .filter(Boolean)
    .join(' ');

  const pageKey = routeTransitionKey(location.pathname, location.search);

  return (
    <div className={shellClasses}>
      <a className="skip-link" href={`#${mainId}`}>
        Bỏ qua đến nội dung chính
      </a>

      <aside className="role-sidebar">
        <div className="role-sidebar-inner">
          <div className="role-brand-block">
            <div className="role-brand">
              <Brand inverted />
            </div>
            <span className="role-zone-label">{zoneLabel}</span>
          </div>

          <div className="role-desktop-nav">{navigation}</div>

          {user ? (
            <>
              <span className="role-ai-slot" aria-hidden="true" />
              <div className="role-account-footer">
                <Dropdown
                  placement="topLeft"
                  trigger={['click']}
                  autoFocus
                  open={accountMenuOpen}
                  onOpenChange={setAccountMenuOpen}
                  menu={{
                    'aria-label': accountMenuAriaLabels[role],
                    items: [
                      {
                        key: 'email',
                        label: (
                          <div className="role-account-menu-header">
                            <strong>{user.displayName}</strong>
                            <span>{user.email}</span>
                          </div>
                        ),
                        disabled: true,
                      },
                      { type: 'divider' },
                      {
                        key: 'profile',
                        label: 'Hồ sơ tài khoản',
                        icon: <SettingOutlined />,
                      },
                      {
                        key: 'password',
                        label: 'Đổi mật khẩu',
                        icon: <LockOutlined />,
                      },
                      { type: 'divider' },
                      {
                        key: 'logout',
                        label: 'Đăng xuất',
                        icon: <LogoutOutlined />,
                        danger: true,
                      },
                    ],
                    onClick: ({ key }) => {
                      setAccountMenuOpen(false);
                      if (key === 'logout') void auth?.logout();
                      else
                        void navigate(
                          `${roleSettingsPath(user.role)}${key === 'password' ? '?password=change' : ''}`,
                        );
                    },
                  }}
                >
                  <button
                    type="button"
                    className="role-account-trigger"
                    aria-label={`Mở menu tài khoản ${initials} ${user.displayName}`}
                    aria-haspopup="menu"
                    aria-expanded={accountMenuOpen}
                    title={user.displayName}
                    onKeyDown={(event) => {
                      if (event.key === ' ') {
                        event.preventDefault();
                        setAccountMenuOpen((open) => !open);
                      }
                    }}
                  >
                    <span className="role-account-avatar" aria-hidden="true">
                      {initials}
                    </span>
                    <span className="role-account-identity">
                      <Tooltip placement="right" title={user.displayName}>
                        <strong title={user.displayName}>{user.displayName}</strong>
                      </Tooltip>
                      <span className="role-account-role">{roleLabel}</span>
                    </span>
                    <DownOutlined
                      className="role-account-chevron"
                      aria-hidden="true"
                    />
                  </button>
                </Dropdown>
                <NotificationCenter />
              </div>
            </>
          ) : null}

          <button
            ref={menuButtonRef}
            aria-controls="role-mobile-menu"
            aria-expanded={menuOpen}
            aria-label={menuOpen ? 'Đóng menu vai trò' : 'Mở menu vai trò'}
            className="mobile-menu-trigger role-menu-trigger"
            onClick={() => setMenuOpen((open) => !open)}
            type="button"
          >
            <MenuOutlined aria-hidden="true" />
            <span>Menu</span>
          </button>
        </div>
      </aside>

      {menuOpen ? (
        <>
          <button
            aria-label="Đóng menu vai trò"
            className="mobile-menu-backdrop"
            onClick={() => {
              setMenuOpen(false);
              menuButtonRef.current?.focus();
            }}
            type="button"
          />
          <div
            ref={mobileMenuRef}
            className="mobile-menu-panel role-mobile-menu"
            id="role-mobile-menu"
            role="dialog"
            aria-modal="true"
            aria-label="Menu điều hướng"
          >
            <div className="role-mobile-menu-header">
              <div className="role-brand-block">
                <Brand inverted />
                <span className="role-zone-label">{zoneLabel}</span>
              </div>
              <Button
                ref={mobileCloseRef}
                className="role-mobile-close"
                icon={<CloseOutlined aria-hidden="true" />}
                onClick={() => {
                  setMenuOpen(false);
                  menuButtonRef.current?.focus();
                }}
              >
                Đóng menu
              </Button>
            </div>

            <div className="role-mobile-menu-body">{navigation}</div>

            {user ? (
              <div className="mobile-menu-actions role-mobile-account">
                <div className="role-mobile-account-head">
                  <span className="role-account-avatar" aria-hidden="true">
                    {initials}
                  </span>
                  <div className="role-account-identity">
                    <strong title={user.displayName}>{user.displayName}</strong>
                    <span className="role-account-role">{roleLabel}</span>
                    <small title={user.email}>{user.email}</small>
                  </div>
                  <NotificationCenter />
                </div>
                <div className="role-mobile-account-buttons">
                  <Button
                    icon={<SettingOutlined aria-hidden="true" />}
                    onClick={() => {
                      setMenuOpen(false);
                      void navigate(roleSettingsPath(user.role));
                    }}
                  >
                    Hồ sơ tài khoản
                  </Button>
                  <Button
                    icon={<LockOutlined aria-hidden="true" />}
                    onClick={() => {
                      setMenuOpen(false);
                      void navigate(`${roleSettingsPath(user.role)}?password=change`);
                    }}
                  >
                    Đổi mật khẩu
                  </Button>
                  <Button
                    danger
                    icon={<LogoutOutlined aria-hidden="true" />}
                    onClick={() => {
                      setMenuOpen(false);
                      void auth?.logout();
                    }}
                  >
                    Đăng xuất
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </>
      ) : null}

      <div className="role-content-column">
        {topBar ? <div className="role-content-topbar">{topBar}</div> : null}
        <main className="role-main" id={mainId} tabIndex={-1}>
          <div className="role-main-container page-enter" key={pageKey}>
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
