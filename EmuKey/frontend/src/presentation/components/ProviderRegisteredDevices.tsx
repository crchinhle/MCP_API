import { Alert, Button, Popconfirm } from 'antd';
import { useRemoveProviderDevice } from '../../application/licenses/licenseQueries';
import type { LicenseProjectionDto, ProviderKeyActivationDto } from '../../infrastructure/api/generated';

export function ProviderRegisteredDevices({
  license, activation, scope,
}: {
  readonly license: LicenseProjectionDto;
  readonly activation: ProviderKeyActivationDto | null | undefined;
  readonly scope: 'provider' | 'customer';
}) {
  const remove = useRemoveProviderDevice(scope);
  return (
    <>
      <p>{activation?.activeDevices == null
        ? 'Thiết bị đang sử dụng · Chưa xác định'
        : `${activation.activeDevices}/${license.maxActiveDevices} thiết bị đang sử dụng`}</p>
      {activation?.devices?.length === 0 && activation.activeDevices === 0 && <p>Chưa có thiết bị.</p>}
      {activation?.devices?.map(device => {
        const shortId = device.id.slice(0, 8);
        const label = device.deviceName ? `${device.deviceName} · ${shortId}` : `Thiết bị ${shortId}`;
        return (
          <div key={device.id}>
            <p>
              {label}{' '}
              <Popconfirm
                title={`Gỡ ${device.deviceName ? label : `thiết bị ${shortId}`}?`}
                description="Thiết bị này mất quyền ở lần kiểm tra kế tiếp và suất sẽ được giải phóng."
                okText="Gỡ thiết bị"
                cancelText="Hủy"
                onConfirm={() => remove.mutate({ licenseId: license.id, keyVersion: license.keyVersion, deviceId: device.id })}
              >
                <Button danger size="small" disabled={remove.isPending}>Gỡ thiết bị</Button>
              </Popconfirm>
            </p>
            <p className="provider-license-meta">Kích hoạt lúc {new Date(device.registeredAt).toLocaleString('vi-VN')}</p>
            <p className="provider-license-meta">
              Kiểm tra gần nhất · {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString('vi-VN') : 'Chưa ghi nhận'}
            </p>
          </div>
        );
      })}
      {remove.isError && <Alert type="error" showIcon title="Chưa gỡ được thiết bị. Vui lòng tải lại trạng thái rồi thử lại." />}
    </>
  );
}
