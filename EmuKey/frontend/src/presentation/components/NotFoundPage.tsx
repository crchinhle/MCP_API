/**
 * Tầng presentation: trang 404 hiển thị khi người dùng truy cập đường dẫn không tồn tại.
 */
import { CompassOutlined } from '@ant-design/icons';
import { Button } from 'antd';

import { PublicFooter, useInAppLinkClick } from './PublicFooter';
import { SiteHeader } from './SiteHeader';
import { EmptyState } from './WorkspacePrimitives';

/** Hiển thị giao diện không tìm thấy trang kèm nút quay về trang chủ hoặc lùi lịch sử trình duyệt. */
export function NotFoundPage() {
  const inAppLink = useInAppLinkClick();
  return (
    <div className="page-shell pub-page-shell">
      <SiteHeader />
      <main className="pub-container pub-notfound-main" id="main-content" tabIndex={-1}>
        <h1 className="sr-only">Không tìm thấy trang</h1>
        <section className="pub-notfound-card">
          <EmptyState
            action={
              <div className="pub-notfound-actions">
                <Button href="/" onClick={inAppLink('/')} type="primary">
                  Về trang chủ
                </Button>
                <Button onClick={() => window.history.back()}>Quay lại</Button>
              </div>
            }
            description="Đường dẫn này không tồn tại hoặc đã được thay đổi."
            icon={<CompassOutlined />}
            title="Không tìm thấy trang"
          />
        </section>
      </main>
      <PublicFooter />
    </div>
  );
}
