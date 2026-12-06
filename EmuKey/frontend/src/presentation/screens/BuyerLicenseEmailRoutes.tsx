import { Button } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Outlet, useMatch, useSearchParams } from 'react-router-dom';

import { ApiRequestError } from '../../application/auth/authContext';
import { useResolveLicensingAction } from '../../application/licenses/licenseQueries';
import { ErrorState, LoadingState, PageHeader } from '../components/WorkspacePrimitives';

const pendingLicenseActionKey = 'emukey-pending-license-action';

export interface BuyerLicenseEmailContext {
  readonly actionToken: string;
  readonly resolution: ReturnType<typeof useResolveLicensingAction>;
  readonly clearPendingAction: () => void;
}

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
  const verifyingEmail = (onList && (!searchParams.has('licenseId') || Boolean(urlActionToken))) ||
    (manageRoute && searchParams.has('recover') && !trackingRecovery);
  const actionToken = verifyingEmail ? urlActionToken || pendingActionToken : '';
  const resolution = useResolveLicensingAction(actionToken);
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
