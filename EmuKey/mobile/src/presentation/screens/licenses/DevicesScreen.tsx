/**
 * Màn hình quản lý danh sách thiết bị liên kết với một bản quyền trong tầng presentation.
 * Hỗ trợ đổi tên gợi nhớ cho thiết bị và gửi email xác nhận thu hồi quyền truy cập từ xa.
 */
import { memo, useCallback, useEffect, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';

import {
  useLicenseDetail,
  useLicenseDevicesList,
} from '../../../application/licenses/useLicenses';
import type { MobileDevice } from '../../../infrastructure/api/client';
import { AppHeader } from '../../components/layout/AppHeader';
import { Screen } from '../../components/layout/Screen';
import { AppButton } from '../../components/ui/AppButton';
import { AppText } from '../../components/ui/AppText';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { FeedbackState } from '../../components/ui/FeedbackState';
import { FormField } from '../../components/ui/FormField';
import { InlineNotice } from '../../components/ui/InlineNotice';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { SurfaceCard } from '../../components/ui/SurfaceCard';
import { formatDateTimeVi } from '../../formatters';
import { colors, spacing } from '../../theme/tokens';

interface DeviceCardProps {
  readonly device: MobileDevice;
  readonly isSavingThis: boolean;
  readonly anySaving: boolean;
  readonly sendingAction: boolean;
  readonly onRename: (deviceId: string, displayName: string) => Promise<boolean>;
  readonly onRequestRevoke: (target: { id: string; label: string }) => void;
}

/**
 * Thẻ hiển thị một thiết bị đã kích hoạt kèm form đổi tên và nút yêu cầu thu hồi từ xa, được memo hóa cho FlatList.
 */
const DeviceCard = memo(function DeviceCard({
  device,
  isSavingThis,
  anySaving,
  sendingAction,
  onRename,
  onRequestRevoke,
}: DeviceCardProps) {
  const [draftName, setDraftName] = useState(device.displayName ?? '');

  // Đồng bộ lại giá trị ô nhập khi tên thiết bị được cập nhật từ server sau lần làm mới hoặc đổi tên.
  useEffect(() => {
    setDraftName(device.displayName ?? '');
  }, [device.displayName, device.id]);

  const isActive = device.status === 'ACTIVE';
  const displayLabel = device.displayName || device.deviceRef;

  return (
    <SurfaceCard>
      <View style={styles.deviceHeader}>
        <View style={styles.deviceTitleCol}>
          <AppText variant="cardTitle">{displayLabel}</AppText>
          <AppText tone="muted" variant="secondary">
            {device.platform ?? 'Chưa rõ nền tảng'} · {device.deviceRef}
          </AppText>
        </View>
        <StatusBadge
          label={isActive ? 'Đang hoạt động' : 'Đã thu hồi'}
          tone={isActive ? 'success' : 'neutral'}
        />
      </View>

      <AppText tone="secondary" variant="secondary">
        Kích hoạt: {formatDateTimeVi(device.activatedAt)}
        {device.revokedAt ? ` · Thu hồi: ${formatDateTimeVi(device.revokedAt)}` : ''}
      </AppText>

      <FormField
        editable={!isSavingThis}
        label="Tên thiết bị"
        maxLength={80}
        onChangeText={setDraftName}
        placeholder="Đặt tên gợi nhớ (tối đa 80 ký tự)"
        value={draftName}
      />

      <View style={styles.deviceActions}>
        <AppButton
          disabled={
            anySaving ||
            draftName.trim() === (device.displayName ?? '').trim()
          }
          label="Lưu tên thiết bị"
          loading={isSavingThis}
          onPress={() => void onRename(device.id, draftName)}
          variant="secondary"
        />
        {isActive ? (
          <AppButton
            disabled={sendingAction}
            label="Thu hồi từ xa"
            onPress={() =>
              onRequestRevoke({ id: device.id, label: displayLabel })
            }
            variant="tertiary"
          />
        ) : null}
      </View>
    </SurfaceCard>
  );
});

export interface DevicesScreenProps {
  readonly licenseId: string;
  readonly onBack: () => void;
}

/**
 * Hiển thị danh sách thiết bị đang liên kết của `licenseId`, cho phép đổi tên hoặc gửi email thu hồi thiết bị.
 * Nếu bản quyền thuộc chế độ `PROVIDER_HANDOFF`, hiển thị thông báo chuyển quyền quản lý sang nhà cung cấp thay vì gọi danh sách thiết bị.
 */
export function DevicesScreen({ licenseId, onBack }: DevicesScreenProps) {
  const {
    license,
    loading: licenseLoading,
    error: licenseError,
    refreshError: licenseRefreshError,
    sendingAction,
    actionMessage,
    actionError,
    sendEmailAction,
    reload: reloadLicense,
  } = useLicenseDetail(licenseId);

  // Bỏ qua truy vấn danh sách thiết bị khi nhà cung cấp tự quản lý thiết bị bên ngoài hệ thống.
  const isProviderManaged = license?.fulfillmentMode === 'PROVIDER_HANDOFF';
  const devicesState = useLicenseDevicesList(licenseId, !isProviderManaged);

  const [refreshing, setRefreshing] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<{
    id: string;
    label: string;
  } | null>(null);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([reloadLicense(), devicesState.reload()]);
    } finally {
      setRefreshing(false);
    }
  }, [devicesState.reload, reloadLicense]);

  const anySaving = Boolean(devicesState.savingDeviceId);
  const renderDeviceItem = useCallback(
    ({ item }: { item: MobileDevice }) => (
      <DeviceCard
        anySaving={anySaving}
        device={item}
        isSavingThis={devicesState.savingDeviceId === item.id}
        onRename={devicesState.renameDevice}
        onRequestRevoke={setRevokeTarget}
        sendingAction={sendingAction}
      />
    ),
    [anySaving, devicesState.renameDevice, devicesState.savingDeviceId, sendingAction],
  );

  if (licenseLoading && !license) {
    return (
      <Screen header={<AppHeader onBack={onBack} title="Quản lý thiết bị" />}>
        <FeedbackState mode="loading" title="Đang tải thông tin bản quyền..." />
      </Screen>
    );
  }

  if (licenseError || !license) {
    return (
      <Screen header={<AppHeader onBack={onBack} title="Quản lý thiết bị" />}>
        <FeedbackState
          actionLabel="Thử lại"
          mode="error"
          onAction={() => void reloadLicense()}
          title={licenseError ?? 'Không tìm thấy bản quyền.'}
        />
      </Screen>
    );
  }

  if (isProviderManaged) {
    return (
      <Screen header={<AppHeader onBack={onBack} title="Quản lý thiết bị" />}>
        <InlineNotice
          message={`Gói này cho phép tối đa ${license.maxActiveDevices} thiết bị và do nhà cung cấp quản lý trực tiếp trong sản phẩm của họ.`}
          title="Nhà cung cấp quản lý thiết bị"
          tone="info"
        />
      </Screen>
    );
  }

  const listHeader = (
    <View style={styles.listHeader}>
      <SurfaceCard>
        <AppText variant="cardTitle">{license.productName}</AppText>
        <AppText tone="secondary" variant="secondary">
          Đang sử dụng {license.activeDeviceCount}/{license.maxActiveDevices} thiết bị
        </AppText>
      </SurfaceCard>

      {licenseRefreshError ? (
        <InlineNotice
          actionLabel="Thử lại"
          message={licenseRefreshError}
          onAction={() => void reloadLicense()}
          tone="warning"
        />
      ) : null}

      {devicesState.error && devicesState.devices.length > 0 ? (
        <InlineNotice
          actionLabel="Thử lại"
          message={devicesState.error}
          onAction={() => void devicesState.reload()}
          tone="warning"
        />
      ) : null}

      {actionMessage ? <InlineNotice message={actionMessage} tone="success" /> : null}
      {actionError ? <InlineNotice message={actionError} tone="error" /> : null}
      {devicesState.saveError ? (
        <InlineNotice message={devicesState.saveError} tone="error" />
      ) : null}
    </View>
  );

  const listEmpty =
    devicesState.loading && devicesState.devices.length === 0 ? (
      <FeedbackState mode="loading" title="Đang tải danh sách thiết bị..." />
    ) : devicesState.error && devicesState.devices.length === 0 ? (
      <FeedbackState
        actionLabel="Thử lại"
        mode="error"
        onAction={() => void devicesState.reload()}
        title={devicesState.error}
      />
    ) : (
      <FeedbackState
        description="Các thiết bị đã kích hoạt bằng mã bản quyền sẽ xuất hiện tại đây."
        icon="device"
        mode="empty"
        title="Chưa có thiết bị liên kết"
      />
    );

  return (
    <Screen
      header={
        <AppHeader
          onBack={onBack}
          title="Thiết bị liên kết"
          trailing={
            <AppButton
              icon="refresh"
              label="Làm mới"
              onPress={() => void devicesState.reload()}
              variant="tertiary"
            />
          }
        />
      }
      keyboardAware
      padded={false}
      scroll="none"
    >
      <FlatList
        contentContainerStyle={styles.listContent}
        data={devicesState.devices}
        keyboardShouldPersistTaps="handled"
        keyExtractor={(item) => item.id}
        ListEmptyComponent={listEmpty}
        ListHeaderComponent={listHeader}
        refreshControl={
          <RefreshControl
            colors={[colors.primary]}
            onRefresh={() => void handleRefresh()}
            refreshing={refreshing}
            tintColor={colors.primary}
          />
        }
        renderItem={renderDeviceItem}
      />

      <ConfirmDialog
        body={`Gửi email xác nhận thu hồi quyền truy cập của thiết bị "${revokeTarget?.label ?? ''}"? Sau khi xác nhận liên kết trong email, thiết bị này sẽ bị ngắt quyền sử dụng.`}
        cancelLabel="Giữ thiết bị"
        confirmLabel="Gửi email xác nhận thu hồi"
        danger
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => {
          const target = revokeTarget;
          if (!target) return;
          void sendEmailAction('REMOTE_REVOKE_DEVICE', target.id).then((ok) => {
            if (ok) setRevokeTarget(null);
          });
        }}
        pending={sendingAction}
        title="Thu hồi thiết bị qua email"
        visible={Boolean(revokeTarget)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  listContent: {
    flexGrow: 1,
    gap: spacing.md,
    padding: spacing.md,
  },
  listHeader: {
    gap: spacing.md,
  },
  deviceHeader: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    justifyContent: 'space-between',
  },
  deviceTitleCol: {
    flex: 1,
    gap: spacing.xxs,
    minWidth: 160,
  },
  deviceActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
});
