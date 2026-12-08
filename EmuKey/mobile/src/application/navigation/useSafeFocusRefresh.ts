import { NavigationContext } from '@react-navigation/native';
import { useContext, useEffect, useRef, useState } from 'react';

export const DEFAULT_FOCUS_REFRESH_MIN_INTERVAL_MS = 20_000;

let focusRefreshInvalidationVersion = 0;

/**
 * Call after mutations (checkout, cancel, device rename, support creation, etc.)
 * so returning to a list/summary screen bypasses the focus-refresh cooldown once.
 */
export function markFocusRefreshStale(): void {
  focusRefreshInvalidationVersion += 1;
}

export function resetFocusRefreshStaleForTests(): void {
  focusRefreshInvalidationVersion = 0;
}

/**
 * Safely tracks React Navigation focus state.
 * Defaults to `true` when rendered outside a NavigationContainer (e.g. unit tests).
 */
export function useSafeIsFocused(): boolean {
  const navigation = useContext(NavigationContext);
  const [isFocused, setIsFocused] = useState<boolean>(() =>
    navigation?.isFocused ? navigation.isFocused() : true,
  );

  useEffect(() => {
    if (!navigation?.addListener) {
      setIsFocused(true);
      return undefined;
    }
    if (navigation.isFocused) {
      setIsFocused(navigation.isFocused());
    }
    const unsubFocus = navigation.addListener('focus', () => {
      setIsFocused(true);
    });
    const unsubBlur = navigation.addListener('blur', () => {
      setIsFocused(false);
    });
    return () => {
      unsubFocus?.();
      unsubBlur?.();
    };
  }, [navigation]);

  return isFocused;
}

export interface SafeFocusRefreshOptions {
  readonly minIntervalMs?: number;
}

/**
 * Refetches data when a mounted screen regains navigation focus, throttled by
 * `minIntervalMs` (default 20s) unless a mutation called `markFocusRefreshStale()`.
 * Safely acts as a no-op when rendered outside a NavigationContainer.
 */
export function useSafeFocusRefresh(
  onFocusRefresh: () => void,
  options?: SafeFocusRefreshOptions,
): void {
  const navigation = useContext(NavigationContext);
  const callbackRef = useRef(onFocusRefresh);
  const skippedInitialRef = useRef(false);
  const lastRefreshAtRef = useRef<number | null>(null);
  const seenInvalidationRef = useRef<number>(focusRefreshInvalidationVersion);
  const minIntervalMs = options?.minIntervalMs ?? DEFAULT_FOCUS_REFRESH_MIN_INTERVAL_MS;

  callbackRef.current = onFocusRefresh;

  useEffect(() => {
    if (!navigation?.addListener) return undefined;
    const unsubscribe = navigation.addListener('focus', () => {
      const now = Date.now();
      if (!skippedInitialRef.current) {
        skippedInitialRef.current = true;
        seenInvalidationRef.current = focusRefreshInvalidationVersion;
        return;
      }
      const hasMutation = focusRefreshInvalidationVersion !== seenInvalidationRef.current;
      if (
        !hasMutation &&
        lastRefreshAtRef.current !== null &&
        now - lastRefreshAtRef.current < minIntervalMs
      ) {
        return;
      }
      lastRefreshAtRef.current = now;
      seenInvalidationRef.current = focusRefreshInvalidationVersion;
      callbackRef.current();
    });
    return unsubscribe;
  }, [minIntervalMs, navigation]);
}
