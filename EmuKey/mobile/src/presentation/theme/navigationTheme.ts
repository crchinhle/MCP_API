/**
 * Tầng presentation/theme: ánh xạ design tokens của EmuKey sang đối tượng `Theme` cho React Navigation.
 * Giữ màu nền, màu nhấn và bộ font đồng nhất giữa container điều hướng và các màn hình.
 */
import { DefaultTheme, type Theme } from '@react-navigation/native';

import { colors, fontFamilies } from './tokens';

/** Theme sáng mặc định dùng cho cả `PublicNavigator` và `RootNavigator`. */
export const mobileNavigationTheme: Theme = {
  ...DefaultTheme,
  dark: false,
  colors: {
    ...DefaultTheme.colors,
    primary: colors.primary,
    background: colors.canvas,
    card: colors.surface,
    text: colors.text,
    border: colors.border,
    notification: colors.errorText,
  },
  // Đặt fontWeight='normal' vì từng biến thể Inter đã là file font riêng, tránh Android/iOS tổng hợp đậm giả.
  fonts: {
    regular: {
      fontFamily: fontFamilies.regular,
      fontWeight: 'normal',
    },
    medium: {
      fontFamily: fontFamilies.medium,
      fontWeight: 'normal',
    },
    bold: {
      fontFamily: fontFamilies.semibold,
      fontWeight: 'normal',
    },
    heavy: {
      fontFamily: fontFamilies.bold,
      fontWeight: 'normal',
    },
  },
};
