import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { App } from '../../../EmuKey/frontend/src/presentation/app/App';

afterEach(cleanup);

function relativeLuminance(color: string): number {
  const normalized = color.trim();
  const channels = normalized.startsWith('#')
    ? normalized
        .slice(1)
        .match(/.{2}/g)
        ?.map((channel) => Number.parseInt(channel, 16))
    : normalized
        .match(/[\d.]+/g)
        ?.slice(0, 3)
        .map(Number);
  if (!channels || channels.length !== 3)
    throw new Error(`Unsupported color: ${color}`);
  const [red, green, blue] = channels.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

function contrastRatio(foreground: string, background: string): number {
  const first = relativeLuminance(foreground);
  const second = relativeLuminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

describe('high-contrast color system', () => {
  it('maps the approved UI Redesign v2 semantic palette into the application theme', () => {
    const { container } = render(<App initialEntries={['/buyer']} />);
    const theme = container.querySelector<HTMLElement>('.app-theme');
    expect(theme).toBeTruthy();

    expect({
      canvas: theme!.style.getPropertyValue('--canvas'),
      control: theme!.style.getPropertyValue('--control'),
      primary: theme!.style.getPropertyValue('--primary'),
      primarySurface: theme!.style.getPropertyValue('--primary-surface'),
      primaryBorder: theme!.style.getPropertyValue('--primary-border'),
      primaryText: theme!.style.getPropertyValue('--primary-text'),
      sidebar: theme!.style.getPropertyValue('--sidebar'),
      sidebarSelected: theme!.style.getPropertyValue('--sidebar-selected'),
      surface: theme!.style.getPropertyValue('--surface'),
      text: theme!.style.getPropertyValue('--text'),
      textSecondary: theme!.style.getPropertyValue('--text-secondary'),
    }).toEqual({
      canvas: '#F9FAFB',
      control: '#D1D5DB',
      primary: '#0F766E',
      primarySurface: '#F0FDFA',
      primaryBorder: '#CCFBF1',
      primaryText: '#115E59',
      sidebar: '#111827',
      sidebarSelected: '#1F2937',
      surface: '#FFFFFF',
      text: '#111827',
      textSecondary: '#4B5563',
    });
  });

  it('keeps small helper text comfortably above the AA minimum', () => {
    const { container } = render(<App initialEntries={['/buyer']} />);
    const theme = container.querySelector<HTMLElement>('.app-theme');
    expect(theme).toBeTruthy();

    expect(
      contrastRatio(
        theme!.style.getPropertyValue('--muted'),
        theme!.style.getPropertyValue('--surface'),
      ),
    ).toBeGreaterThanOrEqual(4.5);
  });
});
