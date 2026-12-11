/**
 * Tầng presentation/navigation: cấu hình deep linking (`emukey://`) và ánh xạ điều hướng từ push notification.
 * Chuyển đổi payload thông báo sang đúng màn hình đích trong `RootStackParamList`.
 */
import type { LinkingOptions } from '@react-navigation/native';

import type { MobileNotification } from '../../infrastructure/api/client';
import type { RootStackParamList } from './navigationTypes';

/** Cấu hình deep link cho phiên đã đăng nhập (chỉ mở các route được hỗ trợ qua URI `emukey://`). */
export const customerLinkingConfig: LinkingOptions<RootStackParamList> = {
  prefixes: ['emukey://'],
  config: {
    screens: {
      Licenses: 'licenses',
      Payment: 'payment/:orderId',
    },
  },
};

export interface NotificationNavigator {
  navigate<RouteName extends keyof RootStackParamList>(
    ...args: undefined extends RootStackParamList[RouteName]
      ? [screen: RouteName] | [screen: RouteName, params: RootStackParamList[RouteName]]
      : [screen: RouteName, params: RootStackParamList[RouteName]]
  ): void;
}

/**
 * Điều hướng người dùng tới màn hình tương ứng với `target` của thông báo (đơn hàng, bản quyền, hội thoại).
 * Nếu thiếu `id` hoặc loại đích không có màn hình riêng thì đưa về danh sách `Notifications`.
 */
export function openNotificationTarget(
  target: MobileNotification['target'],
  navigation: NotificationNavigator,
): void {
  if (!target?.id) {
    navigation.navigate('Notifications');
    return;
  }
  if (target.kind === 'ORDER') {
    navigation.navigate('OrderDetail', { id: target.id });
    return;
  }
  if (target.kind === 'LICENSE') {
    navigation.navigate('LicenseDetail', { licenseId: target.id });
    return;
  }
  if (target.kind === 'CONVERSATION') {
    navigation.navigate('ConversationThread', { conversationId: target.id });
    return;
  }
  // PAYMENT and SYSTEM targets stay on Notifications rather than guessing a route.
  navigation.navigate('Notifications');
}
