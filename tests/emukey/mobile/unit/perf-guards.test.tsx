import { NavigationContext, type NavigationProp, type ParamListBase } from '@react-navigation/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect } from 'react';
import { AppState, Linking, Text } from 'react-native';

import { useCustomerSession } from '../../../../EmuKey/mobile/src/application/auth/useCustomerSession';
import {
  selectBuyerHomeMetrics,
  selectExpiringLicenses,
} from '../../../../EmuKey/mobile/src/application/home/homeSelectors';
import {
  DEFAULT_FOCUS_REFRESH_MIN_INTERVAL_MS,
  markFocusRefreshStale,
  resetFocusRefreshStaleForTests,
  useSafeFocusRefresh,
  useSafeIsFocused,
} from '../../../../EmuKey/mobile/src/application/navigation/useSafeFocusRefresh';
import {
  NotificationProvider,
  useNotifications,
  type NotificationContextValue,
} from '../../../../EmuKey/mobile/src/application/notifications/notificationContext';
import { usePaymentStatus } from '../../../../EmuKey/mobile/src/application/orders/usePaymentStatus';
import {
  getOrder,
  getPaymentRetryDecision,
  listLicenses,
  listNotifications,
  listPaymentHistory,
  markNotificationRead,
  type MobileLicense,
  type MobileNotification,
  type MobileNotificationPage,
  type MobileOrderDetail,
} from '../../../../EmuKey/mobile/src/infrastructure/api/client';
import { LicensesScreen } from '../../../../EmuKey/mobile/src/presentation/screens/licenses/LicensesScreen';

jest.mock('../../../../EmuKey/mobile/src/application/auth/useCustomerSession', () => ({
  useCustomerSession: jest.fn(),
}));

jest.mock('../../../../EmuKey/mobile/src/infrastructure/api/client', () => {
  const actual = jest.requireActual<
    typeof import('../../../../EmuKey/mobile/src/infrastructure/api/client')
  >('../../../../EmuKey/mobile/src/infrastructure/api/client');
  return {
    MobileApiError: actual.MobileApiError,
    createCheckout: jest.fn(),
    getLicense: jest.fn(),
    getOrder: jest.fn(),
    getPaymentRetryDecision: jest.fn(),
    listLicenses: jest.fn(),
    listNotifications: jest.fn(),
    listPaymentHistory: jest.fn(),
    markNotificationRead: jest.fn(),
  };
});

jest.mock('../../../../EmuKey/mobile/src/infrastructure/checkout-intent', () => ({
  clearCheckoutIntent: jest.fn().mockResolvedValue(undefined),
}));

const useCustomerSessionMock = jest.mocked(useCustomerSession);
const getOrderMock = jest.mocked(getOrder);
const getPaymentRetryDecisionMock = jest.mocked(getPaymentRetryDecision);
const listPaymentHistoryMock = jest.mocked(listPaymentHistory);
const listNotificationsMock = jest.mocked(listNotifications);
const markNotificationReadMock = jest.mocked(markNotificationRead);
const listLicensesMock = jest.mocked(listLicenses);

type NavEvent = 'focus' | 'blur';

