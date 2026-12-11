/**
 * Bảng điều khiển giám sát worker, tình trạng đồng bộ blockchain và phục hồi lệnh dead-letter
 * dành cho quản trị hệ thống trong tầng presentation.
 */
import { Alert, Button, Form, Input, Modal, Select, Table, Tooltip, message } from 'antd';
import { BellOutlined, CloudServerOutlined, SafetyCertificateOutlined, SyncOutlined } from '@ant-design/icons';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ApiRequestError, describeApiError } from '../../application/auth/authContext';
import {
  useAssistanceHealth,
  useBlockchainCommandReconciliation,
  useBlockchainCommands,
  useBlockchainLicenseReconciliation,
  useBlockchainReconciliation,
  useBlockchainStatus,
  useDeadLetterRecovery,
} from '../../application/operations/operationsQueries';
import type { DeadLetterRecoveryDto, OperationsChainCommandDto } from '../../infrastructure/api/generated';
import {
  CodeValue,
  DataTableFrame,
  EmptyState,
  ErrorState,
  FilterBar,
  FormActions,
  FormSection,
  KeyValueList,
  LoadingState,
  ModalFocusBoundary,
  PageHeader,
  Section,
  StatCard,
  StatusChip,
  type ExtendedStatusTone,
  useDebouncedValue,
} from './WorkspacePrimitives';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMMAND_PAGE_SIZE = 25;

const commandTypeLabels: Record<string, string> = {
  ISSUE: 'Cấp phát',
  RENEW: 'Gia hạn',
  SUSPEND_LICENSE: 'Tạm ngưng',
  RESUME_LICENSE: 'Khôi phục',
  REVOKE_LICENSE: 'Thu hồi',
  SUSPEND: 'Tạm ngưng',
  RESUME: 'Khôi phục',
  REVOKE: 'Thu hồi',
};

const commandStatusMeta: Record<
  OperationsChainCommandDto['status'],
  { readonly label: string; readonly tone: ExtendedStatusTone }
> = {
  PENDING: { label: 'Đang chờ xử lý', tone: 'primary' },
  SUBMITTED: { label: 'Đã gửi lên chuỗi', tone: 'primary' },
  SUBMITTED_UNKNOWN: { label: 'Đang xử lý (chưa rõ)', tone: 'primary' },
  RETRYABLE_FAILED: { label: 'Lỗi tạm thời', tone: 'warning' },
  DEAD_LETTER: { label: 'Cần xử lý thủ công', tone: 'error' },
  CONFIRMED: { label: 'Đã xác nhận', tone: 'success' },
  ABANDONED: { label: 'Đã hủy bỏ', tone: 'neutral' },
  SUPERSEDED: { label: 'Đã thay thế', tone: 'neutral' },
};

/** Chuyển đổi mã lỗi đặc thù của tầng blockchain/RPC sang thông báo tiếng Việt dễ hiểu cho vận hành. */
function describeBlockchainError(error: unknown, fallback: string): string {
  if (error instanceof ApiRequestError) {
    if (error.code === 'CHAIN_DB_MIGRATION_REQUIRED') {
      return 'Cơ sở dữ liệu chưa được cập nhật (thiếu migration). Liên hệ kỹ thuật.';
    }
    if (error.code === 'CHAIN_RPC_UNAVAILABLE') {
      return 'Không kết nối được nút blockchain (RPC). Thử lại sau.';
    }
    if (error.code === 'CHAIN_RPC_QUOTA_EXCEEDED') {
      return 'Nhà cung cấp RPC blockchain đã hết hạn mức. Hệ thống đang dùng nhà cung cấp dự phòng; nếu vẫn lỗi, cần nâng cấp gói RPC hoặc đổi khóa.';
    }
    if (error.code === 'CHAIN_COMMAND_NOT_FOUND') {
      return 'Không tìm thấy lệnh blockchain cần đối soát.';
    }
    if (error.status === 409) {
      return 'Lệnh đang được xử lý hoặc ở trạng thái không thể đối soát.';
    }
  }
  return describeApiError(error, fallback);
}

/** Định dạng thời điểm cập nhật theo locale `vi-VN`, giữ nguyên chuỗi gốc nếu không parse được. */
function formatUpdatedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('vi-VN');
}

