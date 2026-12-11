/**
 * Tầng presentation: hộp thoại xác nhận hủy đơn hàng đang chờ thanh toán của người mua.
 */
import { Alert, Button, Modal } from 'antd';

import { describeApiError } from '../../application/auth/authContext';
import type { OrderSummary, useOrderMutations } from '../../application/orders/orderQueries';
import { LoadingOverlay } from './WorkspacePrimitives';

/**
 * Hiển thị modal xác nhận hủy đơn hàng và khóa toàn bộ thao tác đóng modal trong lúc mutation đang chạy.
 * Gọi `cancelMutation` để hủy đơn và tự động gọi `onClose` khi thành công.
 */
export function OrderCancelModal({
  order,
  cancelMutation,
  onClose,
}: {
  readonly order: OrderSummary | undefined;
  readonly cancelMutation: ReturnType<typeof useOrderMutations>['cancel'];
  readonly onClose: () => void;
}) {
  // Chặn gửi yêu cầu trùng lặp khi mutation hủy đơn đang được thực thi.
  const cancelOrder = () => {
    if (order && !cancelMutation.isPending) {
      cancelMutation.mutate(order.id, { onSuccess: onClose });
    }
  };

  return (
    <>
      <Modal
        centered
        width={460}
        open={Boolean(order)}
        title="Xác nhận hủy đơn hàng"
        okText="Hủy đơn"
        cancelText="Giữ đơn"
        okButtonProps={{ danger: true, disabled: cancelMutation.isPending }}
        cancelButtonProps={{ disabled: cancelMutation.isPending }}
        closable={!cancelMutation.isPending}
        keyboard={!cancelMutation.isPending}
        mask={{ closable: false }}
        onCancel={() => {
          if (!cancelMutation.isPending) onClose();
        }}
        onOk={cancelOrder}
      >
        <div className="buyer-cancel-dialog">
          <p>
            Bạn muốn hủy đơn <strong>{order?.orderNumber}</strong>?
          </p>
          <p className="buyer-cancel-dialog__sub">
            Yêu cầu thanh toán đang chờ sẽ ngừng hiệu lực.
          </p>
          <Alert
            showIcon
            type="warning"
            title="Nếu đã chuyển tiền, hãy giữ đơn và liên hệ hỗ trợ để kiểm tra giao dịch."
          />
          {cancelMutation.isError ? (
            <Alert
              showIcon
              type="error"
              title={describeApiError(
                cancelMutation.error,
                'Không thể hủy đơn hàng. Vui lòng thử lại.',
              )}
              action={
                <Button disabled={cancelMutation.isPending} onClick={cancelOrder}>
                  Thử lại
                </Button>
              }
            />
          ) : null}
        </div>
      </Modal>
      {/* Ant Design memoizes closed modal content. Keep overlay updates outside that boundary. */}
      <LoadingOverlay active={Boolean(order) && cancelMutation.isPending} />
    </>
  );
}
