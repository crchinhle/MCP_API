/**
 * Mục hiển thị thời hạn sử dụng và lối vào trang gia hạn bản quyền trong tầng presentation.
 */
import { Button } from 'antd';

import type { LicenseProjectionDto } from '../../../infrastructure/api/generated';
import { licenseDateLabel, licenseInfoPath } from '../licenseDisplay';

/** Hiển thị ngày hết hạn và liên kết chuyển sang luồng gia hạn nếu trạng thái bản quyền cho phép. */
export function LicenseRenewSection({ license }: { readonly license: LicenseProjectionDto }) {
  // Chỉ các bản quyền đang hoạt động, đã hết hạn hoặc bị tạm ngưng mới được phép gia hạn.
  const canRenew = ['ACTIVE', 'EXPIRED', 'SUSPENDED'].includes(license.status);

  return (
    <section id="gia-han" aria-labelledby="license-manage-renew" tabIndex={-1} className="ui-section ui-section--compact license-manage-section">
      <h2 id="license-manage-renew">Gia hạn</h2>
      <p className="muted-copy">Hết hạn {licenseDateLabel(license.expiresAt)}</p>
      {canRenew ? (
        <Button type="primary" href={`${licenseInfoPath(license.id)}/renew`}>Gia hạn</Button>
      ) : (
        <p className="muted-copy">Trạng thái hiện tại chưa cho phép gia hạn.</p>
      )}
    </section>
  );
}
