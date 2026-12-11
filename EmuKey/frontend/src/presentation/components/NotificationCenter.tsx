/**
 * Tầng presentation: trung tâm thông báo trên thanh điều hướng, hỗ trợ phân trang vô hạn và đánh dấu đã đọc.
 */
import { BellOutlined, CheckOutlined } from '@ant-design/icons';
import { Alert, Badge, Button, Popover } from 'antd';
import { useId } from 'react';
import { Link } from 'react-router-dom';

import { useAuth } from '../../application/auth/authContext';
import {
  useMarkNotificationRead,
  useNotifications,
} from '../../application/notifications/notificationQueries';
import {
  EmptyState,
  ErrorState,
  LoadingOverlay,
  LoadingState,
  StatusChip,
} from './WorkspacePrimitives';
import { licenseManagePath } from './licenseDisplay';

/** Định dạng mốc thời gian thông báo theo múi giờ Việt Nam (`Asia/Ho_Chi_Minh`); trả về `null` nếu dữ liệu không hợp lệ. */
function formatNotificationTime(value?: string): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(parsed);
}

/**
 * Hiển thị nút chuông kèm badge số thông báo chưa đọc và popover danh sách thông báo.
 * Gọi API tải thêm trang thông báo và mutation đánh dấu đã đọc khi người dùng bấm nút hoặc mở liên kết đích.
 */
export function NotificationCenter() {
  const notifications = useNotifications();
  const markRead = useMarkNotificationRead();
  const { user } = useAuth();
  const pages = notifications.data?.pages ?? [];
  const items = pages.flatMap((page) => page.items);
  const unread = pages[0]?.unreadCount ?? 0;
  const unreadDescriptionId = useId();

  // Ánh xạ đối tượng mục tiêu của thông báo sang route phù hợp với vai trò hiện tại để tránh điều hướng sai phân quyền.
  const destination = (target: (typeof items)[number]['target']): string | null => {
    if (!target?.id) return null;
    const id = encodeURIComponent(target.id);
    if (user?.role === 'CUSTOMER') {
      if (target.kind === 'ORDER') return `/buyer/orders/${id}/payment`;
      if (target.kind === 'LICENSE') return licenseManagePath(target.id);
      if (target.kind === 'CONVERSATION') return `/buyer/support?conversationId=${id}`;
    }
    if (user?.role === 'SUPPORT_STAFF' && target.kind === 'CONVERSATION') {
      return `/support?conversationId=${id}`;
    }
    if (user?.role === 'PROVIDER_ADMIN' && target.kind === 'LICENSE') {
      return `/provider/licenses?licenseId=${id}`;
    }
    if (user?.role === 'SYSTEM_ADMIN' && target.kind === 'PAYMENT') {
      return `/system/console?view=payments&transactionId=${id}`;
    }
    return null;
  };

  const content = (
    <div className="notification-popover">
      <header className="notification-popover-header">
        <strong className="notification-popover-title heading-display">Thông báo</strong>
        {unread > 0 ? (
          <StatusChip tone="primary">{unread} chưa đọc</StatusChip>
        ) : null}
      </header>

      <div className="notification-popover-body">
        {notifications.isLoading ? (
          <LoadingState variant="list" rows={3} label="Đang tải thông báo" />
        ) : notifications.isError ? (
          <ErrorState
            className="notification-popover-error"
            title="Không thể tải thông báo."
            message="Vui lòng thử lại sau giây lát."
            onRetry={() => void notifications.refetch()}
          />
        ) : items.length ? (
          <>
            <ul className="notification-list" aria-label="Danh sách thông báo">
              {items.map((item) => {
                const targetUrl = destination(item.target);
                const timestamp = formatNotificationTime(item.createdAt);
                // Chỉ hiển thị trạng thái đang xử lý trên đúng thông báo đang gọi mutation đánh dấu đã đọc.
                const marking = markRead.isPending && markRead.variables === item.id;

                return (
                  <li
                    key={item.id}
                    className={`notification-item${!item.isRead ? ' notification-item--unread' : ''}`}
                  >
                    <span
                      className={`notification-item-dot${!item.isRead ? ' notification-item-dot--unread' : ''}`}
                      aria-hidden="true"
                    />
                    <div className="notification-item-content">
                      <div className="notification-item-top">
                        <span className="notification-item-title">
                          {targetUrl ? (
                            <Link
                              to={targetUrl}
                              onClick={() => {
                                if (!item.isRead) markRead.mutate(item.id);
                              }}
                            >
                              {item.title}
                            </Link>
                          ) : (
                            item.title
                          )}
                        </span>
                        {timestamp ? (
                          <time className="notification-item-time" dateTime={item.createdAt}>
                            {timestamp}
                          </time>
                        ) : null}
                      </div>
                      <p className="notification-item-desc">{item.content}</p>
                    </div>
                    {!item.isRead ? (
                      <div className="notification-item-action">
                        <Button
                          size="small"
                          type="link"
                          icon={<CheckOutlined aria-hidden="true" />}
                          disabled={marking}
                          onClick={() => markRead.mutate(item.id)}
                        >
                          Đã đọc
                        </Button>
                        <LoadingOverlay active={marking} label="Đang xử lý yêu cầu: Đã đọc" />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>

            {markRead.isError ? (
              <Alert
                className="notification-popover-alert"
                role="alert"
                showIcon
                type="error"
                title="Không thể đánh dấu đã đọc. Vui lòng thử lại."
              />
            ) : null}

            {notifications.hasNextPage ? (
              <div className="notification-popover-footer">
                <Button
                  disabled={notifications.isFetchingNextPage}
                  type="link"
                  onClick={() => void notifications.fetchNextPage()}
                >
                  Xem thêm thông báo
                </Button>
                <LoadingOverlay
                  active={notifications.isFetchingNextPage}
                  label="Đang xử lý yêu cầu: Xem thêm thông báo"
                />
              </div>
            ) : null}
          </>
        ) : (
          <EmptyState
            compact
            icon={<BellOutlined />}
            title="Chưa có thông báo"
            description="Thông báo về đơn hàng, bản quyền và hỗ trợ sẽ xuất hiện tại đây."
          />
        )}
      </div>
    </div>
  );

  return (
    <div className="notification-wrapper">
      <Popover
        content={content}
        overlayClassName="notification-popover-overlay"
        placement="bottomRight"
        trigger="click"
      >
        <Badge count={unread} offset={[-7, 7]} overflowCount={99} size="small">
          <Button
            aria-label="Thông báo"
            aria-describedby={unread > 0 ? unreadDescriptionId : undefined}
            icon={<BellOutlined />}
            type="default"
          />
        </Badge>
      </Popover>
      {/* The visual badge is not announced; expose the unread count as a description
          so the button's accessible name stays "Thông báo". */}
      {unread > 0 ? (
        <span className="sr-only" id={unreadDescriptionId}>
          {unread} thông báo chưa đọc
        </span>
      ) : null}
    </div>
  );
}
