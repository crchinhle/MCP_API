/**
 * Tầng presentation: panel rà soát các giao dịch thanh toán ngoại lệ/chưa khớp dành cho quản trị viên hệ thống,
 * hỗ trợ phân trang vô hạn, xem chi tiết bằng Drawer và ghi kết luận nghiệp vụ qua Modal.
 */
import { Alert, Button, Drawer, Form, Input, Modal, Select, Table } from 'antd';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { mergeUniqueById } from '../../application/assistance/assistanceQueries';
import { useInfinitePaymentReviews, usePaymentHistory, useReviewPayment } from '../../application/orders/orderQueries';
import type { PaymentReviewDto, ReviewPaymentDto } from '../../infrastructure/api/generated';
import { paginationTextControls } from '../theme';
import { CodeValue, DataTableFrame, EmptyState, ErrorState, KeyValueList, LoadingState, MoneyValue, Section, StatusChip, ModalFocusBoundary, paymentClassificationLabels, paymentClassificationTone, paymentReviewLabels } from './WorkspacePrimitives';

/**
 * Hiển thị danh sách giao dịch cần kiểm tra (`OPEN`) và lịch sử kết quả rà soát đã lưu,
 * đồng thời gọi mutation `useReviewPayment` để xác nhận kết luận (đóng, hoàn tiền, ghép lại đơn hoặc chấp nhận cấp quyền).
 */
