import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { ProductCard } from '../../../EmuKey/frontend/src/presentation/components/ProductCard';
import type { Product } from '../../../EmuKey/frontend/src/domain/product';

afterEach(cleanup);

const baseProduct: Product = {
  slug: 'securedesk-pro',
  name: 'SecureDesk Pro',
  summary: 'Bảo vệ phần mềm desktop và xác minh bản quyền.',
  imageUrl: 'https://cdn.example.test/securedesk.png',
  tone: 'brand',
  plans: [
    {
      id: 'plan-10',
      name: '10 thiết bị',
      priceVnd: 1_200_000,
      maxActiveDevices: 10,
    },
  ],
};

describe('ProductCard', () => {
  it('renders an image when imageUrl is provided and falls back to monogram on error', () => {
    render(
      <MemoryRouter>
        <ProductCard product={baseProduct} to="/products/securedesk-pro" />
      </MemoryRouter>,
    );

    const img = screen.getByRole('img', { name: 'Minh họa SecureDesk Pro' });
    expect(img.tagName).toBe('IMG');
    expect(img.getAttribute('src')).toBe('https://cdn.example.test/securedesk.png');
    expect(document.querySelector('.product-artwork-monogram')).toBeNull();

    fireEvent.error(img);

    const fallback = screen.getByRole('img', { name: 'Minh họa SecureDesk Pro' });
    expect(fallback.tagName).toBe('DIV');
    expect(document.querySelector('.product-artwork-monogram')?.textContent).toBe('SD');
  });
});
