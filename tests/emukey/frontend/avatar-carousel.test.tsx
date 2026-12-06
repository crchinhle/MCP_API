import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';

import { Brand } from '../../../EmuKey/frontend/src/presentation/components/Brand';
import { UserAvatar, computeInitials } from '../../../EmuKey/frontend/src/presentation/components/Avatar';
import { SiteHeader } from '../../../EmuKey/frontend/src/presentation/components/SiteHeader';
import { AuthProvider } from '../../../EmuKey/frontend/src/application/auth/authContext';
import { antTheme, themeCssVariables } from '../../../EmuKey/frontend/src/presentation/theme';
import { ConfigProvider } from 'antd';

afterEach(cleanup);

const cssText = readFileSync('src/presentation/styles.css', 'utf8');
const homeScreenText = readFileSync('src/presentation/screens/PublicHomeScreen.tsx', 'utf8');
// Redesign v2.1 moved the public home styles out of the screen into the public stylesheet.
const publicCssText = readFileSync('src/presentation/styles/public.css', 'utf8');

describe('Avatar and brand separation', () => {
  it('brand wordmark uses Bricolage Grotesque and points to public home', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <Brand />
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: 'Về trang chủ EmuKey' });
    expect(link.getAttribute('href')).toBe('/');
    expect(link.textContent).toContain('EmuKey');
    expect(cssText.match(/\.brand-wordmark\s*\{([^}]*)\}/)?.[1]).toContain('Bricolage Grotesque Variable');
  });

  it('user avatar uses sans-serif and not a script font', () => {
    render(<UserAvatar name="Minh An" />);
    const initials = screen.getByText('MA');
    expect(initials.className).toContain('user-avatar-initials');
    expect(cssText).toContain('.user-avatar-initials');
    const start = cssText.indexOf('.user-avatar-initials');
    const block = cssText.slice(start, start + 400);
    expect(block).toContain('Inter Variable');
    expect(block).not.toContain('Great Vibes');
  });

  it('computes initials for one and multiple words', () => {
    expect(computeInitials('Minh An')).toBe('MA');
    expect(computeInitials('Minh')).toBe('M');
    expect(computeInitials('')).toBe('?');
  });
});

describe('Public Home hero and carousel', () => {
  it('uses a large introduction section without the compact trust-card row', () => {
    expect(homeScreenText).toContain('public-home-hero-flow');
    expect(homeScreenText).toContain('public-home-introduction');
    expect(homeScreenText).toContain('Quy trình cấp phép');
    expect(homeScreenText).toContain('EmuKey là nền tảng');
    expect(publicCssText).toContain('.public-home-introduction {');
    expect(homeScreenText).not.toContain('Bắt đầu cùng EmuKey');
    expect(homeScreenText).not.toContain('public-home-trust-grid');
    expect(homeScreenText).not.toContain('Xem tất cả sản phẩm');
  });

  it('hero has compact padding without a large min-height', () => {
    expect(homeScreenText).toContain('className="pub-home-hero"');
    const heroBlock = publicCssText.match(/\.pub-home-hero\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(heroBlock).toContain('padding-block: 16px');
    expect(heroBlock).not.toContain('min-height');
  });

  it('has reduced motion CSS to disable transitions', () => {
    const reducedMotionStart = publicCssText.indexOf('prefers-reduced-motion: reduce');
    expect(reducedMotionStart).toBeGreaterThan(-1);
    const reducedMotionBlock = publicCssText.slice(reducedMotionStart, reducedMotionStart + 600);
    expect(reducedMotionBlock).toContain('.public-home-track');
    expect(reducedMotionBlock).toContain('transition: none');
  });

  it('provides manual prev/next controls without autoplay or a pause button', () => {
    expect(homeScreenText).toContain('className="public-home-arrow"');
    expect(publicCssText).toContain('.public-home-arrow {');
    expect(homeScreenText).not.toContain('public-home-pause');
    expect(publicCssText).not.toContain('.public-home-pause');
    expect(homeScreenText).not.toContain('setInterval');
  });
});

describe('Public header brand navigation', () => {
  it('keeps the desktop navigation and account actions in one right-aligned row', () => {
    const layoutStart = cssText.indexOf('.site-header-right {');
    const layoutEnd = cssText.indexOf('}', layoutStart);
    const layoutBlock = cssText.slice(layoutStart, layoutEnd);

    expect(layoutStart).toBeGreaterThan(-1);
    expect(layoutBlock).toContain('display: flex');
    expect(layoutBlock).toContain('margin-left: auto');
    expect(layoutBlock).toContain('flex-wrap: nowrap');
  });

  it('brand navigates to home when logged out', () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AuthProvider skipBootstrap>
          <ConfigProvider theme={antTheme}>
            <div className="app-theme" style={themeCssVariables}>
              <MemoryRouter initialEntries={['/products']}>
                <SiteHeader />
              </MemoryRouter>
            </div>
          </ConfigProvider>
        </AuthProvider>
      </QueryClientProvider>,
    );
    const home = screen.getByRole('link', { name: 'Trang chủ' });
    expect(home.getAttribute('href')).toBe('/');
  });
});
