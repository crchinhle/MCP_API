/**
 * Mục quản lý danh sách thiết bị kích hoạt trong trang chi tiết bản quyền của người mua (tầng presentation).
 * Hỗ trợ cả bản quyền do EmuKey quản lý trực tiếp lẫn bản quyền bàn giao qua nhà cung cấp (`PROVIDER_HANDOFF`).
 */
import { Alert, Button, Input, Modal, Table } from 'antd';
import { useState } from 'react';

import { requestJson } from '../../../application/auth/authContext';
import {
  licenseStatusLabel,
  useLicenseDevices,
  useProviderActivationDetail,
  useRequestLicensingActionVerification,
} from '../../../application/licenses/licenseQueries';
import type { LicenseDeviceDto, LicenseProjectionDto } from '../../../infrastructure/api/generated';
import { paginationTextControls } from '../../theme';
import { ProviderRegisteredDevices } from '../ProviderRegisteredDevices';
import {
  CodeValue,
  DataTableFrame,
  EmptyState,
  ErrorState,
  LoadingOverlay,
  StatusChip,
} from '../WorkspacePrimitives';
import { licenseDateLabel, licenseDeviceUsage, licenseStatusTone } from '../licenseDisplay';

/**
 * Hiển thị thiết bị đang sử dụng bản quyền, cho phép đổi tên thiết bị và gửi yêu cầu email xác nhận thu hồi từ xa.
 */
