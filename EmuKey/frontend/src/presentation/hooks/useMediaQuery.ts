/**
 * Tầng presentation: Custom hook theo dõi trạng thái CSS media query theo thời gian thực.
 */
import { useCallback, useSyncExternalStore } from 'react';

/**
 * Trả về `true` nếu viewport hiện tại khớp với CSS media query truyền vào.
 * Dùng `useSyncExternalStore` để tránh rách trạng thái khi concurrent render và fallback `false` ở môi trường không có `window.matchMedia`.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return () => undefined;
      }
      const media = window.matchMedia(query);
      media.addEventListener('change', notify);
      return () => media.removeEventListener('change', notify);
    },
    [query],
  );

  const getSnapshot = useCallback(
    () =>
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia(query).matches
        : false,
    [query],
  );

  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
