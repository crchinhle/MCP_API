// Hook chặn rời màn hình khi người dùng còn thay đổi chưa lưu, phối hợp React Navigation và nút Back vật lý Android ở tầng application.
import {
  useIsFocused,
  useNavigation,
  usePreventRemove,
  type NavigationAction,
} from '@react-navigation/native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler } from 'react-native';

export interface UseUnsavedChangesGuardOptions {
  readonly enabled: boolean;
  readonly isFocused?: boolean;
  readonly onBack?: () => void;
  readonly onRequestDiscard: () => void;
  readonly onBlurReset?: () => void;
}

/**
 * Protects a focused screen with unsaved edits using React Navigation's
 * native-stack-compatible `usePreventRemove` alongside focus-scoped Android
 * hardware Back handling.
 *
 * Must be called unconditionally inside a NavigationContainer screen.
 */
export function useUnsavedChangesGuard({
  enabled,
  isFocused,
  onBack,
  onRequestDiscard,
  onBlurReset,
}: UseUnsavedChangesGuardOptions) {
  const navigation = useNavigation();
  const navFocused = useIsFocused();
  const effectiveFocused = typeof isFocused === 'boolean' ? isFocused : navFocused;

  const [discarding, setDiscarding] = useState(false);
  const pendingActionRef = useRef<NavigationAction | null>(null);
  const requestDiscardRef = useRef(onRequestDiscard);
  const blurResetRef = useRef(onBlurReset);

  requestDiscardRef.current = onRequestDiscard;
  blurResetRef.current = onBlurReset;

  // Chỉ chặn điều hướng khi có thay đổi chưa lưu, màn hình đang focus và người dùng chưa xác nhận hủy bỏ.
  const shouldPrevent = Boolean(enabled && effectiveFocused && !discarding);

  usePreventRemove(shouldPrevent, ({ data }) => {
    // Lưu lại hành động điều hướng bị chặn để thực thi tiếp nếu người dùng chọn rời đi.
    pendingActionRef.current = data.action;
    requestDiscardRef.current();
  });

  useEffect(() => {
    if (!effectiveFocused || !enabled) {
      pendingActionRef.current = null;
      setDiscarding(false);
      if (!effectiveFocused) {
        blurResetRef.current?.();
      }
    }
  }, [effectiveFocused, enabled]);

  useEffect(() => {
    if (!shouldPrevent || !onBack) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      requestDiscardRef.current();
      return true;
    });
    return () => subscription?.remove?.();
  }, [onBack, shouldPrevent]);

  useEffect(() => {
    // Sau khi `discarding` bật (usePreventRemove đã gỡ chặn), phát lại action điều hướng đã lưu hoặc gọi onBack.
    if (!discarding) return;
    const pendingAction = pendingActionRef.current;
    pendingActionRef.current = null;
    if (pendingAction) {
      navigation.dispatch(pendingAction);
    } else {
      onBack?.();
    }
  }, [discarding, navigation, onBack]);

  const cancelDiscard = useCallback(() => {
    pendingActionRef.current = null;
    setDiscarding(false);
  }, []);

  const confirmDiscard = useCallback(() => {
    setDiscarding(true);
  }, []);

  return {
    cancelDiscard,
    confirmDiscard,
    isFocused: effectiveFocused,
  };
}
