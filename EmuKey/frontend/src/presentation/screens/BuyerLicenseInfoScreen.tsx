/**
 * Màn hình xem thông tin chi tiết của một bản quyền (tầng presentation).
 * Hiển thị thời hạn, mã tra cứu, số thiết bị, đơn hàng gốc và thông báo chế độ bàn giao.
 */
import { Button } from 'antd';
import { Link, useNavigate } from 'react-router-dom';

import { BuyerLicenseDetail, BuyerLicenseStatus } from '../components/BuyerLicenseDetail';
import { ProviderHandoffNotice } from '../components/ProviderHandoffNotice';
import { CodeValue, KeyValueList, PageHeader, Section } from '../components/WorkspacePrimitives';
import { licenseDateLabel, licenseDaysRemaining, licenseDeviceUsage, licenseManagePath } from '../components/licenseDisplay';

/**
 * Render trang thông tin chỉ đọc của bản quyền thông qua wrapper `BuyerLicenseDetail` và nút chuyển sang trang quản lý.
 */
export function BuyerLicenseInfoScreen() {
  const navigate = useNavigate();
  return (
    <BuyerLicenseDetail>
      {(license) => {
        const title = `${license.productName} · ${license.plan.name}`;
        const usage = licenseDeviceUsage(license);
        const providerManaged = license.fulfillmentMode === 'PROVIDER_HANDOFF';

        return (
          <>
            <PageHeader
              breadcrumb={[{ label: 'Bản quyền', to: '/buyer/licenses' }, { label: title }]}
              title={title}
              description={<BuyerLicenseStatus license={license} />}
              actions={<Button type="primary" onClick={() => void navigate(licenseManagePath(license.id))}>Quản lý</Button>}
            />
            <ProviderHandoffNotice license={license} />
            <Section padding="compact" title="Thông tin bản quyền">
              <KeyValueList compact items={[
                {
                  key: 'period',
                  label: 'Thời hạn',
                  value: `${licenseDateLabel(license.periodStart)} → ${licenseDateLabel(license.expiresAt)} (còn ${licenseDaysRemaining(license.expiresAt)} ngày)`,
                },
                {
                  key: 'lookup',
                  label: 'Mã tra cứu',
                  value: <CodeValue value={license.publicLicenseId} copyLabel="Nhấn để sao chép mã tra cứu" />,
                },
                {
                  key: 'devices',
                  label: 'Thiết bị',
                  value: usage === 'HANDOFF_PENDING' ? 'Chờ bàn giao' : `${usage.used}/${usage.max} đã kích hoạt`,
                },
                { key: 'scope', label: 'Phạm vi', value: `${license.maxActiveDevices} thiết bị` },
                {
                  key: 'order',
                  label: 'Đơn hàng',
                  value: <Link to={`/buyer/orders/${encodeURIComponent(license.originOrderId)}`}>Đơn hàng gốc</Link>,
                },
                {
                  key: 'fulfillment',
                  label: 'Loại bàn giao',
                  value: providerManaged ? 'Nhà cung cấp quản lý' : 'EmuKey quản lý',
                },
              ]} />
            </Section>
          </>
        );
      }}
    </BuyerLicenseDetail>
  );
}
