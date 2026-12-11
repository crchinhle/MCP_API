/**
 * Thành phần hiển thị danh sách thiết bị đã đăng ký kích hoạt bản quyền trong tầng presentation.
 * Dùng chung cho cả góc nhìn nhà cung cấp (provider) và khách hàng (customer).
 */
import { Button, Popconfirm } from 'antd';
import { CodeValue, EmptyState, ErrorState } from './WorkspacePrimitives';
import { LaptopOutlined } from '@ant-design/icons';
import { useRemoveProviderDevice } from '../../application/licenses/licenseQueries';
import type { LicenseProjectionDto, ProviderKeyActivationDto } from '../../infrastructure/api/generated';

/**
 * Hiển thị số suất thiết bị đang hoạt động và cho phép gỡ thiết bị khỏi bản quyền.
 * Tác dụng phụ: gọi mutation gỡ thiết bị theo `scope` để giải phóng suất ở lần kiểm tra kế tiếp.
 */
export function ProviderRegisteredDevices({
  license, activation, scope,
}: {
  readonly license: LicenseProjectionDto;
  readonly activation: ProviderKeyActivationDto | null | undefined;
  readonly scope: 'provider' | 'customer';
}) {
  const remove = useRemoveProviderDevice(scope);
  return (
    <div className="provider-device-list">
      <p>{activation?.activeDevices == null
        ? 'Thiết bị đang sử dụng · Chưa xác định'
        : `${activation.activeDevices}/${license.maxActiveDevices} thiết bị đang sử dụng`}</p>
      {activation?.devices?.length === 0 && activation.activeDevices === 0 && <EmptyState compact title="Chưa có thiết bị." icon={<LaptopOutlined />} />}
      {activation?.devices?.map(device => {
        const shortId = device.id.slice(0, 8);
        const label = device.deviceName ? `${device.deviceName} · ${shortId}` : `Thiết bị ${shortId}`;
        return (
          <article className="provider-device-card" key={device.id}>
            <p>
              <span className="provider-device-name"><LaptopOutlined aria-hidden="true" />{label}</span>{' '}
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
            <CodeValue value={device.id} />
            <p className="provider-license-meta">Kích hoạt lúc <time className="provider-nowrap">{new Date(device.registeredAt).toLocaleString('vi-VN')}</time></p>
            <p className="provider-license-meta">
              Kiểm tra gần nhất · {device.lastSeenAt ? <time className="provider-nowrap">{new Date(device.lastSeenAt).toLocaleString('vi-VN')}</time> : 'Chưa ghi nhận'}
            </p>
          </article>
        );
      })}
      {remove.isError && <ErrorState title="Chưa gỡ được thiết bị. Vui lòng tải lại trạng thái rồi thử lại." message="" />}
    </div>
  );
}
