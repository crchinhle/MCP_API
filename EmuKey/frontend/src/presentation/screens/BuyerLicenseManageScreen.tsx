import { Button } from 'antd';
import { useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';

import type { useLicenses } from '../../application/licenses/licenseQueries';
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

function ManageLicense({
  license,
  licenses,
}: {
  readonly license: LicenseProjectionDto;
  readonly licenses: ReturnType<typeof useLicenses>;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [activeGroup, setActiveGroup] = useState('ma');
  const recoveryCommandId = searchParams.get('recoveryLicense') === license.id
    ? searchParams.get('recoveryCommand') || undefined
    : undefined;

  useEffect(() => {
    const id = location.hash.slice(1);
    if (!groups.some(([group]) => group === id)) return;
    const section = document.getElementById(id);
    section?.scrollIntoView?.();
    section?.focus({ preventScroll: true });
    setActiveGroup(id);
  }, [location.hash, location.key]);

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

  const { actionToken, resolution, clearPendingAction } = useOutletContext<BuyerLicenseEmailContext>();
  const action = resolution.data;
  const emailRecovery = action?.action === 'KEY_RECOVERY' && action.licenseId === license.id ? action : undefined;
  if (!recoveryCommandId && emailRecovery?.recoveryCommandId) {
    return <Navigate replace to={licenseRecoveryPath(license.id, emailRecovery.recoveryCommandId)} />;
  }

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

export function BuyerLicenseManageScreen() {
  return (
    <BuyerLicenseDetail>
      {(license, licenses) => <ManageLicense key={license.id} license={license} licenses={licenses} />}
    </BuyerLicenseDetail>
  );
}
