import type { Product } from './product';

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('vi')
    .replaceAll('đ', 'd')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function withinOneEdit(left: string, right: string): boolean {
  const [shorter, longer] = left.length > right.length ? [right, left] : [left, right];
  if (longer.length - shorter.length > 1) return false;
  let first = 0;
  while (first < shorter.length && shorter[first] === longer[first]) first++;
  if (shorter.length !== longer.length) return shorter.slice(first) === longer.slice(first + 1);
  return shorter.slice(first + 1) === longer.slice(first + 1) ||
    (shorter[first] === longer[first + 1] && shorter[first + 1] === longer[first] &&
      shorter.slice(first + 2) === longer.slice(first + 2));
}

export function rankCatalogProducts(products: readonly Product[], query: string): Product[] {
  if (!query.trim()) return [...products];
  const normalized = normalize(query);
  if (!normalized) return [];
  const terms = normalized.split(' ');
  return products.flatMap((product) => {
    const name = normalize(product.name);
    const code = normalize(product.slug);
    const identityWords = `${name} ${code}`.split(' ');
    const description = normalize(`${product.providerDisplayName ?? ''} ${product.summary}`);
    const descriptionWords = description.split(' ');
    let rank: number;
    if (name === normalized || code === normalized) rank = 0;
    else if (name.startsWith(normalized) || code.startsWith(normalized)) rank = 1;
    else if (name.includes(normalized) || code.includes(normalized) ||
      terms.every((term) => identityWords.some((word) => word.startsWith(term)))) rank = 2;
    else if (terms.every((term) => identityWords.some((word) =>
      word.startsWith(term) || (term.length >= 3 && word.length >= 3 && withinOneEdit(term, word))))) rank = 3;
    else if (description.includes(normalized) || terms.every((term) =>
      identityWords.some((word) => word.startsWith(term)) ||
      descriptionWords.some((word) => word.startsWith(term)))) rank = 4;
    else return [];
    return [{ product, rank }];
  }).sort((left, right) => left.rank - right.rank).map(({ product }) => product);
}
