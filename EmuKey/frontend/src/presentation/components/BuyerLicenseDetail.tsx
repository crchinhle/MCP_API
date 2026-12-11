/**
 * Tầng presentation: Hiển thị huy hiệu trạng thái bản quyền và wrapper tải dữ liệu chi tiết bản quyền cho người mua.
 */
import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';

import { ApiRequestError } from '../../application/auth/authContext';
import {
  licenseStatusLabel,
  providerHandoffStatus,
  useLicense,
} from '../../application/licenses/licenseQueries';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';
import { ErrorState, LoadingState, PageHeader, StatusChip } from './WorkspacePrimitives';
import { licenseStatusTone } from './licenseDisplay';

/**
 * Hiển thị chip trạng thái của một bản quyền ở khu vực người mua.
 * Ưu tiên tiến độ bàn giao từ nhà cung cấp (`providerHandoffStatus`) nếu đang xử lý;
 * với `PENDING_ONCHAIN` hiển thị nhãn thân thiện `'Đang cấp'` thay cho tên kỹ thuật.
 */
export function BuyerLicenseStatus({ license }: { readonly license: LicenseProjectionDto }) {
  const progress = providerHandoffStatus(license);
  return (
    <StatusChip tone={progress?.tone ?? licenseStatusTone(license.status)}>
      {progress?.label ?? (license.status === 'PENDING_ONCHAIN' ? 'Đang cấp' : licenseStatusLabel(license.status))}
    </StatusChip>
  );
}

/**
 * Component vỏ (render-props) đọc `licenseId` từ URL, gọi `useLicense` và xử lý đủ 4 trạng thái:
 * đang tải, lỗi tải (có nút thử lại), không tìm thấy (404/thiếu ID), hoặc render nội dung chi tiết.
 */
export function BuyerLicenseDetail({
  children,
}: {
  readonly children: (license: LicenseProjectionDto, query: ReturnType<typeof useLicense>) => ReactNode;
}) {
  const { licenseId } = useParams();
  const licenseQuery = useLicense(licenseId);
  const license = licenseQuery.data;
  // Phân tách lỗi 404 khỏi lỗi mạng/server để hiển thị đúng thông điệp "Không tìm thấy" thay vì nút thử lại vô ích.
  const notFound =
    !licenseId ||
    (licenseQuery.isError &&
      licenseQuery.error instanceof ApiRequestError &&
      licenseQuery.error.status === 404);

  let content: ReactNode;
  if (licenseQuery.isPending) {
    content = <LoadingState variant="detail" label="Đang tải bản quyền" />;
  } else if (licenseQuery.isError && !notFound && !license) {
    content = <ErrorState title="Không thể tải danh sách bản quyền." message="Vui lòng thử lại." onRetry={() => void licenseQuery.refetch()} />;
  } else if (license) {
    content = children(license, licenseQuery);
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
