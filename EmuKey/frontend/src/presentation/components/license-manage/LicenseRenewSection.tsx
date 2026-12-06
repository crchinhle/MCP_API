import { Button } from 'antd';

import type { LicenseProjectionDto } from '../../../infrastructure/api/generated';
import { licenseDateLabel, licenseInfoPath } from '../licenseDisplay';

export function LicenseRenewSection({ license }: { readonly license: LicenseProjectionDto }) {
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
