// Component layout khung màn hình xử lý bàn phím ảo trong tầng presentation,
// dùng cho màn hình chat hoặc nhập liệu cần đẩy toàn bộ nội dung lên khi mở bàn phím.
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';

import { colors } from '../../theme/tokens';

export interface KeyboardScreenProps {
  readonly children: ReactNode;
  readonly edges?: readonly Edge[];
  readonly header?: ReactNode;
  readonly keyboardVerticalOffset?: number;
  readonly style?: StyleProp<ViewStyle>;
}

/**
 * Bọc `SafeAreaView` và `KeyboardAvoidingView` cho màn hình nhập liệu;
 * mặc định bù `keyboardVerticalOffset = 64` trên iOS cho thanh header và dùng `padding` (iOS) / `height` (Android).
 */
export function KeyboardScreen({
  children,
  edges = [],
  header,
  keyboardVerticalOffset = Platform.OS === 'ios' ? 64 : 0,
  style,
}: KeyboardScreenProps) {
  return (
    <SafeAreaView edges={[...edges]} style={[styles.root, style]}>
      {header}
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={keyboardVerticalOffset}
        style={styles.flex}
      >
        {children}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    backgroundColor: colors.canvas,
    flex: 1,
  },
  flex: {
    flex: 1,
  },
});
