/**
 * Màn hình quản lý và phê duyệt tài liệu kiến thức AI (tầng presentation).
 * Phục vụ 2 vai trò: Provider tải tài liệu sản phẩm lên và System Admin duyệt/công bố cho khách hàng và trợ lý AI.
 */
import { paginationTextControls } from '../theme';
import { LoadingOverlay } from '../components/WorkspacePrimitives';
import { Alert, Button, Drawer, Input, Modal, Pagination, Select, Table, Tag, Upload, message } from 'antd';
import type { UploadProps } from 'antd';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { useAdminPlans, useAdminProducts } from '../../application/catalog/catalogQueries';
import { knowledgeDocumentState, useCreateKnowledgeDocument, useKnowledgeCapabilities, useKnowledgeDocument, useKnowledgeDocuments, usePublishKnowledgeDocument } from '../../application/assistance/knowledgeQueries';
import type { KnowledgeDocumentDto } from '../../infrastructure/api/generated';
import { CodeValue, DataTableFrame, EmptyState, ErrorState, FilterBar, FormActions, FormSection, KeyValueList, LoadingState, PageHeader, Section, StatusChip } from '../components/WorkspacePrimitives';
import { ApiRequestError, describeApiError, useAuth } from '../../application/auth/authContext';
import { useCompactViewport } from '../components/ProviderLicenseSummary';

const documentPageSize = 10;
/** Ghép danh sách các bước còn thiếu thành cụm từ tiếng Việt tự nhiên để hiển thị gợi ý cho người dùng. */
const joinSteps = (steps: readonly string[]) =>
  steps.length > 1 ? `${steps.slice(0, -1).join(', ')} và ${steps.at(-1)}` : steps[0] ?? '';

/**
 * Hiển thị danh sách tài liệu kiến thức theo quyền hạn:
 * - `SYSTEM_ADMIN` (`canApprove`): lọc hàng đợi chờ duyệt, xem nội dung và công bố phiên bản mới.
 * - `PROVIDER_ADMIN`: tải tệp PDF/TXT theo sản phẩm/gói và theo dõi trạng thái duyệt.
 * Tác dụng phụ: gọi mutation tạo tài liệu và mutation công bố tài liệu.
 */
