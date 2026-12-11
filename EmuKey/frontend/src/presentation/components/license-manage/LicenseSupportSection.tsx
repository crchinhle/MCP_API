/**
 * Mục điều hướng nhanh sang trang hỗ trợ gắn sẵn ngữ cảnh bản quyền trong tầng presentation.
 */
import { Button } from 'antd';
import { useNavigate } from 'react-router-dom';

/** Hiển thị nút mở trang hỗ trợ người mua với `licenseId` được truyền qua query string. */
export function LicenseSupportSection({ licenseId }: { readonly licenseId: string }) {
  const navigate = useNavigate();

  return (
    <section id="ho-tro" aria-labelledby="license-manage-support" tabIndex={-1} className="ui-section ui-section--compact license-manage-section">
      <h2 id="license-manage-support">Hỗ trợ</h2>
      <Button onClick={() => void navigate(`/buyer/support?licenseId=${encodeURIComponent(licenseId)}`)}>
        Cần hỗ trợ bản quyền này
      </Button>
    </section>
  );
}
