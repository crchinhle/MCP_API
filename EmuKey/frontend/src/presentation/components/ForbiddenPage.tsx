import { Result, Button } from 'antd';
import { LockOutlined } from '@ant-design/icons';

export function ForbiddenPage() {
  return (
    <main className="state-page" id="main-content" tabIndex={-1}>
      <div className="state-page-card">
        <Result
          status="warning"
          icon={<LockOutlined aria-hidden="true" className="state-page-icon" />}
          title={<h1 className="state-page-heading heading-display">Không có quyền truy cập</h1>}
          subTitle="Bạn không có quyền thực hiện thao tác này hoặc truy cập nội dung yêu cầu."
          extra={[
            <Button key="home" type="primary" href="/">Về trang chủ</Button>,
            <Button key="back" onClick={() => window.history.back()}>Quay lại</Button>,
          ]}
        />
      </div>
    </main>
  );
}
