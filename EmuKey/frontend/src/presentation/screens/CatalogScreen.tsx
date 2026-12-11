/**
 * Màn hình danh mục phần mềm (tầng presentation), dùng chung cho trang công khai và workspace khách hàng đã đăng nhập.
 * Hỗ trợ tìm kiếm văn bản kết hợp tìm kiếm ngữ nghĩa (semantic search), lọc khoảng giá, sắp xếp và mua nhanh.
 */
import {
  CloseOutlined,
  DownOutlined,
  FilterOutlined,
  SearchOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { Alert, Button, Drawer, Pagination, Radio, Select } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';

import { useProducts, useSemanticCatalogSearch } from '../../application/catalog/catalogQueries';
import { rankCatalogProducts } from '../../domain/catalog-search';
import type { Product } from '../../domain/product';
import { CatalogSearchBox } from '../components/CatalogSearchBox';
import { ProductCard } from '../components/ProductCard';
import { PublicFooter } from '../components/PublicFooter';
import { PurchaseFlowModal } from '../components/PurchaseFlowModal';
import { SiteHeader } from '../components/SiteHeader';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
} from '../components/WorkspacePrimitives';
import { paginationTextControls } from '../theme';

const sortOptions = [
  { value: 'popular', label: 'Mặc định' },
  { value: 'price-asc', label: 'Giá tăng dần' },
  { value: 'price-desc', label: 'Giá giảm dần' },
  { value: 'name-asc', label: 'Tên A–Z' },
] as const;

const priceBrackets = [
  { value: 'all', label: 'Tất cả mức giá' },
  { value: 'under-500k', label: 'Dưới 500.000 ₫' },
  { value: '500k-1500k', label: '500.000 – 1.500.000 ₫' },
  { value: 'over-1500k', label: 'Trên 1.500.000 ₫' },
] as const;

type PriceBracket = (typeof priceBrackets)[number]['value'];

/** Lấy giá gói thấp nhất của sản phẩm để lọc/sắp xếp; trả về `Number.MAX_SAFE_INTEGER` nếu sản phẩm chưa có gói. */
function minPlanPrice(product: Product): number {
  return product.plans.length
    ? Math.min(...product.plans.map((plan) => plan.priceVnd))
    : Number.MAX_SAFE_INTEGER;
}

/**
 * Hiển thị danh mục phần mềm với tìm kiếm đa tầng, bộ lọc khoảng giá (sidebar/drawer), sắp xếp và phân trang 12 sản phẩm/trang.
 * Tác dụng phụ: đồng bộ từ khóa `q` lên URL search params và mở `PurchaseFlowModal` khi ở chế độ đã đăng nhập.
 */