const recoveryModes: { value: DeadLetterRecoveryDto['mode']; label: string }[] = [
  { value: 'REQUEUE_NO_SUBMISSION', label: 'Đưa lại vào hàng đợi nếu chưa gửi' },
  { value: 'RECONCILE_SAME_RAW', label: 'Đối soát lại đúng giao dịch đã ký' },
  { value: 'ABANDON_REVERTED', label: 'Kết thúc lệnh có biên nhận revert' },
  { value: 'ABANDON_NO_EFFECT', label: 'Kết thúc khi có bằng chứng vô hiệu không thể đảo' },
];
const noEffectLabel = recoveryModes.find((item) => item.value === 'ABANDON_NO_EFFECT')?.label ?? 'ABANDON_NO_EFFECT';

/** Hiển thị nhãn trạng thái heartbeat của worker (`UP`, `DOWN`, `UNKNOWN`). */
function WorkerStatus({ value }: { readonly value: string }) {
  return <StatusChip tone={value === 'UP' ? 'success' : value === 'DOWN' ? 'error' : 'warning'}>{value}</StatusChip>;
}

/**
 * Màn hình đối soát blockchain của System Console:
 * theo dõi hàng đợi thông báo/worker, chỉ số đồng bộ chuỗi, đối soát toàn hệ thống hoặc theo từng lệnh/bản quyền,
 * và gửi yêu cầu phục hồi lệnh `DEAD_LETTER`.
 */
