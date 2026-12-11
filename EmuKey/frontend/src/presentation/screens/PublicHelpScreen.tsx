/**
 * Màn hình danh sách tài liệu hướng dẫn công khai (tầng presentation).
 * Hỗ trợ tìm kiếm, lọc theo chuyên mục/sản phẩm và phân trang đồng bộ qua URL query params.
 */
import {
  CloseOutlined,
  FileTextOutlined,
  RightOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { Button, Input, Pagination, Select } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { usePublicKnowledgeDocuments } from '../../application/assistance/knowledgeQueries';
import { PublicFooter } from '../components/PublicFooter';
import { SiteHeader } from '../components/SiteHeader';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
} from '../components/WorkspacePrimitives';
import { paginationTextControls } from '../theme';

/**
 * Trang trung tâm hướng dẫn công khai.
 * Đọc và cập nhật bộ lọc tìm kiếm, chuyên mục, sản phẩm và số trang trực tiếp trên URL để hỗ trợ chia sẻ liên kết.
 */
export function PublicHelpScreen() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const searchParam = params.get('q') ?? '';
  const tagParam = params.get('tag') ?? 'Tất cả';
  const productParam = params.get('product') ?? '';
  const pageParam = Math.max(1, parseInt(params.get('page') ?? '1', 10) || 1);

  const [searchInput, setSearchInput] = useState(searchParam);
  useEffect(() => {
    setSearchInput(searchParam);
  }, [searchParam]);

  const queryArgs: {
    search?: string;
    tag?: string;
    productId?: string;
    page?: number;
    limit?: number;
  } = {
    page: pageParam,
    limit: 10,
  };
  if (searchParam.trim()) queryArgs.search = searchParam.trim();
  if (tagParam && tagParam !== 'Tất cả') queryArgs.tag = tagParam;
  if (productParam) queryArgs.productId = productParam;

  const { data, isLoading, isError, refetch } = usePublicKnowledgeDocuments(queryArgs);

  // Cập nhật tham số lọc trên URL và tự động đưa về trang 1 khi thay đổi từ khóa, chuyên mục hoặc sản phẩm.
  const updateFilters = (newFilters: {
    q?: string;
    tag?: string;
    product?: string;
    page?: number;
  }) => {
    const next = new URLSearchParams(params);
    if (newFilters.q !== undefined) {
      if (newFilters.q.trim()) next.set('q', newFilters.q.trim());
      else next.delete('q');
      next.set('page', '1');
    }
    if (newFilters.tag !== undefined) {
      if (newFilters.tag && newFilters.tag !== 'Tất cả') next.set('tag', newFilters.tag);
      else next.delete('tag');
      next.set('page', '1');
    }
    if (newFilters.product !== undefined) {
      if (newFilters.product) next.set('product', newFilters.product);
      else next.delete('product');
      next.set('page', '1');
    }
    if (newFilters.page !== undefined) {
      next.set('page', String(newFilters.page));
    }
    setParams(next);
  };

  const handleSearch = (value: string) => {
    updateFilters({ q: value });
  };

  const handleTagClick = (tag: string) => {
    updateFilters({ tag: tag === tagParam ? 'Tất cả' : tag });
  };

  const handleProductChange = (productId: string) => {
    updateFilters({ product: productId });
  };

  const allTags = useMemo(() => {
    const tagsFromApi = data?.availableTags ?? [];
    return ['Tất cả', ...tagsFromApi];
  }, [data?.availableTags]);

  const productOptions = useMemo(() => {
    const defaultOpt = { value: '', label: 'Tất cả sản phẩm' };
    if (!data?.products) return [defaultOpt];
    return [defaultOpt, ...data.products.map((p) => ({ value: p.id, label: p.name }))];
  }, [data?.products]);

  const totalItems = data?.total ?? 0;
  const items = data?.items ?? [];
  const hasFilters = Boolean(searchParam || tagParam !== 'Tất cả' || productParam);

  const clearAllFilters = () => {
    setSearchInput('');
    setParams(new URLSearchParams());
  };

  return (
    <div className="page-shell pub-page-shell">
      <SiteHeader />
      <main className="pub-container pub-help-main page-enter" id="main-content" tabIndex={-1}>
        <PageHeader
          description="Tra cứu hướng dẫn cài đặt, kích hoạt bản quyền và khắc phục sự cố theo từng sản phẩm."
          title="Trung tâm hướng dẫn"
        />

        <div className="pub-help-docs-layout">
          <aside aria-label="Danh mục và bộ lọc tài liệu" className="pub-help-sidebar">
            <div className="pub-help-filter-group">
              <span className="pub-help-filter-heading">Chuyên mục</span>
              <div
                aria-label="Bộ lọc chuyên mục"
                className="pub-help-tags-nav"
                role="tablist"
              >
                {allTags.map((tag) => {
                  const isActive = (tag === 'Tất cả' && !tagParam) || tagParam === tag;
                  return (
                    <button
                      aria-selected={isActive}
                      className={`pub-help-tag-btn${isActive ? ' is-active' : ''}`}
                      key={tag}
                      onClick={() => handleTagClick(tag)}
                      role="tab"
                      type="button"
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pub-help-filter-group">
              <span className="pub-help-filter-heading">Sản phẩm</span>
              <Select
                aria-label="Lọc theo sản phẩm"
                className="pub-help-product-select"
                onChange={handleProductChange}
                options={productOptions}
                value={productParam}
              />
            </div>

            {hasFilters ? (
              <Button
                block
                icon={<CloseOutlined aria-hidden="true" />}
                onClick={clearAllFilters}
              >
                Xóa tất cả bộ lọc
              </Button>
            ) : null}
          </aside>

          <div className="pub-help-content-col">
            <div className="pub-help-search-panel">
              <Input
                allowClear
                aria-label="Tìm tài liệu hướng dẫn"
                className="pub-help-search-input"
                placeholder="Tìm tài liệu hướng dẫn..."
                prefix={<SearchOutlined aria-hidden="true" />}
                size="large"
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  if (!e.target.value) updateFilters({ q: '' });
                }}
                onPressEnter={() => handleSearch(searchInput)}
              />
            </div>

            <div className="pub-help-results-bar">
              <p className="pub-help-count">Danh sách tài liệu ({totalItems})</p>
              {hasFilters ? (
                <Button onClick={clearAllFilters} size="small" type="link">
                  Xóa tất cả bộ lọc
                </Button>
              ) : null}
            </div>

            <div className="pub-help-list-region">
              {isLoading ? (
                <LoadingState label="Đang tải tài liệu hướng dẫn..." rows={5} variant="list" />
              ) : isError ? (
                <ErrorState
                  message="Không thể kết nối máy chủ để tải tài liệu."
                  onRetry={() => void refetch()}
                  title="Không thể tải tài liệu hướng dẫn"
                />
              ) : items.length === 0 ? (
                <div className="pub-help-empty-card">
                  <EmptyState
                    action={
                      hasFilters ? (
                        <Button onClick={clearAllFilters}>Xóa tất cả bộ lọc</Button>
                      ) : undefined
                    }
                    compact
                    description="Không tìm thấy tài liệu hướng dẫn phù hợp với bộ lọc."
                    icon={<FileTextOutlined />}
                    title="Chưa có tài liệu phù hợp"
                  />
                </div>
              ) : (
                <div className="pub-help-list">
                  {items.map((doc) => (
                    <article
                      className="pub-help-article-row"
                      key={doc.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => void navigate(`/help/${doc.id}`)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void navigate(`/help/${doc.id}`);
                        }
                      }}
                    >
                      <span aria-hidden="true" className="pub-help-article-icon">
                        <FileTextOutlined />
                      </span>
                      <div className="pub-help-article-body">
                        <div className="pub-help-article-meta">
                          <span>{doc.productName}</span>
                          {doc.planName ? <span> · {doc.planName}</span> : null}
                        </div>
                        <h2 className="pub-help-article-title heading-display">{doc.title}</h2>
                        {doc.tags && doc.tags.length > 0 ? (
                          <div className="pub-help-article-tags">
                            {doc.tags.map((t) => (
                              <span className="pub-help-chip" key={t}>
                                {t}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                      <RightOutlined aria-hidden="true" className="pub-help-article-chevron" />
                    </article>
                  ))}
                </div>
              )}
            </div>

            {totalItems > 10 ? (
              <div className="pub-help-pagination">
                <Pagination
                  {...paginationTextControls}
                  current={pageParam}
                  onChange={(p) => updateFilters({ page: p })}
                  pageSize={10}
                  showSizeChanger={false}
                  total={totalItems}
                />
              </div>
            ) : null}
          </div>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
