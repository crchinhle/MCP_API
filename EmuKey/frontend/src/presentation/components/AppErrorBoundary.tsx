/**
 * Tầng presentation: React Error Boundary cấp ứng dụng.
 * Bắt lỗi render ngoài ý muốn từ cây component con và hiển thị màn hình dự phòng thân thiện.
 */
import { WarningOutlined } from '@ant-design/icons';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button, Result } from 'antd';

interface AppErrorBoundaryProps {
  readonly children: ReactNode;
}

interface AppErrorBoundaryState {
  readonly hasError: boolean;
}

/**
 * Cô lập lỗi runtime trong quá trình render React để tránh trắng trang toàn bộ,
 * đồng thời cung cấp tùy chọn tải lại trang, thử render lại (reset state) hoặc quay về trang chủ.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { hasError: false };

  // Cập nhật state sang chế độ lỗi ngay trước khi render fallback UI.
  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Keep render failures isolated without exposing stack traces to users.
    console.error('EmuKey render failure', error, info.componentStack);
  }

  // Đặt lại cờ lỗi để thử render lại cây component con mà không cần tải lại toàn bộ trình duyệt.
  private reset = (): void => {
    this.setState({ hasError: false });
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <main className="state-page" id="main-content" tabIndex={-1}>
        <div className="state-page-card">
          <Result
            status="error"
            icon={<WarningOutlined aria-hidden="true" className="state-page-icon state-page-icon--error" />}
            title={<h1 className="state-page-heading heading-display">Không thể hiển thị trang</h1>}
            subTitle="Đã xảy ra lỗi giao diện. Bạn có thể tải lại hoặc quay về trang chủ."
            extra={[
              <Button key="reload" type="primary" onClick={() => window.location.reload()}>Tải lại trang</Button>,
              <Button key="retry" onClick={this.reset}>Thử hiển thị lại</Button>,
              <Button key="home" href="/">Về trang chủ</Button>,
            ]}
          />
        </div>
      </main>
    );
  }
}