export function LicenseDevicesSection({ license }: { readonly license: LicenseProjectionDto }) {
  // Tách luồng query theo chế độ cấp phát: bản quyền bàn giao đọc trạng thái từ phía nhà cung cấp thay vì bảng nội bộ.
  const providerManaged = license.fulfillmentMode === 'PROVIDER_HANDOFF';
  const handoffPending = licenseDeviceUsage(license) === 'HANDOFF_PENDING';
  const devices = useLicenseDevices(providerManaged ? undefined : license.id);
  const activation = useProviderActivationDetail(providerManaged && !handoffPending ? license : undefined, 'customer');
  const actionEmail = useRequestLicensingActionVerification();
  const [renamesPending, setRenamesPending] = useState(0);
  const [renameStatus, setRenameStatus] = useState<'success' | 'error'>();
  const [revokeDevice, setRevokeDevice] = useState<LicenseDeviceDto>();
  const activeDevices = devices.data?.filter((device) => device.status === 'ACTIVE').length;

  /** Gửi PATCH cập nhật tên hiển thị thiết bị khi rời ô nhập và refetch lại danh sách thiết bị. */
  function renameDevice(device: LicenseDeviceDto, name: string) {
    if (name === (device.displayName ?? '')) return;
    setRenamesPending((count) => count + 1);
    setRenameStatus(undefined);
    void requestJson(`/licenses/${license.id}/devices/${device.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ displayName: name }),
    })
      .then(() => devices.refetch({ throwOnError: true }))
      .then(() => setRenameStatus('success'))
      .catch(() => setRenameStatus('error'))
      .finally(() => setRenamesPending((count) => count - 1));
  }

  return (
    <section id="thiet-bi" aria-labelledby="license-manage-devices" tabIndex={-1} className="ui-section ui-section--compact license-manage-section">
      <h2 id="license-manage-devices">Thiết bị</h2>
      {handoffPending ? (
        <Alert showIcon type="info" title="Thiết bị xuất hiện sau khi nhà cung cấp bàn giao." />
      ) : providerManaged ? (
        <>
          <LoadingOverlay active={activation.isPending} label="Đang tải thiết bị" />
          {activation.isError || (!activation.isPending && !activation.data?.devices) ? (
            <Alert
              showIcon
              type={activation.isError ? 'error' : 'info'}
              title="Chưa đọc được danh sách thiết bị từ nhà cung cấp"
              action={<Button size="small" loading={activation.isFetching} onClick={() => void activation.refetch()}>Thử lại</Button>}
            />
          ) : null}
          {activation.data?.devices && !activation.isError ? (
            <ProviderRegisteredDevices license={license} activation={activation.data} scope="customer" />
          ) : null}
        </>
      ) : (
        <>
          <p className="muted-copy">Đang sử dụng {activeDevices ?? '—'}/{license.maxActiveDevices} thiết bị.</p>
          {devices.isError ? (
            <ErrorState
              title="Không thể tải thiết bị"
              message="Thử tải lại để xem danh sách thiết bị đang kích hoạt."
              onRetry={() => void devices.refetch()}
            />
          ) : null}
          <LoadingOverlay active={devices.isPending} label="Đang tải thiết bị" />
          {!devices.isError && !devices.isPending ? (
            <DataTableFrame ariaLabel="Bảng thiết bị đã kích hoạt">
              <Table<LicenseDeviceDto>
                rowKey="id"
                dataSource={devices.data ?? []}
                scroll={{ x: 780 }}
                pagination={{
                  ...paginationTextControls,
                  pageSize: 5,
                  showSizeChanger: false,
                  hideOnSinglePage: true,
                }}
                locale={{ emptyText: <EmptyState compact title="Chưa có thiết bị." /> }}
                columns={[
                  {
                    title: 'Mã thiết bị',
                    dataIndex: 'deviceRef',
                    ellipsis: true,
                    render: (value: string) => <CodeValue value={value} copyable={false} />,
                  },
                  {
                    title: 'Tên thiết bị',
                    dataIndex: 'displayName',
                    render: (value: string | null, device) => (
                      <Input
                        aria-label={`Tên thiết bị ${device.id}`}
                        defaultValue={value ?? ''}
                        maxLength={80}
                        placeholder={`Thiết bị ${device.deviceRef.slice(0, 8)}`}
                        onBlur={(event) => renameDevice(device, event.target.value)}
                      />
                    ),
                  },
                  {
                    title: 'Trạng thái',
                    dataIndex: 'status',
                    width: 128,
                    render: (value: string) => (
                      <StatusChip tone={licenseStatusTone(value)}>{licenseStatusLabel(value)}</StatusChip>
                    ),
                  },
                  {
                    title: 'Ngày kích hoạt',
                    dataIndex: 'activatedAt',
                    width: 112,
                    render: (value: string | null) => (
                      <span className="buyer-license-date">{value ? licenseDateLabel(value) : '—'}</span>
                    ),
                  },
                  {
                    title: 'Ngày thu hồi',
                    dataIndex: 'revokedAt',
                    width: 112,
                    render: (value: string | null) => (
                      <span className="buyer-license-date">{value ? licenseDateLabel(value) : '—'}</span>
                    ),
                  },
                  {
                    title: 'Thao tác',
                    width: 136,
                    render: (_, device) => device.status === 'ACTIVE' ? (
                      <Button size="small" danger disabled={renamesPending > 0} onClick={() => {
                        actionEmail.reset();
                        setRevokeDevice(device);
                      }}>
                        Thu hồi từ xa
                      </Button>
                    ) : null,
                  },
                ]}
              />
            </DataTableFrame>
          ) : null}
          {renameStatus ? (
            <Alert
              showIcon
              type={renameStatus}
              title={renameStatus === 'success' ? 'Đã đổi tên thiết bị.' : 'Không thể đổi tên thiết bị.'}
            />
          ) : null}
          {actionEmail.isSuccess ? (
            <Alert showIcon type="success" title="Đã gửi email xác nhận. Mở liên kết trong email để tiếp tục." />
          ) : null}
          {actionEmail.isError ? (
            <Alert showIcon type="error" title="Không thể gửi email xác nhận. Hãy thử lại." />
          ) : null}

          {revokeDevice ? (
            <Modal
              open
              title={`Thu hồi “${revokeDevice.displayName || revokeDevice.deviceRef}”?`}
              okText="Gửi email xác nhận"
              okButtonProps={{ danger: true }}
              cancelText="Giữ thiết bị"
              cancelButtonProps={{ disabled: actionEmail.isPending }}
              confirmLoading={actionEmail.isPending}
              onCancel={() => {
                if (!actionEmail.isPending) setRevokeDevice(undefined);
              }}
              onOk={() => {
                if (actionEmail.isPending) return;
                actionEmail.mutate({
                  licenseId: license.id,
                  deviceId: revokeDevice.id,
                  action: 'REMOTE_REVOKE_DEVICE',
                }, {
                  onSettled: () => setRevokeDevice(undefined),
                });
              }}
            >
              Mở liên kết trong email để xác nhận thu hồi thiết bị.
            </Modal>
          ) : null}
        </>
      )}
    </section>
  );
}
