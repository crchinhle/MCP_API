/**
 * Màn hình quản trị danh mục sản phẩm và gói bán của nhà cung cấp (tầng presentation).
 * Cho phép tạo, chỉnh sửa, công bố, lưu trữ và xóa nháp sản phẩm cùng các gói bản quyền đi kèm.
 */
import { paginationTextControls } from '../theme';
import { LoadingOverlay } from '../components/WorkspacePrimitives';
import { Button, Collapse, Form, Input, InputNumber, Modal, Pagination, Popconfirm, Select, Switch, Table, message, Dropdown } from 'antd';
import { DownOutlined } from '@ant-design/icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { mergePlanEntitlements, splitPlanEntitlements } from './planEntitlements.js';

import { describeApiError } from '../../application/auth/authContext';
import {
  useAdminPlans,
  useAdminProducts,
  useCatalogMutations,
  type AdminPlan,
  type AdminProduct,
  type PlanInput,
  type ProductInput,
} from '../../application/catalog/catalogQueries';
import { CodeValue, DataTableFrame, EmptyState, ErrorState, FilterBar, FormActions, FormSection, LoadingState, PageHeader, Section, StatusChip, MoneyValue } from '../components/WorkspacePrimitives';
import { useCompactViewport } from '../components/ProviderLicenseSummary';

type ProductFormValues = ProductInput;

interface PlanFormValues extends Omit<PlanInput, 'entitlements'> {
  readonly desktopEntitlement?: boolean;
  readonly advancedEntitlementsText?: string;
}

function productStatusTone(status: string) {
  if (status === 'PUBLISHED') return 'success' as const;
  return 'neutral' as const;
}

function productStatusLabel(status: string) {
  return status === 'PUBLISHED' ? 'Đã công bố' : status === 'DRAFT' ? 'Bản nháp' : 'Đã lưu trữ';
}

// Giới hạn trang hiện tại trong khoảng hợp lệ để tránh trang trống sau khi lọc hoặc xóa mục.
const cardPageSize = 10;
const clampPage = (page: number, total: number) => Math.min(page, Math.max(1, Math.ceil(total / cardPageSize)));

/**
 * Màn hình danh mục sản phẩm và gói bán của nhà cung cấp.
 * Đồng bộ bộ lọc trạng thái và thao tác mở nhanh form tạo sản phẩm (?create=product) qua URL search params.
 */