export function SystemBlockchainPanel() {
  const blockchainStatus = useBlockchainStatus();
  const reconciliation = useBlockchainReconciliation();
  const reconcileCommand = useBlockchainCommandReconciliation();
  const reconcileLicense = useBlockchainLicenseReconciliation();
  const [confirming, setConfirming] = useState(false);
  const result = reconciliation.data;
  const health = useAssistanceHealth();
  const recovery = useDeadLetterRecovery();
  const [page, setPage] = useState(1);
  const [licenseFilterInput, setLicenseFilterInput] = useState('');
  const debouncedLicenseFilter = useDebouncedValue(licenseFilterInput.trim(), 300);
  const isValidLicenseFilter = UUID_REGEX.test(debouncedLicenseFilter);
  const hasInvalidLicenseFilter = Boolean(debouncedLicenseFilter) && !isValidLicenseFilter;
  const activeLicenseId = isValidLicenseFilter ? debouncedLicenseFilter : undefined;
  const commandsQuery = useBlockchainCommands(page, COMMAND_PAGE_SIZE, activeLicenseId);
  const [reconcilingCommandId, setReconcilingCommandId] = useState<string | null>(null);
  const recoverySectionRef = useRef<HTMLDivElement | null>(null);
  const [commandId, setCommandId] = useState('');
  const [reason, setReason] = useState('');
  const [mode, setMode] = useState<DeadLetterRecoveryDto['mode']>('REQUEUE_NO_SUBMISSION');
  const [evidence, setEvidence] = useState('');
  const [recoveryInput, setRecoveryInput] = useState<{ commandId: string; input: DeadLetterRecoveryDto }>();
  const [inputError, setInputError] = useState('');
  // Kiểm tra định dạng JSON object của bằng chứng trước khi mở hộp thoại xác nhận phục hồi;
  // chế độ ABANDON_NO_EFFECT bắt buộc phải có bằng chứng đi kèm.
  const prepareRecovery = () => {
    setInputError('');
    try {
      const parsed: unknown = evidence.trim() ? JSON.parse(evidence) : undefined;
      if (parsed !== undefined && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) throw new Error();
      if (mode === 'ABANDON_NO_EFFECT' && !parsed) throw new Error();
      setRecoveryInput({ commandId: commandId.trim(), input: { mode, reason: reason.trim(), ...(parsed ? { evidence: parsed as Record<string, unknown> } : {}) } });
    } catch { setInputError('Bằng chứng phải là JSON object; không được bỏ trống khi hủy theo bằng chứng vô hiệu.'); }
  };

  const reconcileCommandMutate = reconcileCommand.mutate;
  const handleReconcileCommand = useCallback(
    (targetCommandId: string) => {
      setReconcilingCommandId(targetCommandId);
      reconcileCommandMutate(targetCommandId, {
        onSuccess: (data) => {
          const statusLabel = commandStatusMeta[data.command.status]?.label ?? data.command.status;
          void message.success(`Đã đối soát lệnh thành công (${statusLabel}).`);
        },
        onError: (error) => {
          void message.error(describeBlockchainError(error, 'Không thể đối soát lệnh blockchain.'));
        },
        onSettled: () => {
          setReconcilingCommandId(null);
        },
      });
    },
    [reconcileCommandMutate],
  );

  const handleReconcileLicense = () => {
    if (!activeLicenseId) return;
    reconcileLicense.mutate(activeLicenseId, {
      onSuccess: (data) => {
        void message.success(`Đã đối soát bản quyền. Số lệnh đã đối soát: ${data.reconciledCommandIds.length}.`);
      },
      onError: (error) => {
        void message.error(describeBlockchainError(error, 'Không thể đối soát bản quyền này.'));
      },
    });
  };

  const handleSelectForRecovery = useCallback((targetCommandId: string) => {
    setCommandId(targetCommandId);
    recoverySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.setTimeout(() => {
      document.getElementById('ops-recovery-mode')?.focus();
    }, 250);
  }, []);

  const commandItems = commandsQuery.data?.items ?? [];
  const commandColumns = useMemo(
    () => [
      {
        title: 'Mã bản quyền',
        dataIndex: 'publicLicenseId',
        render: (value: string) => <CodeValue value={value} />,
      },
      {
        title: 'Loại lệnh',
        dataIndex: 'commandType',
        render: (value: string) => commandTypeLabels[value] ?? value,
      },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        render: (value: OperationsChainCommandDto['status']) => {
          const meta = commandStatusMeta[value] ?? { label: value, tone: 'neutral' as const };
          return <StatusChip tone={meta.tone}>{meta.label}</StatusChip>;
        },
      },
      {
        title: 'Số lần thử',
        dataIndex: 'attemptCount',
        align: 'right' as const,
      },
      {
        title: 'Lỗi gần nhất',
        dataIndex: 'lastError',
        render: (value: string | null) =>
          value ? (
            <Tooltip title={value}>
              <span className="ops-chain-error-cell">{value}</span>
            </Tooltip>
          ) : (
            '—'
          ),
      },
      {
        title: 'Cập nhật lúc',
        dataIndex: 'updatedAt',
        render: (value: string) => <time dateTime={value}>{formatUpdatedAt(value)}</time>,
      },
      {
        title: 'Hành động',
        key: 'actions',
        render: (_: unknown, row: OperationsChainCommandDto) => (
          <div className="table-actions">
            <Button
              size="small"
              icon={<SyncOutlined aria-hidden="true" />}
              loading={reconcileCommand.isPending && reconcilingCommandId === row.commandId}
              disabled={reconcileCommand.isPending && reconcilingCommandId !== row.commandId}
              onClick={() => handleReconcileCommand(row.commandId)}
            >
              Đối soát
            </Button>
            {row.status === 'DEAD_LETTER' ? (
              <Button size="small" onClick={() => handleSelectForRecovery(row.commandId)}>
                Phục hồi
              </Button>
            ) : null}
          </div>
        ),
      },
    ],
    [reconcileCommand.isPending, reconcilingCommandId, handleReconcileCommand, handleSelectForRecovery],
  );

  return <div className="system-screen ops-screen ops-blockchain-screen">
    <PageHeader title="Đối soát blockchain" description="Theo dõi hàng đợi, kiểm tra dữ liệu đã xác nhận và phục hồi lệnh cần xử lý." />
    <Section ariaLabel="Tình trạng worker và thông báo" title="Thông báo và hàng đợi hỗ trợ">
      {health.isPending ? <LoadingState variant="cards" label="Đang tải tình trạng worker…" /> : health.isError ? <ErrorState title="Không thể tải tình trạng worker" message="Tải lại để kiểm tra hàng đợi và heartbeat của worker." onRetry={() => void health.refetch()} /> : <>
        <div className="stat-grid ops-notification-stats">
          <StatCard label="Thông báo chờ gửi" value={health.data.notifications.pending} icon={<BellOutlined />} />
          <StatCard label="Thông báo chờ thử lại" value={health.data.notifications.retryableFailed} icon={<SyncOutlined />} tone="warning" />
          <StatCard label="Thông báo cần xử lý thủ công" value={health.data.notifications.deadLetter} icon={<CloudServerOutlined />} tone="error" />
        </div>
        <KeyValueList className="ops-worker-list" compact items={[
          { label: 'Worker gửi thông báo', value: <WorkerStatus value={health.data.workers?.notifications ?? 'UNKNOWN'} /> },
          { label: 'Worker phân công hỗ trợ', value: <WorkerStatus value={health.data.workers?.supportLeases ?? 'UNKNOWN'} /> },
          { label: 'Worker nhắc hết hạn', value: <WorkerStatus value={health.data.workers?.expiry ?? 'UNKNOWN'} /> },
        ]} />
      </>}
      <p className="ops-status-legend muted-copy">UP: có heartbeat trong hạn. DOWN: chưa nhận heartbeat hoặc worker đã dừng. UNKNOWN: chưa kiểm tra được Redis. Các trạng thái này không chứng minh dịch vụ bên ngoài đã gửi thành công.</p>
    </Section>
    <Section ariaLabel="Tình trạng blockchain" title="Tình trạng blockchain" actions={
        <Button loading={blockchainStatus.isFetching} onClick={() => void blockchainStatus.refetch()}>
          Làm mới
        </Button>
      }>
      {blockchainStatus.isPending ? (
        <LoadingState variant="cards" label="Đang tải tình trạng blockchain…" />
      ) : blockchainStatus.isError ? (
        <ErrorState
          title="Không thể tải tình trạng blockchain"
          message="Chưa xác minh được các chỉ số từ blockchain. Vui lòng thử lại."
          onRetry={() => void blockchainStatus.refetch()}
        />
      ) : (
        <div className="stat-grid ops-chain-stats">{[
            { label: 'Yêu cầu chưa rõ kết quả', value: blockchainStatus.data.unknown_commands },
            { label: 'Sự kiện chờ xác nhận quá 5 phút', value: blockchainStatus.data.pending_events },
            { label: 'Sự kiện bị thay đổi do tổ chức lại chuỗi', value: blockchainStatus.data.reorged_events },
            { label: 'Bản quyền thiếu sự kiện xác nhận', value: blockchainStatus.data.active_without_finality },
          ].map((item) => <StatCard key={item.label} label={item.label} value={item.value} icon={<SafetyCertificateOutlined />} tone={item.value > 0 ? 'warning' : 'neutral'} />)}</div>
      )}
    </Section>
    <Section ariaLabel="Chạy đối soát blockchain" title="Kiểm tra và đồng bộ" actions={<Button type="primary" icon={<SyncOutlined aria-hidden="true" />} loading={reconciliation.isPending} onClick={() => setConfirming(true)}>Đối soát toàn hệ thống</Button>}>
      <p className="muted-copy">Tác vụ kiểm tra biên nhận, tiếp nhận sự kiện và cập nhật dữ liệu hệ thống theo chuỗi đã xác nhận. Các sai lệch còn lại sẽ được báo cáo trong kết quả.</p>
      {reconciliation.isPending ? <p role="status" aria-live="polite">Đang đối soát. Vui lòng chờ kết quả từ hệ thống.</p> : null}
      {reconciliation.isError ? <Alert showIcon type="error" title="Không thể chạy đối soát blockchain." description={describeBlockchainError(reconciliation.error, 'Kết quả lần chạy chưa xác định; dữ liệu có thể đã được cập nhật một phần. Kiểm tra trước khi chạy lại.')} action={<Button onClick={() => setConfirming(true)}>Thử lại</Button>} /> : null}
      {!result && !reconciliation.isPending && !reconciliation.isError ? <EmptyState compact title="Chưa chạy đối soát trong phiên làm việc này." description="Chọn Đối soát toàn hệ thống để kiểm tra và đồng bộ theo dữ liệu blockchain đã xác nhận." /> : null}
    </Section>
    {result ? <Section ariaLabel="Kết quả đối soát" title={<>Kết quả lần chạy gần nhất{reconciliation.isPending || reconciliation.isError ? ' thành công' : ''}</>}>
      <p role="status">{result.processed ? 'Đã thực hiện cập nhật dữ liệu.' : 'Không phát sinh cập nhật dữ liệu trong lần chạy này.'} Kết quả này không đồng nghĩa mọi sai lệch đã được khắc phục.</p>
      <KeyValueList compact className="ops-result-list" items={[
        { label: 'Sự kiện đã ghi nhận', value: result.indexedEvents },
        { label: 'Lệnh đã đối chiếu', value: result.reconciledCommandIds.length },
        { label: 'Bản ghi bản quyền đã đồng bộ lại', value: result.projection.licenseRepairs },
        { label: 'Bản ghi lệnh đã đồng bộ lại', value: result.projection.commandRepairs },
        { label: 'Sai lệch projection còn lại', value: result.projection.remainingMismatches },
        { label: 'Yêu cầu chưa rõ kết quả', value: result.health.unknown_commands },
        { label: 'Sự kiện chờ xác nhận quá 5 phút', value: result.health.pending_events },
        { label: 'Sự kiện bị thay đổi do tổ chức lại chuỗi', value: result.health.reorged_events },
        { label: 'Bản quyền thiếu sự kiện xác nhận', value: result.health.active_without_finality },
      ]} />
      {result.projection.remainingMismatches > 0 || result.health.active_without_finality > 0 ? <Alert showIcon type="warning" title="Vẫn còn sai lệch cần kiểm tra." description="Các số liệu trên phản ánh kết quả do backend xác nhận; không có thao tác sửa thủ công tại đây." /> : null}
    </Section> : null}
    <Section
      ariaLabel="Lệnh blockchain cần xử lý"
      title="Lệnh blockchain cần xử lý"
      actions={
        <Button loading={commandsQuery.isFetching} onClick={() => void commandsQuery.refetch()}>
          Làm mới
        </Button>
      }
    >
      <FilterBar ariaLabel="Bộ lọc lệnh blockchain" className="ops-chain-commands-filters">
        <label className="ops-filter-field ops-chain-license-filter">
          <span>Lọc theo License ID (UUID)</span>
          <Input
            allowClear
            aria-label="Lọc theo License ID"
            placeholder="Nhập UUID bản quyền để lọc hoặc đối soát…"
            status={hasInvalidLicenseFilter ? 'warning' : ''}
            value={licenseFilterInput}
            onChange={(event) => {
              setLicenseFilterInput(event.target.value);
              setPage(1);
            }}
          />
        </label>
        <div className="ops-chain-filter-actions">
          <Button
            icon={<SyncOutlined aria-hidden="true" />}
            disabled={!isValidLicenseFilter || reconcileLicense.isPending}
            loading={reconcileLicense.isPending}
            onClick={handleReconcileLicense}
          >
            Đối soát bản quyền này
          </Button>
        </div>
      </FilterBar>
      {hasInvalidLicenseFilter ? (
        <p className="ops-chain-filter-hint muted-copy" role="status">
          Nhập đúng định dạng UUID (ví dụ 123e4567-e89b-12d3-a456-426614174000) để lọc và đối soát bản quyền.
        </p>
      ) : null}
      {reconcileLicense.isSuccess && reconcileLicense.data ? (
        <Alert
          showIcon
          type="success"
          className="ops-chain-license-result"
          title={`Đã đối soát bản quyền (${reconcileLicense.data.reconciledCommandIds.length} lệnh đã đối soát).`}
        />
      ) : null}
      {reconcileLicense.isError ? (
        <Alert
          showIcon
          type="error"
          className="ops-chain-license-result"
          title="Không thể đối soát bản quyền này."
          description={describeBlockchainError(reconcileLicense.error, 'Vui lòng kiểm tra lại License ID và thử lại.')}
        />
      ) : null}
      {commandsQuery.isPending ? (
        <LoadingState variant="table" label="Đang tải danh sách lệnh blockchain…" />
      ) : commandsQuery.isError ? (
        <ErrorState
          title="Không thể tải danh sách lệnh blockchain"
          message={describeBlockchainError(commandsQuery.error, 'Vui lòng thử lại.')}
          onRetry={() => void commandsQuery.refetch()}
        />
      ) : commandItems.length === 0 ? (
        <EmptyState
          compact
          title="Không có lệnh nào cần xử lý"
          description={activeLicenseId ? 'Không tìm thấy lệnh blockchain nào cho License ID này.' : 'Hàng đợi lệnh blockchain hiện đang ổn định.'}
        />
      ) : (
        <>
          <DataTableFrame ariaLabel="Danh sách lệnh blockchain cần xử lý" className="ops-chain-commands-table">
            <Table<OperationsChainCommandDto>
              rowKey="commandId"
              dataSource={commandItems}
              pagination={false}
              scroll={{ x: 960 }}
              columns={commandColumns}
            />
          </DataTableFrame>
          {page > 1 || Boolean(commandsQuery.data?.hasNextPage) ? (
            <div className="ops-chain-commands-pagination">
              <Button disabled={page <= 1 || commandsQuery.isFetching} onClick={() => setPage((prev) => Math.max(1, prev - 1))}>
                Trang trước
              </Button>
              <span>Trang {page}</span>
              <Button
                disabled={!commandsQuery.data?.hasNextPage || commandsQuery.isFetching}
                onClick={() => setPage((prev) => prev + 1)}
              >
                Trang sau
              </Button>
            </div>
          ) : null}
        </>
      )}
    </Section>
    <Modal modalRender={(node) => <ModalFocusBoundary>{node}</ModalFocusBoundary>} title="Đối soát toàn hệ thống?" open={confirming} okText="Đối soát toàn hệ thống" cancelText="Hủy" onCancel={() => setConfirming(false)} onOk={() => { setConfirming(false); reconciliation.mutate(); }}>
      <p>Tác vụ có thể đồng bộ lại trạng thái lệnh và bản quyền trong hệ thống theo dữ liệu blockchain đã xác nhận. Tiếp tục chạy?</p>
    </Modal>
    <div ref={recoverySectionRef}>
    <Section ariaLabel="Phục hồi lệnh dead-letter" className="ops-recovery-section">
      <Form layout="vertical" className="ops-recovery-form">
      <FormSection title="Phục hồi lệnh cần xử lý" description="Nhập mã lệnh từ chẩn đoán, chọn hành động và cung cấp lý do cùng bằng chứng để backend kiểm tra.">
      <Form.Item label="Mã lệnh cần xử lý (Command UUID)" htmlFor="ops-command-id" required extra={<span id="ops-command-id-help">Định dạng UUID, ví dụ 123e4567-e89b-12d3-a456-426614174000</span>}>
      <Input id="ops-command-id" aria-label="Mã lệnh cần xử lý" aria-describedby="ops-command-id-help" value={commandId} onChange={(event) => setCommandId(event.target.value)} placeholder="Command UUID từ chẩn đoán" />
      </Form.Item>
      <Form.Item label="Cách phục hồi lệnh" htmlFor="ops-recovery-mode" required>
      <Select id="ops-recovery-mode" popupMatchSelectWidth={false} classNames={{ popup: { root: 'ops-recovery-options' } }} aria-label="Cách phục hồi lệnh" value={mode} onChange={setMode} options={recoveryModes} />
      </Form.Item>
      <Form.Item label="Lý do phục hồi lệnh" htmlFor="ops-recovery-reason" required extra={<span id="ops-recovery-reason-help">Tối thiểu 3 ký tự</span>}>
      <Input.TextArea id="ops-recovery-reason" rows={3} aria-label="Lý do phục hồi lệnh" aria-describedby="ops-recovery-reason-help" value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
      </Form.Item>
      <Form.Item label="Bằng chứng phục hồi JSON" htmlFor="ops-recovery-evidence" required={mode === 'ABANDON_NO_EFFECT'} validateStatus={inputError ? 'error' : ''} help={inputError || null} extra={<span id="ops-recovery-evidence-help">Nhập một JSON object. Bắt buộc khi chọn cách phục hồi “{noEffectLabel}”.</span>}>
      <Input.TextArea id="ops-recovery-evidence" rows={4} aria-label="Bằng chứng phục hồi JSON" aria-describedby="ops-recovery-evidence-help" aria-invalid={inputError ? true : undefined} value={evidence} maxLength={16000} onChange={(event) => setEvidence(event.target.value)} placeholder='{ "khóa": "giá trị" }' />
      </Form.Item>
      </FormSection>
      <FormActions><Button type="primary" disabled={recovery.isPending || !UUID_REGEX.test(commandId.trim()) || reason.trim().length < 3} onClick={prepareRecovery}>Kiểm tra và phục hồi lệnh</Button></FormActions>
      </Form>
      {recovery.isError ? <Alert type="error" title="Backend chưa cho phép phục hồi lệnh. Kiểm tra trạng thái, chế độ và bằng chứng trước khi gửi lại." /> : null}
      {recovery.data ? <p role="status">Backend đã xử lý yêu cầu. Trạng thái lệnh: {recovery.data.status}</p> : null}
    </Section>
    </div>
    <Modal modalRender={(node) => <ModalFocusBoundary>{node}</ModalFocusBoundary>} title="Xác nhận phục hồi lệnh" open={Boolean(recoveryInput)} okText="Xác nhận phục hồi" cancelText="Hủy" confirmLoading={recovery.isPending} onCancel={() => { if (!recovery.isPending) setRecoveryInput(undefined); }} onOk={() => { if (recoveryInput && !recovery.isPending) recovery.mutate(recoveryInput, { onSuccess: () => setRecoveryInput(undefined) }); }}>
      <p>Lệnh {recoveryInput?.commandId}, chế độ {recoveryInput?.input.mode}. Backend sẽ kiểm tra bằng chứng và giữ nguyên nonce/giao dịch đã ký theo quy tắc phục hồi. Chế độ kết thúc lệnh là quyết định cuối cho lệnh đó.</p>
    </Modal>
  </div>;
}