export function PaymentReviewPanel() {
  const reviews = useInfinitePaymentReviews();
  const reviewItems = useMemo(
    () => mergeUniqueById(reviews.data?.pages),
    [reviews.data?.pages],
  );
  const payments = usePaymentHistory();
  const review = useReviewPayment();
  const resetReview = review.reset;
  const [params, setParams] = useSearchParams();
  const urlTransactionId = params.get('transactionId') ?? undefined;
  const [manualSelectedId, setManualSelectedId] = useState<string | undefined>(undefined);
  const activeId = urlTransactionId ?? manualSelectedId;
  const activeReviewId = useRef(activeId);
  const [reviewSaved, setReviewSaved] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState('');
  const [resolution, setResolution] = useState<ReviewPaymentDto['resolution']>('NO_ACTION');
  const [refundReference, setRefundReference] = useState('');
  const [orderId, setOrderId] = useState('');
  const [attemptId, setAttemptId] = useState('');
  // Xóa lựa chọn thủ công khi URL có transactionId để ưu tiên mở đúng giao dịch từ đường dẫn.
  useLayoutEffect(() => {
    if (urlTransactionId) setManualSelectedId(undefined);
  }, [urlTransactionId]);

  // Cập nhật ref theo giao dịch đang mở và reset form để tránh callback onSuccess của request cũ đóng nhầm giao dịch mới.
  useLayoutEffect(() => {
    activeReviewId.current = activeId;
    if (activeId) setReviewSaved(false);
    setEditing(false);
    setReason('');
    setResolution('NO_ACTION');
    setRefundReference('');
    setOrderId('');
    setAttemptId('');
    resetReview();
    return () => {
      activeReviewId.current = undefined;
    };
  }, [activeId, resetReview]);
  const selected = reviewItems.find((row) => row.id === activeId);
  const awaitingSourcesForUrl = Boolean(
    urlTransactionId && !selected && (reviews.isLoading || payments.isLoading),
  );
  // Nếu transactionId trên URL chỉ nằm trong lịch sử thanh toán thường (không thuộc hàng đợi rà soát) thì nhường cho PaymentHistorySection mở Drawer.
  const ownedByHistoryOnly = Boolean(
    activeId &&
      activeId === urlTransactionId &&
      !selected &&
      !reviews.isLoading &&
      !payments.isLoading &&
      payments.data?.some((item) => item.transactionId === activeId),
  );
  const drawerOpen = Boolean(activeId) && !awaitingSourcesForUrl && !ownedByHistoryOnly;
  const open = useMemo(
    () => reviewItems.filter((row) => row.reviewStatus === 'OPEN'),
    [reviewItems],
  );
  const closed = useMemo(
    () =>
      reviewItems.filter(
        (row) => row.reviewStatus === 'RESOLVED' || row.reviewStatus === 'CLOSED_NO_ACTION',
      ),
    [reviewItems],
  );
  const time = useCallback((value: string | null | undefined) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('vi-VN') : 'Chưa xác định', []);
  const removeTransactionFromUrl = useCallback(() => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('transactionId');
      return next;
    }, { replace: true });
  }, [setParams]);

  const closeReview = () => {
    setManualSelectedId(undefined);
    setEditing(false);
    resetReview();
    if (urlTransactionId) removeTransactionFromUrl();
  };

  // Chỉ gửi kết luận khi giao dịch còn OPEN, lý do >= 3 ký tự; đính kèm trường phụ tùy theo loại kết luận nghiệp vụ.
  const submitReview = () => {
    if (selected?.reviewStatus !== 'OPEN' || reason.trim().length < 3 || review.isPending) return;
    const input: ReviewPaymentDto = { resolution, reason: reason.trim() };
    if (resolution === 'REFUND_CONFIRMED') {
      input.refundReference = refundReference.trim();
    }
    if (resolution === 'REMATCHED' || resolution === 'ACCEPT_AND_FULFILL') {
      input.orderId = orderId.trim();
      input.paymentAttemptId = attemptId.trim();
    }
    review.mutate({ id: selected.id, input }, {
      onSuccess: (_data, variables) => {
        if (variables.id !== activeReviewId.current) return;
        setReviewSaved(true);
        closeReview();
      },
    });
  };

  const columns = useMemo(
    () => [
      { title: 'Giao dịch / đơn hàng', render: (_: unknown, row: PaymentReviewDto) => <div className="ops-cell-lines"><CodeValue value={row.orderNumber ?? row.providerEventId} /><small>{row.providerTransactionReference ?? 'Chưa có mã giao dịch'}</small></div> },
      { title: 'Phân loại', dataIndex: 'classification', render: (value: string) => <StatusChip tone={paymentClassificationTone(value)}>{paymentClassificationLabels[value] ?? 'Chưa xác định'}</StatusChip> },
      { title: 'Số tiền', align: 'right' as const, dataIndex: 'amountVnd', render: (value: number) => <MoneyValue amount={value} /> },
      { title: 'Thời gian', dataIndex: 'receivedAt', render: (value: string) => <span className="ops-time">{time(value)}</span> },
      { title: 'Rà soát', dataIndex: 'reviewStatus', render: (value: string) => <StatusChip tone={value === 'OPEN' ? 'warning' : value === 'RESOLVED' || value === 'CLOSED_NO_ACTION' ? 'success' : 'neutral'}>{paymentReviewLabels[value] ?? 'Chưa xác định'}</StatusChip> },
      { title: 'Thao tác', render: (_: unknown, row: PaymentReviewDto) => <Button onClick={() => { if (urlTransactionId) removeTransactionFromUrl(); setManualSelectedId(row.id); resetReview(); }}>{row.reviewStatus === 'OPEN' ? 'Kiểm tra giao dịch' : 'Xem chi tiết rà soát'}</Button> },
    ],
    [removeTransactionFromUrl, resetReview, time, urlTransactionId],
  );
  return <Section ariaLabel="Xử lý thanh toán cần kiểm tra" className="ops-review-section" title="Thanh toán cần kiểm tra" description="Rà soát các giao dịch chưa có kết luận và tra cứu bằng chứng đã lưu." actions={<Button onClick={() => setHistoryOpen((value) => !value)} aria-expanded={historyOpen}>Lịch sử rà soát</Button>}>
    {reviews.isLoading ? <LoadingState variant="table" /> : reviews.isError ? <ErrorState title="Không thể tải giao dịch cần kiểm tra" message="Vui lòng tải lại danh sách trước khi rà soát giao dịch." action={<Button loading={reviews.isFetching} onClick={() => void reviews.refetch()}>Thử lại</Button>} /> : <>
      {open.length ? <DataTableFrame className="ops-review-table" ariaLabel="Giao dịch cần rà soát"><p className="ops-table-scroll-hint muted-copy">Cuộn ngang để xem thêm cột.</p><Table<PaymentReviewDto> pagination={{ ...paginationTextControls, pageSize: 5, showSizeChanger: false, showLessItems: true, responsive: true }} rowKey="id" dataSource={open} scroll={{ x: 1160 }} columns={columns} /></DataTableFrame> : <EmptyState compact title="Không có giao dịch cần kiểm tra" description="Các giao dịch cần rà soát sẽ xuất hiện tại đây. Kết quả đã xử lý vẫn có trong Lịch sử rà soát." />}
      {historyOpen ? <><h3 className="ops-subheading">Kết quả rà soát đã lưu</h3><DataTableFrame className="ops-review-table" ariaLabel="Kết quả rà soát đã lưu"><p className="ops-table-scroll-hint muted-copy">Cuộn ngang để xem thêm cột.</p><Table<PaymentReviewDto> rowKey="id" dataSource={closed} columns={columns} scroll={{ x: 1160 }} pagination={{ ...paginationTextControls, pageSize: 5, showLessItems: true, responsive: true }} locale={{ emptyText: <EmptyState compact title="Chưa có kết quả rà soát đã lưu." description="Kết quả sẽ xuất hiện sau khi giao dịch được kiểm tra." /> }} /></DataTableFrame></> : null}
      {reviews.hasNextPage ? (
        <div className="buyer-pagination-bar">
          <Button
            loading={reviews.isFetchingNextPage}
            onClick={() => void reviews.fetchNextPage()}
          >
            Tải thêm
          </Button>
        </div>
      ) : null}
    </>}
    {reviewSaved ? <p role="status">Đã lưu kết quả kiểm tra.</p> : null}
    <Drawer className="system-drawer" title="Chi tiết rà soát thanh toán" size={560} open={drawerOpen} onClose={closeReview}>
      {activeId && !selected && !reviews.isLoading ? <Alert type="warning" title="Không tìm thấy giao dịch hoặc quyền truy cập đã thay đổi." /> : null}
      {selected ? <><KeyValueList compact items={[
        { label: 'Mã đơn', value: selected.orderNumber ? <CodeValue value={selected.orderNumber} /> : 'Chưa gắn đơn' }, { label: 'Sự kiện', value: <CodeValue value={selected.providerEventId} /> },
        { label: 'Mã giao dịch', value: selected.providerTransactionReference ? <CodeValue value={selected.providerTransactionReference} /> : 'Chưa cung cấp' }, { label: 'Số tiền', value: <MoneyValue amount={selected.amountVnd} /> },
        { label: 'Phân loại', value: paymentClassificationLabels[selected.classification] ?? 'Chưa xác định' }, { label: 'Trạng thái rà soát', value: paymentReviewLabels[selected.reviewStatus ?? ''] ?? 'Chưa xác định' },
        { label: 'Thời gian giao dịch', value: time(selected.providerOccurredAt) }, { label: 'Thời gian tiếp nhận', value: time(selected.receivedAt) },
        { label: 'Thời gian rà soát', value: time(selected.reviewedAt) }, { label: 'Lý do / bằng chứng đã lưu', value: selected.reviewReason ?? 'Chưa ghi nhận' },
      ]} /><p className="muted-copy ops-drawer-note">Chọn đúng kết quả nghiệp vụ. Xác nhận hoàn tiền chỉ ghi bằng chứng tiền đã hoàn; ghép lại hoặc chấp nhận giao dịch có thể cấp bản quyền khi backend kiểm tra hợp lệ.</p>
      {selected.reviewStatus === 'OPEN' ? <div className="ops-drawer-actions"><Button type="primary" onClick={() => { setReason(''); setResolution('NO_ACTION'); setRefundReference(''); setOrderId(selected.orderId ?? ''); setAttemptId(''); review.reset(); setEditing(true); }}>Ghi kết quả kiểm tra</Button></div> : null}</> : null}
    </Drawer>
    <Modal modalRender={(node) => <ModalFocusBoundary>{node}</ModalFocusBoundary>} open={editing && Boolean(selected)} title="Xác nhận kết quả kiểm tra" okText="Lưu kết quả" cancelText="Hủy" confirmLoading={review.isPending} okButtonProps={{ disabled: reason.trim().length < 3 || (resolution === 'REFUND_CONFIRMED' && refundReference.trim().length < 3) || (['REMATCHED','ACCEPT_AND_FULFILL'].includes(resolution) && (!orderId.trim() || !attemptId.trim())) }} onCancel={() => { if (!review.isPending) setEditing(false); }} onOk={submitReview}>
      <Form layout="vertical">
        <Form.Item label="Kết quả kiểm tra" htmlFor="ops-review-resolution"><Select id="ops-review-resolution" aria-label="Kết quả kiểm tra thanh toán" value={resolution} onChange={setResolution} disabled={review.isPending} options={[{ value: 'NO_ACTION', label: 'Đóng, không thực hiện thêm' }, { value: 'REFUND_CONFIRMED', label: 'Đã xác nhận hoàn tiền' }, ...(['UNMATCHED','INVALID','AMOUNT_MISMATCH'].includes(selected?.classification ?? '') ? [{ value: 'REMATCHED', label: 'Ghép lại đúng đơn và cấp quyền' }] : []), ...(['UNMATCHED','INVALID'].includes(selected?.classification ?? '') ? [{ value: 'ACCEPT_AND_FULFILL', label: 'Chấp nhận và cấp quyền' }] : [])]} /></Form.Item>
        {resolution === 'REFUND_CONFIRMED' ? <Form.Item label="Mã bằng chứng hoàn tiền" htmlFor="ops-review-refund-ref" required><Input id="ops-review-refund-ref" aria-label="Mã bằng chứng hoàn tiền" value={refundReference} onChange={(event) => setRefundReference(event.target.value)} /></Form.Item> : null}
        {['REMATCHED','ACCEPT_AND_FULFILL'].includes(resolution) ? <><Form.Item label="UUID đơn hàng" htmlFor="ops-review-order-id" required><Input id="ops-review-order-id" aria-label="UUID đơn hàng" value={orderId} onChange={(event) => setOrderId(event.target.value)} /></Form.Item><Form.Item label="UUID lần thanh toán" htmlFor="ops-review-attempt-id" required><Input id="ops-review-attempt-id" aria-label="UUID lần thanh toán" value={attemptId} onChange={(event) => setAttemptId(event.target.value)} /></Form.Item><Alert type="warning" title="Backend chỉ cấp quyền khi số tiền, điều khoản và thời điểm đều hợp lệ. Đơn hết hạn hoặc đã hủy không được mở lại." /></> : null}
        <Form.Item label="Lý do và bằng chứng" htmlFor="ops-review-reason" required help="Nhập từ 3 đến 1000 ký tự."><Input.TextArea id="ops-review-reason" aria-label="Lý do xử lý thanh toán" maxLength={1000} value={reason} disabled={review.isPending} onChange={(event) => setReason(event.target.value)} /></Form.Item>
      </Form>
      {review.isError ? <Alert type="error" title="Không thể lưu kết quả. Kiểm tra giao dịch và thử lại." /> : null}
    </Modal>
  </Section>;
}