export function ProviderCatalogScreen() {
  const [searchParams, setSearchParams] = useSearchParams();
  const createRequested = searchParams.get('create') === 'product';
  const previousCreate = useRef(false);
  const [query, setQuery] = useState('');
  const [focusedProductId, setFocusedProductId] = useState<string | null>(null);
  const requestedStatus = searchParams.get('status') ?? '';
  const statusFilter = ['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(requestedStatus) ? requestedStatus : '';
  const setStatusFilter = (value: string) => setSearchParams((previous) => {
    const next = new URLSearchParams(previous);
    if (value) next.set('status', value);
    else next.delete('status');
    return next;
  }, { replace: true });
  const [sortBy, setSortBy] = useState('name');
  const compact = useCompactViewport();
  const [productPage, setProductPage] = useState(1);
  const [planPage, setPlanPage] = useState(1);
  const [productOpen, setProductOpen] = useState(createRequested);
  const [planOpen, setPlanOpen] = useState(false);
  const [productDirty, setProductDirty] = useState(false);
  const [planDirty, setPlanDirty] = useState(false);
  const [editingProduct, setEditingProduct] = useState<AdminProduct | null>(null);
  const [deletingProduct, setDeletingProduct] = useState<AdminProduct | null>(null);
  const [editingPlan, setEditingPlan] = useState<AdminPlan | null>(null);
  const [desktopChanged, setDesktopChanged] = useState(false);
  const [messageApi, contextHolder] = message.useMessage();
  const [modal, modalContextHolder] = Modal.useModal();
  const [productForm] = Form.useForm<ProductFormValues>();
  const [planForm] = Form.useForm<PlanFormValues>();
  const billingCycle = Form.useWatch('billingCycle', planForm);
  const products = useAdminProducts();
  const plans = useAdminPlans();
  const mutations = useCatalogMutations();
  const resetCreateProduct = mutations.createProduct.reset;
  const resetUpdateProduct = mutations.updateProduct.reset;
  const catalogError = products.error ?? plans.error;
  const mutationError = Object.values(mutations).find((mutation) => mutation.error)?.error;
  const mutationPending = Object.values(mutations).some((mutation) => mutation.isPending);

  // Tự động mở hoặc đóng modal tạo sản phẩm theo query param ?create=product sau khi dữ liệu danh mục tải xong.
  useEffect(() => {
    if (products.isPending || plans.isPending) return;
    if (createRequested) {
      resetCreateProduct();
      resetUpdateProduct();
      setEditingProduct(null);
      setProductDirty(false);
      productForm.resetFields();
      setProductOpen(true);
    } else if (previousCreate.current) {
      setProductOpen(false);
    }
    previousCreate.current = createRequested;
  }, [createRequested, productForm, resetCreateProduct, resetUpdateProduct, products.isPending, plans.isPending]);

  // Đồng bộ thời hạn mặc định theo chu kỳ thanh toán (1 tháng cho MONTHLY, 12 tháng cho YEARLY).
  useEffect(() => {
    if (billingCycle) planForm.setFieldValue('durationMonths', billingCycle === 'MONTHLY' ? 1 : 12);
  }, [billingCycle, planForm]);

  // Chặn đóng modal khi đang gửi mutation và hỏi xác nhận nếu form có thay đổi chưa lưu.
  const closeProduct = (force = false) => {
    if (!force && (mutations.createProduct.isPending || mutations.updateProduct.isPending)) return;
    if (!force && productDirty) {
      modal.confirm({ title: 'Bỏ thay đổi chưa lưu?', content: 'Các thay đổi trong form sẽ bị mất.', okText: 'Bỏ thay đổi', cancelText: 'Tiếp tục chỉnh sửa', onOk: () => closeProduct(true) });
      return;
    }
    setProductOpen(false);
    if (createRequested) setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('create');
      return next;
    });
    setEditingProduct(null);
    setProductDirty(false);
    productForm.resetFields();
  };
  const closePlan = (force = false) => {
    if (!force && (mutations.createPlan.isPending || mutations.updatePlan.isPending)) return;
    if (!force && planDirty) {
      modal.confirm({ title: 'Bỏ thay đổi chưa lưu?', content: 'Các thay đổi trong form sẽ bị mất.', okText: 'Bỏ thay đổi', cancelText: 'Tiếp tục chỉnh sửa', onOk: () => closePlan(true) });
      return;
    }
    setPlanOpen(false);
    setEditingPlan(null);
    setPlanDirty(false);
    planForm.resetFields();
  };
  const openProduct = useCallback((product?: AdminProduct) => {
    setProductDirty(false);
    mutations.createProduct.reset();
    mutations.updateProduct.reset();
    setEditingProduct(product ?? null);
    productForm.resetFields();
    productForm.setFieldsValue(product ? { code: product.code, name: product.name, description: product.description ?? '', imageUrl: product.imageUrl ?? '' } : {});
    setProductOpen(true);
  }, [mutations.createProduct, mutations.updateProduct, productForm]);
  const openPlan = useCallback((plan?: AdminPlan, productId?: string) => {
    setPlanDirty(false);
    mutations.createPlan.reset();
    mutations.updatePlan.reset();
    setDesktopChanged(false);
    setEditingPlan(plan ?? null);
    planForm.resetFields();
    const entitlements = splitPlanEntitlements(plan?.entitlements);
    planForm.setFieldsValue(plan ? { productId: plan.productId, code: plan.code, name: plan.name, billingCycle: plan.billingCycle, durationMonths: plan.durationMonths, priceVnd: plan.priceVnd, maxActiveDevices: plan.maxActiveDevices, desktopEntitlement: entitlements.desktop, advancedEntitlementsText: Object.keys(entitlements.advanced).length ? JSON.stringify(entitlements.advanced, null, 2) : '' } : { ...(productId ? { productId } : {}), desktopEntitlement: false, advancedEntitlementsText: '' });
    setPlanOpen(true);
  }, [mutations.createPlan, mutations.updatePlan, planForm]);
  const submitProduct = (values: ProductFormValues) => {
    const common = {
      name: values.name.trim(),
      ...(values.imageUrl?.trim() ? { imageUrl: values.imageUrl.trim() } : {}),
      ...(values.description !== undefined ? { description: values.description.trim() } : {}),
    };
    const request = editingProduct
      ? mutations.updateProduct.mutateAsync({ id: editingProduct.id, input: common })
      : mutations.createProduct.mutateAsync({ code: values.code.trim(), ...common });
    void request.then(() => { closeProduct(true); void messageApi.success(editingProduct ? 'Đã cập nhật sản phẩm.' : 'Đã tạo sản phẩm nháp.'); }).catch(() => undefined);
  };
  // Kiểm tra ràng buộc nghiệp vụ trước khi gửi: thời hạn khớp chu kỳ, số nguyên dương và JSON quyền lợi hợp lệ.
  const submitPlan = (values: PlanFormValues) => {
    const expectedDuration = values.billingCycle === 'MONTHLY' ? 1 : 12;
    if (values.durationMonths !== expectedDuration) {
      planForm.setFields([{ name: 'durationMonths', errors: [`Gói ${values.billingCycle === 'MONTHLY' ? 'MONTHLY' : 'YEARLY'} phải có thời hạn ${expectedDuration} tháng.`] }]);
      return;
    }
    if (![values.priceVnd, values.maxActiveDevices].every((value) => Number.isSafeInteger(value) && value > 0)) {
      planForm.setFields([{ name: 'priceVnd', errors: ['Giá và các giới hạn phải là số nguyên dương.'] }]);
      return;
    }
    let entitlements: Record<string, unknown>;
    try {
      entitlements = mergePlanEntitlements(Boolean(values.desktopEntitlement), values.advancedEntitlementsText ?? '', desktopChanged ? undefined : editingPlan?.entitlements.desktop);
    } catch {
      planForm.setFields([{ name: 'advancedEntitlementsText', errors: ['Quyền lợi nâng cao phải là JSON object hợp lệ với khóa chuẩn và giá trị JSON hợp lệ (kể cả object, mảng và null). Không nhập desktop ở đây.'] }]);
      return;
    }
    const updateInput = { name: values.name.trim(), billingCycle: values.billingCycle, durationMonths: values.durationMonths, priceVnd: values.priceVnd, maxActiveDevices: values.maxActiveDevices, entitlements };
    const createInput = { productId: values.productId, code: values.code.trim(), ...updateInput };
    const request = editingPlan ? mutations.updatePlan.mutateAsync({ id: editingPlan.id, input: updateInput }) : mutations.createPlan.mutateAsync(createInput);
    void request.then(() => { closePlan(true); void messageApi.success(editingPlan ? 'Đã cập nhật gói.' : 'Đã tạo gói nháp.'); }).catch(() => undefined);
  };
  // Thực thi mutation chuyển trạng thái (công bố/lưu trữ) và chặn thao tác trùng khi có mutation khác đang chạy.
  const run = useCallback((action: 'publishProduct' | 'archiveProduct' | 'publishPlan' | 'archivePlan', id: string) => {
    if (mutationPending) return;
    const mutation = mutations[action];
    void mutation.mutateAsync(id).then(() => void messageApi.success('Đã cập nhật danh mục.')).catch(() => undefined);
  }, [messageApi, mutationPending, mutations]);
  const deleteDraft = useCallback((product: AdminProduct) => {
    if (product.status !== 'DRAFT' || mutationPending) return;
    mutations.deleteProduct.reset();
    setDeletingProduct(product);
  }, [mutationPending, mutations.deleteProduct]);
  const planActions = useCallback((record: AdminPlan) => <div className="table-actions">{record.status === 'DRAFT' ? <Button disabled={mutationPending} size="small" onClick={() => openPlan(record)}>Sửa</Button> : null}{record.status === 'DRAFT' ? <Button disabled={mutationPending} size="small" onClick={() => run('publishPlan', record.id)}>Công bố</Button> : null}{record.status === 'PUBLISHED' ? <Button disabled={mutationPending} size="small" onClick={() => run('archivePlan', record.id)}>Lưu trữ</Button> : null}{record.status === 'DRAFT' ? <Popconfirm title="Xóa gói nháp?" description="Thao tác này không thể hoàn tác." okText="Xóa" cancelText="Giữ lại" onConfirm={() => { void mutations.deletePlan.mutateAsync(record.id).then(() => { void messageApi.success('Đã xóa gói nháp.'); }).catch(() => undefined); }}><Button disabled={mutationPending} danger size="small">Xóa</Button></Popconfirm> : null}</div>, [messageApi, mutationPending, mutations.deletePlan, openPlan, run]);
  const productActions = useCallback((record: AdminProduct) => <Dropdown trigger={['click']} menu={{ items: [{key:'detail',label:'Xem gói'},{key:'edit',label:'Sửa',disabled:record.status !== 'DRAFT'},{key:'publish',label:'Công bố',disabled:record.status !== 'DRAFT'},{key:'archive',label:'Lưu trữ',disabled:record.status !== 'PUBLISHED'}, ...(record.status === 'DRAFT' ? [{key:'delete',label:'Xóa bản nháp',danger:true}] : [])], onClick: ({key}) => {if(key==='detail')setFocusedProductId(record.id); if(key==='edit')openProduct(record); if(key==='publish')run('publishProduct',record.id); if(key==='archive')run('archiveProduct',record.id); if(key==='delete')deleteDraft(record);}}}><Button disabled={mutationPending} size="small" aria-label={`Thao tác sản phẩm ${record.name}`}>Thao tác <DownOutlined aria-hidden="true" /></Button></Dropdown>, [deleteDraft, mutationPending, openProduct, run]);
  const plansByProductId = useMemo(() => {
    const map = new Map<string, AdminPlan[]>();
    for (const plan of plans.data ?? []) {
      const list = map.get(plan.productId);
      if (list) list.push(plan);
      else map.set(plan.productId, [plan]);
    }
    return map;
  }, [plans.data]);
  // Lọc theo trạng thái và khớp từ khóa trên cả thông tin sản phẩm lẫn các gói con thuộc sản phẩm đó.
  const visibleProducts = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase('vi');
    const matchesQuery = (value: string) => value.toLocaleLowerCase('vi').includes(normalized);
    return (products.data ?? [])
      .filter((product) =>
        (!statusFilter || product.status === statusFilter) &&
        (matchesQuery(`${product.name} ${product.code}`) ||
          (plansByProductId.get(product.id)?.some((plan) => matchesQuery(`${plan.name} ${plan.code}`)) ?? false)),
      )
      .sort((a, b) =>
        sortBy === 'status'
          ? a.status.localeCompare(b.status)
          : sortBy === 'name-desc'
            ? b.name.localeCompare(a.name, 'vi')
            : a.name.localeCompare(b.name, 'vi'),
      );
  }, [plansByProductId, products.data, query, sortBy, statusFilter]);
  const planColumns = useMemo(() => [
    { title: 'Mã', dataIndex: 'code', render: (value: string) => <CodeValue value={value} /> },
    { title: 'Tên gói', dataIndex: 'name' },
    { title: 'Chu kỳ', dataIndex: 'billingCycle', render: (value: string) => value === 'MONTHLY' ? 'Hàng tháng' : 'Hàng năm' },
    { title: 'Giá', dataIndex: 'priceVnd', align: 'right' as const, render: (value: number) => <MoneyValue amount={value} /> },
    { title: 'Thiết bị', dataIndex: 'maxActiveDevices', align: 'right' as const },
    { title: 'Trạng thái', dataIndex: 'status', render: (value: string) => <StatusChip tone={productStatusTone(value)}>{value === 'PUBLISHED' ? 'Đã công bố' : value === 'DRAFT' ? 'Bản nháp' : 'Đã lưu trữ'}</StatusChip> },
    { title: 'Thao tác', render: (_: unknown, record: AdminPlan) => planActions(record) },
  ], [planActions]);
  const productColumns = useMemo(() => [
    { title: 'Sản phẩm', render: (_: unknown, product: AdminProduct) => <Button type="link" className="provider-product-link" onClick={() => setFocusedProductId(product.id)}>{product.name}</Button> },
    { title: 'Mã', dataIndex: 'code', render: (value: string) => <CodeValue value={value} /> },
    { title: 'Số gói', align: 'right' as const, render: (_: unknown, product: AdminProduct) => plansByProductId.get(product.id)?.length ?? 0 },
    { title: 'Trạng thái', dataIndex: 'status', render: (value: string) => <StatusChip tone={productStatusTone(value)}>{productStatusLabel(value)}</StatusChip> },
    { title: 'Thao tác', render: (_: unknown, record: AdminProduct) => productActions(record) },
  ], [plansByProductId, productActions]);
  const currentProductPage = clampPage(productPage, visibleProducts.length);
  const renderPlanCards = (productPlans: AdminPlan[]) => {
    const page = clampPage(planPage, productPlans.length);
    return <>
      <ul className="provider-card-list" aria-label="Danh sách gói">
        {productPlans.slice((page - 1) * cardPageSize, page * cardPageSize).map((plan) => (
          <li className="provider-card" key={plan.id}>
            <div className="provider-card-head provider-card-head--split">
              <strong className="provider-card-title">{plan.name}</strong>
              <StatusChip tone={productStatusTone(plan.status)}>{productStatusLabel(plan.status)}</StatusChip>
            </div>
            <dl className="provider-card-grid">
              <div className="provider-card-grid-full"><dt>Mã</dt><dd><CodeValue value={plan.code} /></dd></div>
              <div><dt>Chu kỳ</dt><dd>{plan.billingCycle === 'MONTHLY' ? 'Hàng tháng' : 'Hàng năm'}</dd></div>
              <div><dt>Thiết bị</dt><dd className="provider-nowrap">{plan.maxActiveDevices}</dd></div>
              <div className="provider-card-grid-inline"><dt>Giá</dt><dd><MoneyValue amount={plan.priceVnd} align="left" /></dd></div>
            </dl>
            {plan.status !== 'ARCHIVED' ? <div className="provider-card-actions">{planActions(plan)}</div> : null}
          </li>
        ))}
      </ul>
      <Pagination className="provider-card-pagination" {...paginationTextControls} current={page} total={productPlans.length} pageSize={cardPageSize} showSizeChanger={false} hideOnSinglePage onChange={setPlanPage} />
    </>;
  };
  const renderPlans = (product: AdminProduct) => {
      const productPlans = plansByProductId.get(product.id) ?? [];
      return (
      <Section className="provider-plans-section" title={<>Gói của {product.name}</>} actions={<Button onClick={() => openPlan(undefined, product.id)} disabled={product.status === 'ARCHIVED' || mutationPending}>Tạo gói</Button>}>
        {!plans.isLoading && !plans.isError && productPlans.length === 0 ? <EmptyState title="Chưa có gói sản phẩm" /> : null}
        {compact && !plans.isLoading && !plans.isError && productPlans.length > 0 ? renderPlanCards(productPlans) : null}
        {!compact && !plans.isLoading && !plans.isError && productPlans.length > 0 ? <DataTableFrame ariaLabel="Danh sách gói"><Table dataSource={productPlans} pagination={{ ...paginationTextControls, pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }} rowKey="id" scroll={{ x: 760 }} columns={planColumns} /></DataTableFrame> : null}
      </Section>
      );
  };
  if (products.isLoading || plans.isLoading) return <LoadingState variant="table" label="Đang tải danh mục" />;

  return (
    <div className="provider-catalog-screen provider-workspace">
      {contextHolder}
      {modalContextHolder}
      <PageHeader title="Sản phẩm và gói bán" description="Tạo sản phẩm, cấu hình gói bán và công bố lên danh mục." action={<Button type="primary" onClick={() => openProduct()}>Thêm sản phẩm</Button>} />
      <Section title="Danh mục sản phẩm" description={!(focusedProductId && products.data?.some((product) => product.id === focusedProductId)) && products.data?.length ? `${visibleProducts.length} sản phẩm` : undefined}>
      <FilterBar ariaLabel="Bộ lọc danh mục"><Input.Search aria-label="Tìm sản phẩm hoặc gói" placeholder="Tìm theo tên hoặc mã" value={query} onChange={(event) => setQuery(event.target.value)} /><Select aria-label="Lọc trạng thái sản phẩm" value={statusFilter} onChange={setStatusFilter} options={[{value:'',label:'Tất cả trạng thái'},{value:'DRAFT',label:'Bản nháp'},{value:'PUBLISHED',label:'Đã công bố'},{value:'ARCHIVED',label:'Đã lưu trữ'}]} /><Select aria-label="Sắp xếp sản phẩm" value={sortBy} onChange={setSortBy} options={[{value:'name',label:'Tên A–Z'},{value:'name-desc',label:'Tên Z–A'},{value:'status',label:'Trạng thái'}]} /></FilterBar>
      {catalogError ? <ErrorState title="Không thể tải danh mục quản trị." message={describeApiError(catalogError, 'Kiểm tra quyền PROVIDER_ADMIN hoặc thử lại.')} action={<Button onClick={() => { void products.refetch(); void plans.refetch(); }}>Thử lại</Button>} /> : null}
        {plans.isError ? <ErrorState message="" title="Không thể tải danh sách gói." action={<Button disabled={plans.isFetching} onClick={() => void plans.refetch()}>Thử lại</Button>} /> : null}
      {mutationError ? <ErrorState message="" title={describeApiError(mutationError, 'Không thể cập nhật danh mục.')} /> : null}
      {focusedProductId && products.data?.some((product) => product.id === focusedProductId) ? <div className="provider-product-detail"><Button type="link" onClick={() => setFocusedProductId(null)}>Danh sách sản phẩm</Button><h2>{products.data.find((product) => product.id === focusedProductId)?.name}</h2><p>{products.data.find((product) => product.id === focusedProductId)?.description}</p>{renderPlans(products.data.find((product) => product.id === focusedProductId)!)}</div> : <div>
        {products.isError ? <ErrorState message="" title="Không thể tải danh sách sản phẩm." action={<Button disabled={products.isFetching} onClick={() => void products.refetch()}>Thử lại</Button>} /> : null}
        {!products.isLoading && !products.isError && products.data?.length === 0 ? <EmptyState title="Chưa có sản phẩm" /> : null}
        {compact && !products.isLoading && !products.isError && products.data?.length ? <>
          <ul className="provider-card-list" aria-label="Danh sách sản phẩm">
            {visibleProducts.slice((currentProductPage - 1) * cardPageSize, currentProductPage * cardPageSize).map((product) => (
              <li className="provider-card" key={product.id}>
                <div className="provider-card-head provider-card-head--split">
                  <Button type="link" className="provider-product-link" onClick={() => setFocusedProductId(product.id)}>{product.name}</Button>
                  <StatusChip tone={productStatusTone(product.status)}>{productStatusLabel(product.status)}</StatusChip>
                </div>
                <dl className="provider-card-grid">
                  <div className="provider-card-grid-full"><dt>Mã</dt><dd><CodeValue value={product.code} /></dd></div>
                  <div className="provider-card-grid-inline"><dt>Số gói</dt><dd className="provider-nowrap">{plansByProductId.get(product.id)?.length ?? 0}</dd></div>
                </dl>
                <div className="provider-card-actions">{productActions(product)}</div>
              </li>
            ))}
          </ul>
          <Pagination className="provider-card-pagination" {...paginationTextControls} current={currentProductPage} total={visibleProducts.length} pageSize={cardPageSize} showSizeChanger={false} hideOnSinglePage onChange={setProductPage} />
        </> : null}
        {!compact && !products.isLoading && !products.isError && products.data?.length ? <DataTableFrame ariaLabel="Danh sách sản phẩm"><Table dataSource={visibleProducts} pagination={{ ...paginationTextControls, pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }} rowKey="id" scroll={{ x: 640 }} columns={productColumns} /></DataTableFrame> : null}
      </div>}
      </Section>

      <Modal open={Boolean(deletingProduct)} title="Xóa sản phẩm nháp?" okText="Xóa" cancelText="Giữ lại" confirmLoading={mutations.deleteProduct.isPending} okButtonProps={{ danger: true, 'aria-label': 'Xóa' }} onCancel={() => { if (!mutations.deleteProduct.isPending) setDeletingProduct(null); }} onOk={() => {
        if (!deletingProduct || mutations.deleteProduct.isPending) return;
        void mutations.deleteProduct.mutateAsync(deletingProduct.id).then(() => { setDeletingProduct(null); setFocusedProductId(null); void messageApi.success('Đã xóa sản phẩm nháp.'); }).catch(() => undefined);
      }}>
        <p>Sản phẩm “{deletingProduct?.name}” sẽ bị xóa. Thao tác này không thể hoàn tác.</p>
        {mutations.deleteProduct.isError ? <ErrorState message="" title={describeApiError(mutations.deleteProduct.error, 'Không thể xóa sản phẩm. Vui lòng thử lại.')} /> : null}
      </Modal>
      <Modal className="provider-catalog-modal" width={880} footer={<FormActions sticky><Button disabled={mutations.createProduct.isPending || mutations.updateProduct.isPending} onClick={() => closeProduct()}>Hủy</Button><Button type="primary" loading={mutations.createProduct.isPending || mutations.updateProduct.isPending} onClick={() => void productForm.submit()}>Lưu</Button></FormActions>} open={productOpen} title={editingProduct ? 'Sửa sản phẩm' : 'Tạo sản phẩm'} okText="Lưu" cancelText="Hủy" okButtonProps={{ disabled: mutations.createProduct.isPending || mutations.updateProduct.isPending }} onCancel={() => closeProduct()} onOk={() => void productForm.submit()}>
        <LoadingOverlay active={Boolean(productOpen) && (mutations.createProduct.isPending || mutations.updateProduct.isPending)} />
        <Form form={productForm} layout="vertical" onFinish={submitProduct} onValuesChange={() => setProductDirty(true)}>
          <FormSection title="Thông tin sản phẩm">
          <Form.Item label="Mã sản phẩm" name="code" rules={[{ required: true, message: 'Vui lòng nhập mã sản phẩm.' }]}><Input disabled={Boolean(editingProduct)} /></Form.Item>
          <Form.Item label="Tên sản phẩm" name="name" rules={[{ required: true, message: 'Vui lòng nhập tên sản phẩm.' }]}><Input /></Form.Item>
          </FormSection>
          <FormSection title="Hình ảnh và mô tả">
          <Form.Item label="Ảnh sản phẩm (URL HTTPS)" name="imageUrl" extra="Để trống để giữ ảnh hiện tại khi chỉnh sửa." rules={[{ type: 'url', message: 'Vui lòng nhập URL hợp lệ.' }, { pattern: /^https:\/\//, message: 'Ảnh phải sử dụng HTTPS.' }]}><Input placeholder="https://..." /></Form.Item>
          <Form.Item label="Mô tả" name="description"><Input.TextArea /></Form.Item>
          </FormSection>
        </Form>
      </Modal>
      <Modal className="provider-catalog-modal" width={880} footer={<FormActions sticky><Button disabled={mutations.createPlan.isPending || mutations.updatePlan.isPending} onClick={() => closePlan()}>Hủy</Button><Button type="primary" loading={mutations.createPlan.isPending || mutations.updatePlan.isPending} onClick={() => void planForm.submit()}>Lưu</Button></FormActions>} open={planOpen} title={editingPlan ? 'Sửa gói' : 'Tạo gói'} okText="Lưu" cancelText="Hủy" okButtonProps={{ disabled: mutations.createPlan.isPending || mutations.updatePlan.isPending }} onCancel={() => closePlan()} onOk={() => void planForm.submit()}>
        <LoadingOverlay active={Boolean(planOpen) && (mutations.createPlan.isPending || mutations.updatePlan.isPending)} />
        <Form form={planForm} layout="vertical" onFinish={submitPlan} onValuesChange={() => setPlanDirty(true)}>
          <FormSection title="Thông tin gói">
          <Form.Item label="Sản phẩm" name="productId" rules={[{ required: true, message: 'Vui lòng chọn sản phẩm.' }]}><Select disabled={Boolean(editingPlan)} options={(products.data ?? []).filter((product) => product.status !== 'ARCHIVED').map((product) => ({ value: product.id, label: `${product.name} (${product.code})` }))} /></Form.Item>
          <div className="form-grid"><Form.Item label="Mã gói" name="code" rules={[{ required: true, message: 'Vui lòng nhập mã gói.' }]}><Input disabled={Boolean(editingPlan)} /></Form.Item><Form.Item label="Tên gói" name="name" rules={[{ required: true, message: 'Vui lòng nhập tên gói.' }]}><Input /></Form.Item></div>
          </FormSection>
          <FormSection title="Chu kỳ và giá bán">
          <div className="form-grid"><Form.Item label="Chu kỳ" name="billingCycle" rules={[{ required: true, message: 'Vui lòng chọn chu kỳ.' }]}><Select options={[{ value: 'MONTHLY', label: 'Hàng tháng' }, { value: 'YEARLY', label: 'Hàng năm' }]} /></Form.Item><Form.Item label="Thời hạn (tháng)" name="durationMonths" rules={[{ required: true, message: 'Vui lòng nhập thời hạn.' }, { type: 'number', min: 1, message: 'Phải là số nguyên dương.' }]}><InputNumber controls={{ upIcon: '+', downIcon: '−' }} readOnly precision={0} min={1} style={{ width: '100%' }} /></Form.Item></div>
           <div className="form-grid"><Form.Item label="Giá VND" name="priceVnd" rules={[{ required: true, message: 'Vui lòng nhập giá.' }, { type: 'number', min: 1, message: 'Giá phải lớn hơn 0.' }]}><InputNumber controls={{ upIcon: '+', downIcon: '−' }} precision={0} min={1} style={{ width: '100%' }} /></Form.Item><Form.Item label="Số thiết bị tối đa" name="maxActiveDevices" rules={[{ required: true, message: 'Vui lòng nhập số thiết bị.' }, { type: 'number', min: 1, message: 'Phải lớn hơn 0.' }]}><InputNumber controls={{ upIcon: '+', downIcon: '−' }} precision={0} min={1} style={{ width: '100%' }} /></Form.Item></div>
          </FormSection>
          <FormSection title="Quyền sử dụng">
          <Form.Item label="Ứng dụng máy tính" name="desktopEntitlement" valuePropName="checked" extra="Bật quyền sử dụng ứng dụng máy tính cho gói này."><Switch checkedChildren="Bật" unCheckedChildren="Tắt" onChange={() => setDesktopChanged(true)} /></Form.Item>
          <Collapse items={[{ key: 'advanced', forceRender: true, label: 'Quyền lợi nâng cao', children: <Form.Item label="Quyền lợi bổ sung (JSON)" name="advancedEntitlementsText" extra='JSON object hỗ trợ chuỗi, số hữu hạn, boolean, null, mảng và object lồng nhau. Ví dụ: {"seats": 5, "support": "priority"}.'><Input.TextArea rows={5} placeholder='{"seats": 5}' /></Form.Item> }]} />
          </FormSection>
        </Form>
      </Modal>
    </div>
  );
}
