// UI primitive thẻ bề mặt (card container) trong tầng presentation,
// hỗ trợ 3 biến thể nền và trạng thái chọn/tương tác.
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { colors, radius, sizes, spacing } from '../../theme/tokens';

export type SurfaceCardVariant = 'default' | 'inverse' | 'accent';

export interface SurfaceCardProps {
  readonly children: ReactNode;
  readonly onPress?: () => void;
  readonly selected?: boolean;
  readonly variant?: SurfaceCardVariant;
  readonly style?: StyleProp<ViewStyle>;
  readonly accessibilityLabel?: string;
  readonly accessibilityHint?: string;
  readonly accessibilityState?: { selected?: boolean; disabled?: boolean };
  readonly testID?: string;
}

/**
 * Render `Pressable` có ripple và `accessibilityRole="button"` khi có `onPress`,
 * ngược lại render `View` tĩnh để không khai báo nhầm thành phần tương tác cho screen reader.
 */
export function SurfaceCard({
  children,
  onPress,
  selected = false,
  variant = 'default',
  style,
  accessibilityLabel,
  accessibilityHint,
  accessibilityState,
  testID,
}: SurfaceCardProps) {
  const variantStyle =
    variant === 'inverse'
      ? styles.inverse
      : variant === 'accent'
        ? styles.accent
        : null;

  const pressedStyle =
    variant === 'inverse'
      ? styles.inversePressed
      : variant === 'accent'
        ? styles.accentPressed
        : styles.pressed;

  const rippleColor =
    variant === 'inverse'
      ? colors.inverseBorder
      : variant === 'accent'
        ? colors.primaryBorder
        : colors.surfaceSelected;

  const cardStyle = [
    styles.card,
    variantStyle,
    selected ? styles.selected : null,
    style,
  ];

  if (onPress) {
    return (
      <Pressable
        accessibilityHint={accessibilityHint}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        accessibilityState={{ selected, ...accessibilityState }}
        android_ripple={{ color: rippleColor }}
        onPress={onPress}
        style={({ pressed }) => [
          ...cardStyle,
          styles.pressable,
          pressed ? pressedStyle : null,
        ]}
        testID={testID}
      >
        {children}
      </Pressable>
    );
  }

  return (
    <View style={cardStyle} testID={testID}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: radius.card,
    borderWidth: sizes.borderWidth,
    gap: spacing.sm,
    padding: spacing.md,
  },
  pressable: {
    overflow: 'hidden',
  },
  inverse: {
    backgroundColor: colors.inverseSurface,
    borderColor: colors.inverseBorder,
  },
  accent: {
    backgroundColor: colors.primarySurface,
    borderColor: colors.primaryBorder,
  },
  selected: {
    backgroundColor: colors.primarySurface,
    borderColor: colors.primary,
    borderWidth: 1.5,
  },
  pressed: {
    backgroundColor: colors.surfaceSelected,
  },
  inversePressed: {
    backgroundColor: colors.inverseBorder,
  },
  accentPressed: {
    backgroundColor: colors.primaryBorder,
  },
});