function createMockNavigation(initialFocused = true) {
  let focused = initialFocused;
  const listeners: Record<NavEvent, Set<() => void>> = {
    focus: new Set(),
    blur: new Set(),
  };

  const navigation = {
    isFocused: () => focused,
    addListener: (event: string, cb: () => void) => {
      if (event === 'focus' || event === 'blur') {
        listeners[event].add(cb);
        return () => {
          listeners[event].delete(cb);
        };
      }
      return () => undefined;
    },
  } as unknown as NavigationProp<ParamListBase>;

  const emit = (event: NavEvent) => {
    focused = event === 'focus';
    for (const cb of [...listeners[event]]) {
      cb();
    }
  };

  return { navigation, emit };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('mobile performance and consistency guards (M1, M3, M4, M13)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetFocusRefreshStaleForTests();
    useCustomerSessionMock.mockReturnValue({
      user: {
        id: 'customer-1',
        email: 'buyer@example.com',
        displayName: 'Buyer One',
        role: 'CUSTOMER',
        status: 'ACTIVE',
      },
      isAuthenticated: true,
    } as ReturnType<typeof useCustomerSession>);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('M1: stops usePaymentStatus polling when the screen loses navigation focus', async () => {
    jest.useFakeTimers();
    jest.spyOn(Linking, 'addEventListener').mockReturnValue({ remove: jest.fn() } as never);
    jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
    jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() } as never);

    const waitingOrder = {
      id: 'order-m1',
      orderNumber: 'ORD-M1',
      orderStatus: 'WAITING_PAYMENT',
      orderType: 'NEW_PURCHASE',
      totalAmountVnd: 500_000,
    } as unknown as MobileOrderDetail;

    getOrderMock.mockResolvedValue(waitingOrder);
    getPaymentRetryDecisionMock.mockResolvedValue({
      allowed: true,
      canResume: false,
      reasonCode: null,
      retryAfterSeconds: null,
    } as never);
    listPaymentHistoryMock.mockResolvedValue([]);

    const { navigation, emit } = createMockNavigation(true);

    function PaymentPollingHarness() {
      const isFocused = useSafeIsFocused();
      const { order } = usePaymentStatus('order-m1', isFocused);
      return <Text>{order?.orderStatus ?? 'loading'}</Text>;
    }

    const view = await render(
      <NavigationContext.Provider value={navigation}>
        <PaymentPollingHarness />
      </NavigationContext.Provider>,
    );
    try {
      await flushMicrotasks();
      expect(getOrderMock).toHaveBeenCalledTimes(1);
      expect(listPaymentHistoryMock).toHaveBeenCalledWith({ orderId: 'order-m1' });

      // While focused, advancing 5s triggers another poll.
      await act(async () => {
        jest.advanceTimersByTime(5_000);
      });
      await flushMicrotasks();
      expect(getOrderMock).toHaveBeenCalledTimes(2);

      // After losing focus (navigation blur), advancing time triggers no more fetches.
      await act(async () => {
        emit('blur');
      });
      await act(async () => {
        jest.advanceTimersByTime(15_000);
      });
      await flushMicrotasks();
      expect(getOrderMock).toHaveBeenCalledTimes(2);

      // Regaining focus resumes polling on the next 5s interval.
      await act(async () => {
        emit('focus');
      });
      await act(async () => {
        jest.advanceTimersByTime(5_000);
      });
      await flushMicrotasks();
      expect(getOrderMock).toHaveBeenCalledTimes(3);
    } finally {
      await view.unmount();
      jest.useRealTimers();
    }
  });

  it('M3: ignores a stale notification poll that resolves after markRead', async () => {
    jest.useFakeTimers();
    jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() } as never);

    const notifX: MobileNotification = {
      id: 'notif-x',
      title: 'Order confirmed',
      content: 'Your license is ready.',
      isRead: false,
      createdAt: '2026-12-07T08:00:00.000Z',
      readAt: null,
      target: { kind: 'ORDER', id: 'order-1' },
    };
    const notifY: MobileNotification = {
      id: 'notif-y',
      title: 'Renewal reminder',
      content: 'Expires soon.',
      isRead: false,
      createdAt: '2026-12-07T07:00:00.000Z',
      readAt: null,
      target: null,
    };

    const stalePollDeferred = createDeferred<MobileNotificationPage>();
    const postReadSyncDeferred = createDeferred<MobileNotificationPage>();

    listNotificationsMock
      .mockResolvedValueOnce({
        items: [notifX, notifY],
        nextCursor: null,
        unreadCount: 2,
      })
      .mockImplementationOnce(() => stalePollDeferred.promise)
      .mockImplementationOnce(() => postReadSyncDeferred.promise);

    markNotificationReadMock.mockResolvedValue({
      ...notifX,
      isRead: true,
      readAt: '2026-12-07T09:00:00.000Z',
    });

    let latestCtx: NotificationContextValue | null = null;
    function Consumer() {
      const ctx = useNotifications();
      useEffect(() => {
        latestCtx = ctx;
      }, [ctx]);
      const itemX = ctx.items.find((item) => item.id === 'notif-x');
      return (
        <Text testID="notif-state">
          {`${itemX?.isRead ? 'read' : 'unread'}:${ctx.unreadCount}`}
        </Text>
      );
    }

    const view = await render(
      <NotificationProvider>
        <Consumer />
      </NotificationProvider>,
    );
    try {
      await flushMicrotasks();

      expect(screen.getByTestId('notif-state')).toHaveTextContent('unread:2');
      expect(listNotificationsMock).toHaveBeenCalledTimes(1);

      // Start background poll (call #2) and keep it pending.
      await act(async () => {
        jest.advanceTimersByTime(15_000);
      });
      expect(listNotificationsMock).toHaveBeenCalledTimes(2);

      // Mark item X as read while the stale poll is still in flight.
      await act(async () => {
        await latestCtx!.markRead('notif-x');
      });
      await flushMicrotasks();

      expect(screen.getByTestId('notif-state')).toHaveTextContent('read:1');
      expect(listNotificationsMock).toHaveBeenCalledTimes(3);

      // Now resolve the stale poll with item X still unread.
      await act(async () => {
        stalePollDeferred.resolve({
          items: [notifX, notifY],
          nextCursor: null,
          unreadCount: 2,
        });
      });
      await flushMicrotasks();

      // Item X must remain read and unreadCount must remain 1.
      expect(screen.getByTestId('notif-state')).toHaveTextContent('read:1');
      expect(latestCtx!.items.find((item) => item.id === 'notif-x')?.isRead).toBe(true);

      // Cleanly resolve the post-markRead sync poll as well.
      await act(async () => {
        postReadSyncDeferred.resolve({
          items: [{ ...notifX, isRead: true, readAt: '2026-12-07T09:00:00.000Z' }, notifY],
          nextCursor: null,
          unreadCount: 1,
        });
      });
      await flushMicrotasks();

      expect(screen.getByTestId('notif-state')).toHaveTextContent('read:1');
    } finally {
      await view.unmount();
      jest.useRealTimers();
    }
  });

  it('M4: throttles useSafeFocusRefresh within the cooldown window and allows mutation bypass', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-07T10:00:00.000Z'));

    const onRefresh = jest.fn();
    const { navigation, emit } = createMockNavigation(true);

    function FocusRefreshHarness() {
      useSafeFocusRefresh(onRefresh);
      return <Text>mounted</Text>;
    }

    const view = await render(
      <NavigationContext.Provider value={navigation}>
        <FocusRefreshHarness />
      </NavigationContext.Provider>,
    );
    try {
      // Initial mount focus is skipped (screen mount effect already fetches).
      await act(async () => {
        emit('focus');
      });
      expect(onRefresh).toHaveBeenCalledTimes(0);

      // First return focus after mount triggers a refresh.
      await act(async () => {
        emit('focus');
      });
      expect(onRefresh).toHaveBeenCalledTimes(1);

      // Second focus inside the cooldown window does NOT refetch.
      await act(async () => {
        jest.advanceTimersByTime(DEFAULT_FOCUS_REFRESH_MIN_INTERVAL_MS - 1_000);
        emit('focus');
      });
      expect(onRefresh).toHaveBeenCalledTimes(1);

      // Focus after the cooldown window elapses triggers a refetch.
      await act(async () => {
        jest.advanceTimersByTime(1_000);
        emit('focus');
      });
      expect(onRefresh).toHaveBeenCalledTimes(2);

      // A mutation bypasses the cooldown immediately on the next focus.
      await act(async () => {
        jest.advanceTimersByTime(1_000);
        markFocusRefreshStale();
        emit('focus');
      });
      expect(onRefresh).toHaveBeenCalledTimes(3);

      // Without another mutation, subsequent focus inside cooldown is throttled again.
      await act(async () => {
        jest.advanceTimersByTime(1_000);
        emit('focus');
      });
      expect(onRefresh).toHaveBeenCalledTimes(3);
    } finally {
      await view.unmount();
      jest.useRealTimers();
    }
  });

  it('M13: matches LicensesScreen active and expiring-within-30-days counts with Home selectors', async () => {
    const fixedNow = new Date('2026-12-07T00:00:00.000Z');
    jest.useFakeTimers({
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'nextTick',
      ],
    });
    jest.setSystemTime(fixedNow);

    const baseLicense: MobileLicense = {
      activationKeyTrustStatus: 'TRUSTED',
      activeDeviceCount: 1,
      deviceStateVersion: 1,
      confirmationCount: 6,
      createdAt: '2026-01-01T00:00:00.000Z',
      entitlementVersion: 1,
      expiresAt: '2027-06-01T00:00:00.000Z',
      finality: 'CHAIN_CONFIRMED',
      id: 'base',
      keyVersion: 1,
      maxActiveDevices: 3,
      originOrderId: 'order-base',
      periodStart: '2026-01-01T00:00:00.000Z',
      plan: { commitment: `0x${'11'.repeat(32)}`, name: 'Pro', version: 1 },
      productName: 'EmuKey Desktop',
      provider: { displayName: 'EmuKey' },
      publicLicenseId: 'EMU-BASE',
      status: 'ACTIVE',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const licenses: MobileLicense[] = [
      {
        ...baseLicense,
        id: 'lic-active-healthy',
        publicLicenseId: 'EMU-ACTIVE-HEALTHY',
        status: 'ACTIVE',
        finality: 'CHAIN_CONFIRMED',
        expiresAt: '2027-06-01T00:00:00.000Z',
      },
      {
        ...baseLicense,
        id: 'lic-active-expiring',
        publicLicenseId: 'EMU-ACTIVE-EXPIRING',
        status: 'ACTIVE',
        finality: 'CHAIN_CONFIRMED',
        expiresAt: '2026-12-20T00:00:00.000Z', // 13 days from fixedNow
      },
      {
        ...baseLicense,
        id: 'lic-active-expired',
        publicLicenseId: 'EMU-ACTIVE-EXPIRED',
        status: 'ACTIVE',
        finality: 'CHAIN_CONFIRMED',
        expiresAt: '2026-12-01T00:00:00.000Z', // already expired
      },
      {
        ...baseLicense,
        id: 'lic-reorged',
        publicLicenseId: 'EMU-REORGED',
        status: 'ACTIVE',
        finality: 'REORGED',
        activationKeyTrustStatus: 'UNTRUSTED_REORG',
        expiresAt: '2026-12-15T00:00:00.000Z',
      },
      {
        ...baseLicense,
        id: 'lic-projection-stale',
        publicLicenseId: 'EMU-PROJECTION-STALE',
        status: 'ACTIVE',
        finality: 'PROJECTION_STALE',
        expiresAt: '2026-12-18T00:00:00.000Z',
      },
      {
        ...baseLicense,
        id: 'lic-pending',
        publicLicenseId: 'EMU-PENDING',
        status: 'PENDING_ONCHAIN',
        finality: 'PENDING_FINALITY',
        activationKeyTrustStatus: 'PENDING_FINALITY',
        expiresAt: '2026-12-22T00:00:00.000Z',
      },
      {
        ...baseLicense,
        id: 'lic-suspended',
        publicLicenseId: 'EMU-SUSPENDED',
        status: 'SUSPENDED',
        expiresAt: '2026-12-25T00:00:00.000Z',
      },
      {
        ...baseLicense,
        id: 'lic-revoked',
        publicLicenseId: 'EMU-REVOKED',
        status: 'REVOKED',
        expiresAt: '2027-03-01T00:00:00.000Z',
      },
      {
        ...baseLicense,
        id: 'lic-provider-failed',
        publicLicenseId: 'EMU-PROVIDER-FAILED',
        status: 'ACTIVE',
        fulfillmentMode: 'PROVIDER_HANDOFF',
        providerDeliveryStatus: 'FAILED',
        expiresAt: '2026-12-19T00:00:00.000Z',
      },
    ];

    const homeMetrics = selectBuyerHomeMetrics([], licenses, fixedNow);
    const homeExpiring = selectExpiringLicenses(licenses, fixedNow);

    expect(homeMetrics.activeLicenses).toBe(2);
    expect(homeMetrics.licensesExpiringWithin30Days).toBe(1);
    expect(homeExpiring.map((item) => item.id)).toEqual(['lic-active-expiring']);

    listLicensesMock.mockResolvedValue(licenses);

    const view = await render(<LicensesScreen onOpenLicenseDetail={jest.fn()} />);
    try {
      await waitFor(() => {
        expect(
          screen.getByText(new RegExp(`Hiển thị ${licenses.length}/${licenses.length} bản quyền`)),
        ).toBeOnTheScreen();
      });

      // Switch to ACTIVE filter tab and confirm parity with homeMetrics.activeLicenses.
      await act(async () => {
        fireEvent.press(screen.getByRole('tab', { name: 'Đang hoạt động' }));
      });
      await waitFor(() => {
        expect(
          screen.getByText(
            new RegExp(`Hiển thị ${homeMetrics.activeLicenses}/${licenses.length} bản quyền`),
          ),
        ).toBeOnTheScreen();
      });
      expect(screen.getByText('EMU-ACTIVE-HEALTHY')).toBeOnTheScreen();
      expect(screen.getByText('EMU-ACTIVE-EXPIRING')).toBeOnTheScreen();
      expect(screen.queryByText('EMU-ACTIVE-EXPIRED')).toBeNull();
      expect(screen.queryByText('EMU-REORGED')).toBeNull();
      expect(screen.queryByText('EMU-PROJECTION-STALE')).toBeNull();
      expect(screen.queryByText('EMU-PENDING')).toBeNull();
      expect(screen.queryByText('EMU-SUSPENDED')).toBeNull();
      expect(screen.queryByText('EMU-REVOKED')).toBeNull();
      expect(screen.queryByText('EMU-PROVIDER-FAILED')).toBeNull();

      // Switch to Expiring filter tab and confirm parity with homeMetrics.licensesExpiringWithin30Days.
      await act(async () => {
        fireEvent.press(screen.getByRole('tab', { name: 'Sắp hết hạn' }));
      });
      await waitFor(() => {
        expect(
          screen.getByText(
            new RegExp(
              `Hiển thị ${homeMetrics.licensesExpiringWithin30Days}/${licenses.length} bản quyền`,
            ),
          ),
        ).toBeOnTheScreen();
      });
      expect(screen.getByText('EMU-ACTIVE-EXPIRING')).toBeOnTheScreen();
      expect(screen.queryByText('EMU-ACTIVE-HEALTHY')).toBeNull();
      expect(screen.queryByText('EMU-ACTIVE-EXPIRED')).toBeNull();
      expect(screen.queryByText('EMU-REORGED')).toBeNull();
      expect(screen.queryByText('EMU-PROJECTION-STALE')).toBeNull();
    } finally {
      await view.unmount();
      jest.useRealTimers();
    }
  });
});
