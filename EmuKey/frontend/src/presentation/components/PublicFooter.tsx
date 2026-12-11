/**
 * Thành phần chân trang (footer) cho các màn hình công khai và hook điều hướng SPA trong tầng presentation.
 */
import type { MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { Brand } from './Brand';

/** Public routes, taken from the main navigation in SiteHeader. */
const footerLinks = [
  { to: '/catalog', label: 'Sản phẩm' },
  { to: '/verify', label: 'Xác minh' },
  { to: '/help', label: 'Tài liệu' },
] as const;

/**
 * Returns a click handler factory for antd `<Button href>` links: plain left clicks are routed
 * in-app (no full page reload) while modified clicks (new tab, new window) keep native behaviour.
 * The element stays an `<a href>` so its role and URL are unchanged.
 */
export function useInAppLinkClick() {
  const navigate = useNavigate();
  return (to: string) => (event: MouseEvent<HTMLElement>) => {
    // Chỉ chặn điều hướng mặc định khi click chuột trái thông thường; giữ nguyên hành vi mở tab/cửa sổ mới.
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    void navigate(to);
  };
}

/** Compact footer shared by every public screen (home, catalog, product, compare, help, verify, 404). */
export function PublicFooter() {
  return (
    <footer className="pub-footer">
      <div className="pub-footer-inner">
        <div className="pub-footer-brand">
          <Brand />
        </div>
        <nav aria-label="Liên kết cuối trang" className="pub-footer-nav">
          {footerLinks.map((link) => (
            <Link key={link.to} to={link.to}>
              {link.label}
            </Link>
          ))}
        </nav>
        <p className="pub-footer-copy">© 2026 EmuKey</p>
      </div>
    </footer>
  );
}
