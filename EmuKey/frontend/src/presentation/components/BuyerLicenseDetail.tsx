import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';

import {
  licenseStatusLabel,
  providerHandoffStatus,
  useLicenses,
} from '../../application/licenses/licenseQueries';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';
import { ErrorState, LoadingState, PageHeader, StatusChip } from './WorkspacePrimitives';
import { licenseStatusTone } from './licenseDisplay';

export function BuyerLicenseStatus({ license }: { readonly license: LicenseProjectionDto }) {
  const progress = providerHandoffStatus(license);
  return (
    <StatusChip tone={progress?.tone ?? licenseStatusTone(license.status)}>
      {progress?.label ?? (license.status === 'PENDING_ONCHAIN' ? 'Đang cấp' : licenseStatusLabel(license.status))}
    </StatusChip>
  );
}

export function BuyerLicenseDetail({
  children,
}: {
  readonly children: (license: LicenseProjectionDto, query: ReturnType<typeof useLicenses>) => ReactNode;
}) {
  const { licenseId } = useParams();
  const licenses = useLicenses();
  const license = licenses.data?.find(({ id }) => id === licenseId);

  let content: ReactNode;
  if (licenses.isPending) {
    content = <LoadingState variant="detail" label="Đang tải bản quyền" />;
  } else if (licenses.isError && !license) {
    content = <ErrorState title="Không thể tải danh sách bản quyền." message="Vui lòng thử lại." onRetry={() => void licenses.refetch()} />;
  } else if (license) {
    content = children(license, licenses);
  } else {
    content = (
      <>
        <PageHeader title="Không tìm thấy bản quyền" />
        <Link to="/buyer/licenses">Về danh sách bản quyền</Link>
      </>
    );
  }

  return (
    <div className="buyer-licenses-screen buyer-account-page">
      <main className="buyer-licenses-main" id="main-content" tabIndex={-1}>
        {content}
      </main>
    </div>
  );
}
