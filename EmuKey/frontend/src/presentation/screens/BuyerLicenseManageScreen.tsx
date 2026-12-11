/**
 * Màn hình quản lý bản quyền của khách hàng (tầng presentation).
 * Gom các khu vực thao tác: mã bản quyền & khôi phục key, thiết bị, gia hạn và hỗ trợ.
 */
import { Button } from 'antd';
import { useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';

import type { useLicense } from '../../application/licenses/licenseQueries';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';
import { BuyerLicenseDetail, BuyerLicenseStatus } from '../components/BuyerLicenseDetail';
import { PageHeader } from '../components/WorkspacePrimitives';
import { LicenseDevicesSection } from '../components/license-manage/LicenseDevicesSection';
import { LicenseKeySection } from '../components/license-manage/LicenseKeySection';
import { LicenseRenewSection } from '../components/license-manage/LicenseRenewSection';
import { LicenseSupportSection } from '../components/license-manage/LicenseSupportSection';
import { licenseDateLabel, licenseDaysRemaining, licenseDeviceUsage, licenseInfoPath, licenseRecoveryPath } from '../components/licenseDisplay';

import type { BuyerLicenseEmailContext } from './BuyerLicenseEmailRoutes';

const groups = [
  ['ma', 'Mã bản quyền'],
  ['thiet-bi', 'Thiết bị'],
  ['gia-han', 'Gia hạn'],
  ['ho-tro', 'Hỗ trợ'],
] as const;

/**
 * Nội dung quản lý chi tiết cho một bản quyền đã tải xong, kèm thanh điều hướng theo mục (`#ma`, `#thiet-bi`, `#gia-han`, `#ho-tro`).
 * Tác dụng phụ: cuộn/focus theo hash URL, theo dõi mục hiển thị bằng `IntersectionObserver` và chuyển hướng luồng khôi phục key từ email.
 */
function ManageLicense({
  license,
  licenses,
}: {
  readonly license: LicenseProjectionDto;
  readonly licenses: ReturnType<typeof useLicense>;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [activeGroup, setActiveGroup] = useState('ma');
  const recoveryCommandId = searchParams.get('recoveryLicense') === license.id
    ? searchParams.get('recoveryCommand') || undefined
    : undefined;

  // Cuộn tới đúng mục khi URL có hash hợp lệ và chuyển focus để hỗ trợ truy cập bàn phím.
  useEffect(() => {
    const id = location.hash.slice(1);
    if (!groups.some(([group]) => group === id)) return;
    const section = document.getElementById(id);
    section?.scrollIntoView?.();
    section?.focus({ preventScroll: true });
    setActiveGroup(id);
  }, [location.hash, location.key]);

  // Dùng `IntersectionObserver` để tự động tô sáng mục tương ứng trên thanh điều hướng khi người dùng cuộn trang.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.find((entry) => entry.isIntersecting);
      if (visible) setActiveGroup(visible.target.id);
    }, { rootMargin: '-88px 0px -55% 0px' });
    for (const [id] of groups) {
      const section = document.getElementById(id);
      if (section) observer.observe(section);
    }
    return () => observer.disconnect();
  }, []);

  // Nếu phiên xác minh email đã tạo sẵn `recoveryCommandId` cho bản quyền này thì chuyển ngay sang URL theo dõi tiến trình khôi phục.
  const { actionToken, resolution, clearPendingAction } = useOutletContext<BuyerLicenseEmailContext>();
  const action = resolution.data;
  const emailRecovery = action?.action === 'KEY_RECOVERY' && action.licenseId === license.id ? action : undefined;
  if (!recoveryCommandId && emailRecovery?.recoveryCommandId) {
    return <Navigate replace to={licenseRecoveryPath(license.id, emailRecovery.recoveryCommandId)} />;
  }

  /** Xóa token email tạm và chuyển URL sang trạng thái theo dõi lệnh khôi phục key sau khi backend tiếp nhận. */
  function openRecoveryCommand(licenseId: string, commandId: string) {
    clearPendingAction();
    void navigate(licenseRecoveryPath(licenseId, commandId), { replace: true });
  }

  const title = `${license.productName} · ${license.plan.name}`;
  const infoPath = licenseInfoPath(license.id);
  const usage = licenseDeviceUsage(license);

  return (
    <>
      <PageHeader
        breadcrumb={[
          { label: 'Bản quyền', to: '/buyer/licenses' },
          { label: title, to: infoPath },
          { label: 'Quản lý' },
        ]}
        title={`Quản lý · ${title}`}
        actions={<Button onClick={() => void navigate(infoPath)}>Xem thông tin</Button>}
      />
      <div className="license-manage-summary">
        <BuyerLicenseStatus license={license} />
        <span>Hết hạn {licenseDateLabel(license.expiresAt)} (còn {licenseDaysRemaining(license.expiresAt)} ngày)</span>
        <span>{usage === 'HANDOFF_PENDING' ? 'Chờ bàn giao' : `Thiết bị ${usage.used}/${usage.max}`}</span>
      </div>
      <div className="license-manage-layout">
        <nav className="license-manage-nav" aria-label="Quản lý bản quyền">
          {groups.map(([id, label]) => (
            <a
              key={id}
              href={`#${id}`}
              aria-current={id === activeGroup ? 'location' : undefined}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                event.preventDefault();
                void navigate({ pathname: location.pathname, search: location.search, hash: `#${id}` });
              }}
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="license-manage-groups">
          <LicenseKeySection
            license={license}
            licenseRefreshing={licenses.isFetching}
            reloadLicense={() => void licenses.refetch()}
            recoveryCommandId={recoveryCommandId}
            openRecovery={searchParams.has('recover') || searchParams.get('action') === 'recovery'}
            emailRecoveryToken={emailRecovery && !recoveryCommandId ? actionToken : ''}
            onRecoveryAccepted={openRecoveryCommand}
          />
          <LicenseDevicesSection license={license} />
          <LicenseRenewSection license={license} />
          <LicenseSupportSection licenseId={license.id} />
        </div>
      </div>
    </>
  );
}

/**
 * Wrapper màn hình quản lý bản quyền: tải dữ liệu qua `BuyerLicenseDetail` và gắn `key={license.id}` để reset state khi đổi bản quyền.
 */
export function BuyerLicenseManageScreen() {
  return (
    <BuyerLicenseDetail>
      {(license, licenses) => <ManageLicense key={license.id} license={license} licenses={licenses} />}
    </BuyerLicenseDetail>
  );
}
