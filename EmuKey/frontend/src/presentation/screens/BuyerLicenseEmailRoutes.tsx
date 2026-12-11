/**
 * Route layout xử lý liên kết xác nhận thao tác bản quyền từ email (tầng presentation).
 * Giải mã `actionToken`, lưu tạm trong `sessionStorage` và truyền kết quả xuống các màn hình con qua `Outlet` context.
 */
import { Button } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Outlet, useMatch, useSearchParams } from 'react-router-dom';

import { ApiRequestError } from '../../application/auth/authContext';
import { useResolveLicensingAction } from '../../application/licenses/licenseQueries';
import { ErrorState, LoadingState, PageHeader } from '../components/WorkspacePrimitives';

// Khóa lưu tạm `actionToken` trong `sessionStorage` để giữ trạng thái khi xóa token khỏi URL hoặc chuyển sang trang quản lý.
const pendingLicenseActionKey = 'emukey-pending-license-action';

export interface BuyerLicenseEmailContext {
  readonly actionToken: string;
  readonly resolution: ReturnType<typeof useResolveLicensingAction>;
  readonly clearPendingAction: () => void;
}

/**
 * Bao bọc các route `/buyer/licenses*` để kiểm tra `actionToken` từ email (ví dụ: xác nhận khôi phục key).
 * Tác dụng phụ: đọc/ghi/xóa `sessionStorage`, xóa `actionToken` khỏi URL bằng `replace: true` để tránh lộ token, và gọi `useResolveLicensingAction`.
 */
export function BuyerLicenseEmailRoutes() {
  const onList = Boolean(useMatch('/buyer/licenses'));
  const manageRoute = useMatch('/buyer/licenses/:licenseId/manage');
  const [searchParams, setSearchParams] = useSearchParams();
  const trackingRecovery = Boolean(
    manageRoute && searchParams.get('recoveryCommand') &&
    searchParams.get('recoveryLicense') === manageRoute.params.licenseId,
  );
  const urlActionToken = searchParams.get('actionToken') ?? '';
  const [pendingActionToken, setPendingActionToken] = useState(() => {
    if (trackingRecovery) return '';
    try {
      const pending = JSON.parse(sessionStorage.getItem(pendingLicenseActionKey) ?? 'null') as {
        token: string;
        until: number;
      } | null;
      return pending && pending.until > Date.now() ? pending.token : '';
    } catch {
      return '';
    }
  });
  // Chỉ kích hoạt xác minh email ở trang danh sách (không kèm `licenseId` cũ) hoặc trang quản lý đang mở luồng khôi phục (`recover`).
  const verifyingEmail = (onList && (!searchParams.has('licenseId') || Boolean(urlActionToken))) ||
    (manageRoute && searchParams.has('recover') && !trackingRecovery);
  const actionToken = verifyingEmail ? urlActionToken || pendingActionToken : '';
  const resolution = useResolveLicensingAction(actionToken);
  // Phân biệt lỗi liên kết không hợp lệ/hết hạn (4xx) với lỗi mạng/server tạm thời để hiển thị nút hành động phù hợp.
  const invalidActionLink =
    resolution.error instanceof ApiRequestError && [400, 401, 403, 404].includes(resolution.error.status);

  const clearPendingAction = useCallback(() => {
    setPendingActionToken('');
    try {
      sessionStorage.removeItem(pendingLicenseActionKey);
    } catch {
      /* Storage may be unavailable. */
    }
  }, []);

  // Lưu `actionToken` vào `sessionStorage` (hạn 15 phút) rồi xóa khỏi thanh địa chỉ để tránh rò rỉ token qua lịch sử trình duyệt/referrer.
  useEffect(() => {
    if (!onList || !urlActionToken) return;
    setPendingActionToken(urlActionToken);
    try {
      sessionStorage.setItem(
        pendingLicenseActionKey,
        JSON.stringify({ token: urlActionToken, until: Date.now() + 15 * 60_000 }),
      );
    } catch {
      /* Storage may be unavailable. */
    }
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('actionToken');
        next.delete('licenseId');
        return next;
      },
      { replace: true },
    );
  }, [onList, urlActionToken, setSearchParams]);

  // Khi đã chuyển sang theo dõi lệnh khôi phục cụ thể (`recoveryCommand`), xóa token tạm vì không còn cần xác minh lại.
  useEffect(() => {
    if (trackingRecovery) clearPendingAction();
  }, [trackingRecovery, clearPendingAction]);

  if (actionToken && (urlActionToken || resolution.isPending)) {
    return (
      <div className="buyer-licenses-screen buyer-account-page">
        <main className="buyer-licenses-main" id="main-content" tabIndex={-1}>
          <PageHeader title="Bản quyền của tôi" />
          <LoadingState variant="detail" label="Đang kiểm tra liên kết email" />
        </main>
      </div>
    );
  }

  if (actionToken && resolution.isError) {
    return (
      <div className="buyer-licenses-screen buyer-account-page">
        <main className="buyer-licenses-main" id="main-content" tabIndex={-1}>
          <PageHeader title="Bản quyền của tôi" />
          <ErrorState
            title={
              invalidActionLink
                ? 'Liên kết email không hợp lệ hoặc đã hết hạn.'
                : 'Chưa thể kiểm tra liên kết email. Vui lòng thử lại.'
            }
            message={
              invalidActionLink
                ? 'Mở lại bản quyền để yêu cầu email mới.'
                : 'Kiểm tra kết nối rồi tải lại trạng thái liên kết.'
            }
            action={
              invalidActionLink ? (
                <Button href="/buyer/licenses" onClick={clearPendingAction}>
                  Danh sách bản quyền
                </Button>
              ) : (
                <Button onClick={() => void resolution.refetch()}>Thử lại</Button>
              )
            }
          />
        </main>
      </div>
    );
  }

  return <Outlet context={{ actionToken, resolution, clearPendingAction } satisfies BuyerLicenseEmailContext} />;
}