export function CatalogScreen({ authenticated = false }: { readonly authenticated?: boolean }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const searchState = useLocation().state as { catalogTyping?: boolean } | null;
  const search = params.get('q') ?? '';
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<(typeof sortOptions)[number]['value']>('popular');
  const [priceBracket, setPriceBracket] = useState<PriceBracket>('all');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [purchase, setPurchase] = useState<Product | null>(null);
  const { data: products = [], isLoading, isError, refetch } = useProducts();
  const textMatches = useMemo(() => rankCatalogProducts(products, search), [products, search]);
  // Chỉ kích hoạt tìm kiếm ngữ nghĩa khi tìm văn bản không có kết quả và người dùng đã dừng gõ (tránh gọi API liên tục khi đang nhập).
  const canUseSemantic =
    !isLoading &&
    !isError &&
    products.length > 0 &&
    textMatches.length === 0 &&
    !searchState?.catalogTyping;
  const semantic = useSemanticCatalogSearch(search.trim(), canUseSemantic);
  const searchPending = canUseSemantic && semantic.isLoading;
  const searchFailed = canUseSemantic && semantic.isError;
  const productPath = authenticated ? '/buyer/products/id/' : '/products/id/';

  useEffect(() => setPage(1), [search, sort, priceBracket]);

  const hasActiveFilters = Boolean(search.trim()) || priceBracket !== 'all';

  const clearFilters = () => {
    setPriceBracket('all');
    setPage(1);
    const next = new URLSearchParams(params);
    next.delete('q');
    setParams(next, { replace: true });
  };

  const visibleProducts = useMemo(() => {
    const byId = new Map(products.map((product) => [product.id, product]));
    const candidates =
      canUseSemantic && semantic.data
        ? semantic.data.productIds.flatMap((id) => {
            const product = byId.get(id);
            return product ? [product] : [];
          })
        : textMatches;
    const filtered = candidates.filter((product) => {
      if (priceBracket === 'all') return true;
      const minPrice = minPlanPrice(product);
      if (priceBracket === 'under-500k') return minPrice < 500_000;
      if (priceBracket === '500k-1500k') return minPrice >= 500_000 && minPrice <= 1_500_000;
      return minPrice > 1_500_000 && minPrice < Number.MAX_SAFE_INTEGER;
    });

    if (sort === 'price-asc') {
      return [...filtered].sort((left, right) => minPlanPrice(left) - minPlanPrice(right));
    }
    if (sort === 'price-desc') {
      return [...filtered].sort((left, right) => minPlanPrice(right) - minPlanPrice(left));
    }
    if (sort === 'name-asc') {
      return [...filtered].sort((left, right) => left.name.localeCompare(right.name, 'vi'));
    }
    return filtered;
  }, [products, textMatches, canUseSemantic, semantic.data, sort, priceBracket]);

  const currentPage = Math.min(page, Math.max(1, Math.ceil(visibleProducts.length / 12)));

  const renderFilterPanel = (inDrawer: boolean) => (
    <div className="pub-catalog-filter-panel">
      {!inDrawer ? (
        <div className="pub-catalog-filter-head">
          <h2 className="heading-display">Bộ lọc sản phẩm</h2>
          {hasActiveFilters ? (
            <Button onClick={clearFilters} size="small" type="link">
              Xóa bộ lọc
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="pub-catalog-filter-group">
        <span className="pub-catalog-filter-label">Tìm kiếm</span>
        <CatalogSearchBox
          label="Tìm sản phẩm"
          placeholder="Tên hoặc nhu cầu"
          products={products}
          value={search}
          onChange={(value) => {
            const next = new URLSearchParams(params);
            if (value) next.set('q', value);
            else next.delete('q');
            setPage(1);
            setParams(next, { replace: true, state: { catalogTyping: true } });
          }}
          onSubmit={() => {
            const next = new URLSearchParams(params);
            if (search.trim()) next.set('q', search.trim());
            else next.delete('q');
            setFiltersOpen(false);
            setParams(next, { replace: true });
          }}
          onSelect={(id) => void navigate(productPath + encodeURIComponent(id))}
        />
      </div>

      <div className="pub-catalog-filter-group">
        <span className="pub-catalog-filter-label">Khoảng giá từ</span>
        <Radio.Group
          className="pub-catalog-price-radios"
          value={priceBracket}
          onChange={(event) => setPriceBracket(event.target.value as PriceBracket)}
        >
          <div className="pub-catalog-radio-list">
            {priceBrackets.map((item) => (
              <label
                className={`pub-catalog-radio-option${priceBracket === item.value ? ' is-selected' : ''}`}
                key={item.value}
              >
                <Radio value={item.value}>{item.label}</Radio>
              </label>
            ))}
          </div>
        </Radio.Group>
      </div>

      {hasActiveFilters ? (
        <Button block icon={<CloseOutlined aria-hidden="true" />} onClick={clearFilters}>
          Xóa bộ lọc
        </Button>
      ) : null}
    </div>
  );

  return (
    <div className={authenticated ? 'pub-catalog-workspace' : 'page-shell pub-page-shell'}>
      {!authenticated ? <SiteHeader /> : null}
      <main
        className={authenticated ? 'pub-catalog-main-embedded' : 'pub-container pub-catalog-main-public page-enter'}
        id={authenticated ? undefined : 'main-content'}
        tabIndex={authenticated ? undefined : -1}
      >
        <PageHeader
          actions={
            <Link className="secondary-link catalog-compare-action" to="/compare">
              <SwapOutlined aria-hidden="true" />
              So sánh các gói
            </Link>
          }
          description="Khám phá phần mềm và chọn gói bản quyền phù hợp với nhu cầu của bạn."
          title="Danh mục phần mềm"
        />

        <div className={`pub-catalog-layout${authenticated ? ' pub-catalog-layout--embedded' : ''}`}>
          <aside aria-label="Bộ lọc sản phẩm" className="pub-catalog-sidebar">
            {renderFilterPanel(false)}
          </aside>

          <div className="pub-catalog-body">
            <div className="pub-catalog-toolbar">
              <div className="pub-catalog-toolbar-left">
                <Button
                  className="pub-catalog-filter-toggle"
                  icon={<FilterOutlined aria-hidden="true" />}
                  onClick={() => setFiltersOpen(true)}
                >
                  Bộ lọc{hasActiveFilters ? ' (đang lọc)' : ''}
                </Button>
                {!isLoading && !isError && !searchPending && !searchFailed ? (
                  <p aria-live="polite" className="pub-catalog-count">
                    <strong>{visibleProducts.length}</strong> sản phẩm
                  </p>
                ) : null}
              </div>

              <label className="pub-catalog-sort">
                <span>Sắp xếp</span>
                <Select
                  aria-label="Sắp xếp"
                  options={[...sortOptions]}
                  suffixIcon={<DownOutlined aria-hidden="true" />}
                  value={sort}
                  virtual={false}
                  onChange={(value) => {
                    setSort(value);
                    setPage(1);
                  }}
                />
              </label>
            </div>

            <section
              aria-label="Danh sách sản phẩm"
              className="pub-catalog-grid"
              id="product-grid"
            >
              {isLoading || searchPending ? (
                <div className="pub-catalog-fullspan" key="loading">
                  <LoadingState label="Đang tải danh mục sản phẩm" rows={6} variant="cards" />
                </div>
              ) : null}

              {isError ? (
                <div className="pub-catalog-fullspan" key="error">
                  <ErrorState
                    message="Vui lòng thử lại sau ít phút."
                    onRetry={() => void refetch()}
                    title="Không thể tải danh mục sản phẩm"
                  />
                </div>
              ) : null}

              {searchFailed ? (
                <div className="pub-catalog-fullspan" key="search-error">
                  <Alert
                    action={<Button onClick={() => void semantic.refetch()}>Thử lại</Button>}
                    showIcon
                    title="Chưa thể tìm theo nhu cầu"
                    type="warning"
                  />
                </div>
              ) : null}

              {!isLoading && !isError && products.length === 0 ? (
                <div className="pub-catalog-fullspan" key="empty-all">
                  <EmptyState
                    description="Chưa có sản phẩm và gói giá được công bố."
                    title="Chưa có sản phẩm"
                  />
                </div>
              ) : null}

              {!isLoading &&
                !isError &&
                visibleProducts
                  .slice((currentPage - 1) * 12, currentPage * 12)
                  .map((product) => (
                    <ProductCard
                      key={product.id}
                      onPurchase={authenticated ? () => setPurchase(product) : undefined}
                      product={product}
                      to={productPath + product.id}
                    />
                  ))}

              {!isLoading &&
              !isError &&
              !searchPending &&
              !searchFailed &&
              products.length > 0 &&
              visibleProducts.length === 0 ? (
                <div className="pub-catalog-fullspan" key="empty-filtered">
                  <EmptyState
                    action={
                      hasActiveFilters ? (
                        <Button onClick={clearFilters}>Xóa bộ lọc</Button>
                      ) : undefined
                    }
                    description="Hãy thử từ khóa khác hoặc đặt lại bộ lọc khoảng giá."
                    icon={<SearchOutlined />}
                    title="Không tìm thấy sản phẩm phù hợp"
                  />
                </div>
              ) : null}
            </section>

            {!isLoading && !isError ? (
              <div className="pub-catalog-pagination">
                <Pagination
                  {...paginationTextControls}
                  current={currentPage}
                  hideOnSinglePage
                  onChange={setPage}
                  pageSize={12}
                  showSizeChanger={false}
                  total={visibleProducts.length}
                />
              </div>
            ) : null}
          </div>
        </div>

        <Drawer
          open={filtersOpen}
          placement="left"
          title="Bộ lọc sản phẩm"
          size={320}
          onClose={() => setFiltersOpen(false)}
        >
          {renderFilterPanel(true)}
        </Drawer>
      </main>
      {!authenticated ? <PublicFooter /> : null}
      {purchase ? (
        <PurchaseFlowModal onClose={() => setPurchase(null)} open product={purchase} />
      ) : null}
    </div>
  );
}