export function AiKnowledgeScreen() {
  const { user } = useAuth();
  const canApprove = user?.role === 'SYSTEM_ADMIN';
  const publish = usePublishKnowledgeDocument();
  const [query, setQuery] = useState('');
  const [params, setParams] = useSearchParams();
  const statusFilter = params.get('status') ?? (canApprove ? 'READY' : '');
  const setStatusFilter = (value: string) => {
    const next = new URLSearchParams(params);
    next.set('status', value);
    setParams(next);
  };
  const [productFilter, setProductFilter] = useState('');
  const [file, setFile] = useState<File>();
  const [productId, setProductId] = useState('');
  const [planId, setPlanId] = useState<string | undefined>();
  const [summary, setSummary] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [selectedSnapshot, setSelected] = useState<KnowledgeDocumentDto>();
  const [publishing, setPublishing] = useState<KnowledgeDocumentDto>();
  const [observedVersion, setObservedVersion] = useState(0);
  const [messageApi, contextHolder] = message.useMessage();
  const compact = useCompactViewport();
  const [documentPage, setDocumentPage] = useState(1);
  // Chỉ tải danh sách sản phẩm/gói và giới hạn tải tệp khi ở chế độ Provider (không phải System Admin duyệt).
  const products = useAdminProducts(!canApprove);
  const plans = useAdminPlans(productId, !canApprove && Boolean(productId));
  const documents = useKnowledgeDocuments();
  const capabilities = useKnowledgeCapabilities(!canApprove);
  const maxFileBytes = capabilities.data?.maxFileBytes;
  const maxFileLabel = maxFileBytes ? `${Number((maxFileBytes / 1024 / 1024).toFixed(2))} MiB` : 'đang tải giới hạn';
  const selected = documents.data?.find((document) => document.id === selectedSnapshot?.id) ?? selectedSnapshot;
  const detail = useKnowledgeDocument(selected?.id);
  const create = useCreateKnowledgeDocument();
  const uploadError = create.error;
  const uploadErrorMessage = uploadError instanceof ApiRequestError && uploadError.code === 'BAD_REQUEST'
    ? 'Thông tin tải lên chưa hợp lệ. Kiểm tra sản phẩm, gói và tệp đã chọn.'
    : describeApiError(uploadError, 'Không thể tải tài liệu. Vui lòng thử lại.');
  // Kiểm tra định dạng, dung lượng và MIME type theo cấu hình `capabilities` từ server; trả về `false` để chặn AntD tự upload.
  const beforeUpload: UploadProps['beforeUpload'] = (file) => {
    if (!maxFileBytes || !/\.(pdf|txt)$/i.test(file.name) || file.size > maxFileBytes || !capabilities.data?.allowedMimeTypes.includes(file.type)) {
      void messageApi.error(`Vui lòng chọn tệp PDF hoặc TXT không quá ${maxFileLabel}.`);
      return Upload.LIST_IGNORE;
    }
    setFile(file);
    return false;
  };
  const documentState = (document: KnowledgeDocumentDto) => knowledgeDocumentState(document, documents.data ?? []);
  // Lưu lại phiên bản đang công bố hiện tại (`observedVersion`) để backend kiểm tra xung đột đồng thời khi công bố.
  const confirmPublication = (document: KnowledgeDocumentDto) => {
    publish.reset();
    setObservedVersion(documents.data?.find((other) => other.providerUserId === document.providerUserId && other.logicalDocumentKey === document.logicalDocumentKey && other.isCurrent)?.version ?? 0);
    setPublishing(document);
  };
  const resetUploadForm = () => {
    setFile(undefined);
    setProductId('');
    setPlanId(undefined);
    setSummary('');
    setTags([]);
  };
  const statusLabels: Record<string, string> = { PUBLISHED: 'Đã công bố', READY: 'Chờ duyệt', PREVIOUS: 'Phiên bản cũ', PENDING: 'Đang tiếp nhận', PROCESSING: 'Đang xử lý', FAILED: 'Xử lý thất bại', ARCHIVED: 'Đã lưu trữ' };
  // Mirrors the "Tải lên" disabled rule (file and product are required) so the reason is visible.
  const missingForUpload = [
    ...(!productId ? ['chọn sản phẩm'] : []),
    ...(!file ? ['chọn tệp tài liệu'] : []),
  ];
  const statusChip = (document: KnowledgeDocumentDto) => <StatusChip tone={document.isCurrent ? 'success' : document.status === 'FAILED' ? 'error' : 'neutral'}>{statusLabels[documentState(document)] ?? 'Trạng thái chưa xác định'}</StatusChip>;
  const documentTitle = (document: KnowledgeDocumentDto) => <Button type="link" onClick={() => setSelected(document)} className="provider-document-link">{document.title}</Button>;
  const documentTags = (document: KnowledgeDocumentDto) => document.tags && document.tags.length > 0 ? (
    <div className="provider-tag-list">
      {document.tags.map((tag) => (
        <Tag key={tag}>{tag}</Tag>
      ))}
    </div>
  ) : null;
  const documentProduct = (document: KnowledgeDocumentDto) => (
    <div>
      <div>{document.productName ?? products.data?.find((product) => product.id === document.productId)?.name ?? '—'}</div>
      {document.planName ? <div className="provider-license-meta">Gói: {document.planName}</div> : null}
    </div>
  );
  const reviewActions = (document: KnowledgeDocumentDto) => <div className="table-actions"><Button aria-label={`Xem chi tiết tài liệu ${document.title}`} onClick={() => setSelected(document)}>Xem chi tiết</Button>{documentState(document) === 'READY' ? <Button disabled={publish.isPending} onClick={() => confirmPublication(document)}>Công bố</Button> : null}</div>;
  const visibleDocuments = (documents.data ?? []).filter((document) => (!productFilter || document.productId === productFilter) && (!statusFilter || documentState(document) === statusFilter) && `${document.title} ${document.logicalDocumentKey} ${(document.tags ?? []).join(' ')}`.toLocaleLowerCase('vi').includes(query.trim().toLocaleLowerCase('vi')));
  /** Chuẩn hóa `logicalDocumentKey` (bỏ dấu, ký tự đặc biệt) để gom các lần tải cùng tên thành phiên bản mới rồi gửi mutation tải lên. */
  const upload = () => {
    if (!file || !productId) return;
    const title = file.name.replace(/\.[^.]+$/, '');
    create.mutate({
      file,
      productId,
      ...(planId ? { planId } : {}),
      logicalDocumentKey: `${productId}/${title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 130) || 'document'}`,
      sourceType: file.name.toLocaleLowerCase('vi').endsWith('.pdf') ? 'PDF' : 'TXT',
      title,
      ...(summary.trim() ? { summary: summary.trim() } : {}),
      ...(tags.length > 0 ? { tags } : {}),
    }, {
      onSuccess: () => {
        resetUploadForm();
        setUploadOpen(false);
        void messageApi.success('Đã tải tài liệu lên.');
      },
    });
  };
  if (!canApprove && (products.isLoading || documents.isLoading)) return <LoadingState variant="table" label="Đang tải tài liệu…" />;

  return (
    <div className={`knowledge-screen provider-workspace${canApprove ? ' knowledge-screen--review' : ''}`}>
      {contextHolder}
      <PageHeader title={canApprove ? 'Duyệt tài liệu' : 'Tài liệu sản phẩm'} description={canApprove ? 'Kiểm tra nội dung tài liệu nhà cung cấp gửi lên và công bố để khách hàng, trợ lý AI sử dụng.' : 'Tải lên và theo dõi tài liệu hướng dẫn dùng cho khách hàng và trợ lý AI.'} action={!canApprove ? <Button onClick={() => { create.reset(); resetUploadForm(); setUploadOpen(true); }} type="primary">Tải tài liệu lên</Button> : undefined} />
      <Modal
        className="knowledge-upload-modal"
        width={880}
        destroyOnHidden
        footer={<FormActions sticky>
          {missingForUpload.length > 0 && !create.isPending ? <span id="knowledge-upload-hint" className="provider-action-hint">Để tải lên, vui lòng {joinSteps(missingForUpload)}.</span> : null}
          <Button disabled={!file || !productId || create.isPending} onClick={upload} type="primary" aria-describedby={missingForUpload.length > 0 && !create.isPending ? 'knowledge-upload-hint' : undefined}>Tải lên</Button>
          <LoadingOverlay active={create.isPending} label="Đang xử lý yêu cầu: Tải lên" />
        </FormActions>}
        onCancel={() => { if (!create.isPending) { resetUploadForm(); setUploadOpen(false); } }}
        open={uploadOpen}
        title="Tải tài liệu sản phẩm"
      >
        <p>Tải tài liệu hướng dẫn sử dụng để khách hàng và trợ lý AI cùng tham khảo sau khi System Admin duyệt. Chấp nhận PDF hoặc TXT tối đa {maxFileLabel}. Tải lại cùng tên cho cùng sản phẩm sẽ tạo phiên bản mới; phiên bản đang công bố vẫn được sử dụng cho đến khi bản mới được duyệt.</p>
        {capabilities.isError ? <ErrorState message="" title="Không thể tải giới hạn tài liệu" action={<Button onClick={() => void capabilities.refetch()}>Thử lại</Button>} /> : null}
        <div className="provider-knowledge-upload">
          <FormSection title="Phạm vi áp dụng">
          <div>
            <label htmlFor="knowledge-upload-product" className="provider-field-label">Sản phẩm của tài liệu<span className="provider-field-required" aria-hidden="true"> *</span><span className="sr-only"> (bắt buộc)</span></label>
            <Select
              id="knowledge-upload-product"
              aria-label="Sản phẩm của tài liệu"
              aria-required="true"
              className="provider-field-control"
              onChange={(value) => { setProductId(value ?? ''); setPlanId(undefined); }}
              options={(products.data ?? []).filter((product) => product.status !== 'ARCHIVED').map((product) => ({ label: product.name, value: product.id }))}
              placeholder="Chọn sản phẩm"
              value={productId || undefined}
            />
          </div>
          <div>
            <label htmlFor="knowledge-upload-plan" className="provider-field-label">Gói bản quyền áp dụng (tùy chọn)</label>
            <Select
              id="knowledge-upload-plan"
              aria-label="Gói bản quyền áp dụng"
              className="provider-field-control"
              allowClear
              disabled={!productId}
              placeholder={productId ? 'Áp dụng cho mọi gói (hoặc chọn gói cụ thể)' : 'Vui lòng chọn sản phẩm trước'}
              value={planId}
              onChange={setPlanId}
              options={(plans.data ?? []).map((plan) => ({ label: `${plan.name} (${plan.code})`, value: plan.id }))}
            />
          </div>
          </FormSection>
          <FormSection title="Nội dung và phân loại">
          <div>
            <label htmlFor="knowledge-upload-summary" className="provider-field-label">Tóm tắt tài liệu (tùy chọn, dùng cho AI và tìm kiếm)</label>
            <Input.TextArea
              id="knowledge-upload-summary"
              aria-label="Tóm tắt tài liệu"
              rows={3}
              placeholder="Tóm tắt ngắn gọn nội dung tài liệu..."
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              maxLength={500}
              showCount
            />
          </div>
          <div>
            <label htmlFor="knowledge-upload-tags" className="provider-field-label">Nhãn phân loại (tags)</label>
            <Select
              id="knowledge-upload-tags"
              mode="tags"
              className="provider-field-control"
              placeholder="Nhập thẻ rồi nhấn Enter (vd: Cài đặt, Kích hoạt, Doanh nghiệp...)"
              value={tags}
              onChange={setTags}
              tokenSeparators={[',']}
            />
          </div>
          </FormSection>
          <FormSection title="Tệp tài liệu">
          <div>
            <label htmlFor="knowledge-upload" className="provider-field-label">Chọn tài liệu hướng dẫn<span className="provider-field-required" aria-hidden="true"> *</span><span className="sr-only"> (bắt buộc)</span></label>
            <Upload
              accept=".pdf,.txt"
              beforeUpload={beforeUpload}
              id="knowledge-upload"
              showUploadList={false}
            >
              <Button disabled={!capabilities.data}>Chọn tệp</Button>
            </Upload>
            {file ? <span className="provider-selected-file">Đã chọn: {file.name}</span> : null}
          </div>
          </FormSection>
          {create.isError ? <ErrorState message="" title={uploadErrorMessage} /> : null}
        </div>
      </Modal>
      {products.isError ? <ErrorState message="" title="Không thể tải danh sách sản phẩm" action={<Button onClick={() => void products.refetch()}>Thử lại</Button>} /> : null}
      {!canApprove ? <Alert showIcon type="info" title="Quy trình duyệt tài liệu" description="Tài liệu do nhà cung cấp tải lên cần được quản trị viên hệ thống duyệt và công bố trước khi khách hàng hoặc trợ lý AI sử dụng. Tài liệu đã công bố vẫn có hiệu lực trong lúc phiên bản mới chờ duyệt." /> : null}
      {publish.isError ? <ErrorState message="" title={describeApiError(publish.error, 'Không thể công bố tài liệu.')} action={<Button onClick={() => { void documents.refetch(); publish.reset(); }}>Tải lại danh sách</Button>} /> : null}
      <Section className="document-list" title={canApprove ? 'Hàng đợi phê duyệt' : 'Danh sách tài liệu'}>
        <FilterBar ariaLabel="Bộ lọc tài liệu">
          {!canApprove ? <label className="ops-filter-field"><span>Sản phẩm</span><Select aria-label="Lọc sản phẩm của tài liệu" value={productFilter} onChange={(value) => setProductFilter(value ?? '')} options={[{ value: '', label: 'Tất cả sản phẩm' }, ...(products.data ?? []).map((product) => ({ value: product.id, label: product.name }))]} /></label> : null}
          <label className="ops-filter-field"><span>Trạng thái</span><Select aria-label="Lọc trạng thái tài liệu" value={statusFilter} onChange={setStatusFilter} options={[{value:'',label:'Tất cả trạng thái'}, ...Object.entries(statusLabels).map(([value, label]) => ({ value, label }))]} /></label>
          <label className="ops-filter-field"><span>Tìm kiếm</span><Input.Search
            aria-label="Tìm tài liệu"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Tìm tài liệu theo tiêu đề, khóa, nhãn..."
            value={query}
          /></label>
        </FilterBar>

        {documents.isError ? <ErrorState message="" title="Không thể tải tài liệu kiến thức." action={<Button disabled={documents.isFetching} onClick={() => void documents.refetch()}>Thử lại</Button>} /> : null}
        {documents.isLoading ? <LoadingState variant="table" label="Đang tải tài liệu…" /> : null}
        {!documents.isLoading && !documents.isError && visibleDocuments.length === 0 ? (
          <EmptyState
            title={canApprove ? documents.data?.length ? 'Không có tài liệu phù hợp với bộ lọc.' : 'Chưa có tài liệu được gửi.' : 'Chưa có tài liệu kiến thức phù hợp.'}
            description={statusFilter || productFilter || query.trim() ? 'Thử thay đổi bộ lọc hoặc xem tất cả trạng thái tài liệu.' : undefined}
            action={statusFilter || productFilter || query.trim() ? (
              <Button onClick={() => { setStatusFilter(''); setProductFilter(''); setQuery(''); }}>Xem tất cả tài liệu</Button>
            ) : undefined}
          />
        ) : null}
        {compact && !documents.isError && visibleDocuments.length > 0 ? (() => {
          const page = Math.min(documentPage, Math.max(1, Math.ceil(visibleDocuments.length / documentPageSize)));
          return <>
            <ul className="provider-card-list" aria-label="Danh sách tài liệu">
              {visibleDocuments.slice((page - 1) * documentPageSize, page * documentPageSize).map((document) => (
                <li className="provider-card" key={document.id}>
                  <div className="provider-card-head provider-card-head--split">
                    <div className="provider-card-head-main">
                      {documentTitle(document)}
                      {documentTags(document)}
                    </div>
                    {statusChip(document)}
                  </div>
                  <dl className="provider-card-grid">
                    {!canApprove ? (
                      <div>
                        <dt>Sản phẩm &amp; Gói</dt>
                        <dd>{documentProduct(document)}</dd>
                      </div>
                    ) : null}
                    <div>
                      <dt>Phiên bản</dt>
                      <dd className="provider-nowrap">v{document.version}</dd>
                    </div>
                    {!canApprove ? (
                      <div className="provider-card-grid-full">
                        <dt>Khóa tài liệu</dt>
                        <dd><CodeValue value={document.logicalDocumentKey} head={12} tail={8} /></dd>
                      </div>
                    ) : null}
                  </dl>
                  {canApprove ? <div className="provider-card-actions">{reviewActions(document)}</div> : null}
                </li>
              ))}
            </ul>
            <Pagination className="provider-card-pagination" {...paginationTextControls} current={page} total={visibleDocuments.length} pageSize={documentPageSize} showSizeChanger={false} hideOnSinglePage onChange={setDocumentPage} />
          </>;
        })() : null}
        {!compact && !documents.isError && visibleDocuments.length > 0 ? <DataTableFrame ariaLabel="Danh sách tài liệu"><Table rowKey="id" dataSource={visibleDocuments} scroll={{ x: canApprove ? 680 : 660 }} pagination={{ ...paginationTextControls,pageSize:10,showSizeChanger:false,hideOnSinglePage:true}} columns={[
          {
            title:'Tài liệu',
            render:(_,document) => (
              <>
                {documentTitle(document)}
                {!canApprove ? <div><CodeValue value={document.logicalDocumentKey} head={12} tail={8} /></div> : null}
                {documentTags(document)}
              </>
            ),
          },
          ...(!canApprove ? [{
            title: 'Sản phẩm & Gói',
            render: (_: unknown, document: KnowledgeDocumentDto) => documentProduct(document),
          }] : []),
          {title:'Phiên bản',dataIndex:'version',render:(value:number) => `v${value}`},
          {title:'Trạng thái duyệt',render:(_,document) => statusChip(document)},
          ...(canApprove ? [{ title: 'Thao tác', render: (_: unknown, document: KnowledgeDocumentDto) => reviewActions(document) }] : []),
        ]} /></DataTableFrame> : null}
      </Section>
      <Drawer className={`knowledge-document-drawer${canApprove ? ' system-drawer' : ''}`} title={selected?.title ?? 'Chi tiết tài liệu'} size="min(720px, 100vw)" open={Boolean(selected)} onClose={() => setSelected(undefined)}>
        <section aria-label="Nội dung tài liệu" className="document-reading-region" tabIndex={0}>
        {selected ? (
          <>
            <div className="provider-document-identity"><CodeValue value={selected.logicalDocumentKey} /><span className="provider-nowrap">v{selected.version}</span><StatusChip tone={selected.isCurrent ? 'success' : selected.status === 'FAILED' ? 'error' : 'neutral'}>{statusLabels[documentState(selected)] ?? selected.status}</StatusChip></div>
            {selected.tags && selected.tags.length > 0 ? (
              <div className="provider-tag-list provider-tag-list--drawer">
                {selected.tags.map((tag) => (
                  <Tag key={tag}>{tag}</Tag>
                ))}
              </div>
            ) : null}
            {selected.summary ? (
              <div className="provider-document-summary">
                <strong>Tóm tắt:</strong> {selected.summary}
              </div>
            ) : null}
            <h2>Nội dung tài liệu</h2>
          </>
        ) : null}
        {detail.isPending ? <LoadingState label="Đang tải nội dung…" rows={4} /> : detail.isError ? <ErrorState message="" title="Không thể tải nội dung tài liệu" action={<Button onClick={() => void detail.refetch()}>Thử lại</Button>} /> : <div className="document-content">{detail.data?.chunks.join('\n\n') || 'Chưa có nội dung để hiển thị.'}</div>}
        {selected ? (
          <KeyValueList items={[
            { label: 'Sản phẩm', value: selected.productName ?? selected.productId ?? 'Chưa cung cấp' },
            { label: 'Gói bản quyền', value: selected.planName ? selected.planName : 'Áp dụng cho mọi gói' },
            ...(canApprove ? [
              { label: 'Phiên bản hiện hành', value: documents.data?.find((document) => document.providerUserId === selected.providerUserId && document.logicalDocumentKey === selected.logicalDocumentKey && document.isCurrent)?.version ?? 'Chưa có bản công bố' },
              { label: 'Mã nhà cung cấp', value: selected.providerUserId ? <CodeValue value={selected.providerUserId} /> : 'Chưa cung cấp' },
            ] : []),
          ]} />
        ) : null}
        {canApprove && selected && documentState(selected) === 'READY' ? <Button type="primary" disabled={detail.isPending || detail.isError || publish.isPending} onClick={() => confirmPublication(selected)}>Công bố tài liệu</Button> : null}
        </section>
      </Drawer>
      <Modal title="Công bố tài liệu?" open={Boolean(publishing)} confirmLoading={publish.isPending} okText="Xác nhận công bố" cancelText="Hủy" onCancel={() => { if (!publish.isPending) setPublishing(undefined); }} onOk={() => {
        if (publishing && !publish.isPending) publish.mutate({ id: publishing.id, expectedCurrentVersion: observedVersion }, { onSuccess: () => { setPublishing(undefined); void messageApi.success('Đã công bố tài liệu.'); } });
      }}>
        <p>{publishing?.title} · v{publishing?.version}</p>
        <p>Phiên bản hiện hành đã đối chiếu: {observedVersion ? `v${observedVersion}` : 'Chưa có bản công bố'}.</p>
        <p>Phiên bản này sẽ được sử dụng cho khách hàng và trợ lý AI thay cho phiên bản hiện hành sau khi hệ thống xác nhận.</p>
        {publish.isError ? <ErrorState message="" title={describeApiError(publish.error, 'Không thể công bố tài liệu.')} /> : null}
      </Modal>
    </div>
  );
}
