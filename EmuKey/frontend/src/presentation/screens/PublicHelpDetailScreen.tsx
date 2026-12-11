/**
 * Màn hình chi tiết bài viết hướng dẫn công khai (tầng presentation).
 * Hiển thị nội dung theo từng chunk, tự sinh mục lục, sản phẩm liên quan và bài viết cùng chủ đề.
 */
import {
  ArrowLeftOutlined,
  BookOutlined,
  FileTextOutlined,
  QuestionCircleOutlined,
  ShoppingOutlined,
} from '@ant-design/icons';
import { Button } from 'antd';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { usePublicKnowledgeDocument } from '../../application/assistance/knowledgeQueries';
import { useOptionalAuth } from '../../application/auth/authContext';
import { PublicFooter } from '../components/PublicFooter';
import { SiteHeader } from '../components/SiteHeader';
import {
  EmptyState,
  LoadingState,
  Section,
  StatusChip,
} from '../components/WorkspacePrimitives';

/**
 * Trang đọc chi tiết tài liệu hướng dẫn công khai theo ID trên route param.
 */
export function PublicHelpDetailScreen() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const auth = useOptionalAuth();

  const { data: doc, isLoading, isError } = usePublicKnowledgeDocument(id);

  if (isLoading) {
    return (
      <div className="page-shell pub-page-shell">
        <SiteHeader />
        <main className="pub-container pub-help-detail-main page-enter" id="main-content" tabIndex={-1}>
          <LoadingState label="Đang tải nội dung bài viết..." variant="detail" />
        </main>
        <PublicFooter />
      </div>
    );
  }

  if (isError || !doc) {
    return (
      <div className="page-shell pub-page-shell">
        <SiteHeader />
        <main className="pub-container pub-help-detail-main page-enter" id="main-content" tabIndex={-1}>
          <div className="pub-help-detail-nav">
            <Button
              icon={<ArrowLeftOutlined aria-hidden="true" />}
              onClick={() => void navigate('/help')}
              type="text"
            >
              Quay lại danh sách hướng dẫn
            </Button>
          </div>
          <Section>
            <EmptyState
              action={
                <Button onClick={() => void navigate('/help')} type="primary">
                  Khám phá các hướng dẫn khác
                </Button>
              }
              compact
              description="Không tìm thấy tài liệu hướng dẫn này hoặc tài liệu chưa được công bố."
              icon={<FileTextOutlined />}
              title="Không tìm thấy tài liệu"
            />
          </Section>
        </main>
        <PublicFooter />
      </div>
    );
  }

  const headings =
    doc.chunks
      ?.filter((c) => Boolean(c.heading))
      .map((c, i) => ({
        id: c.id || `chunk-${i}`,
        title: c.heading!,
        index: i,
      })) ?? [];

  // Cuộn tới mục tương ứng trong bài viết, tôn trọng tùy chọn prefers-reduced-motion của người dùng.
  const scrollToHeading = (elementId: string) => {
    const el = document.getElementById(elementId);
    if (el) {
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
    }
  };

  return (
    <div className="page-shell pub-page-shell">
      <SiteHeader />
      <main className="pub-container pub-help-detail-main page-enter" id="main-content" tabIndex={-1}>
        <div className="pub-help-detail-nav">
          <nav aria-label="Đường dẫn" className="workspace-breadcrumb">
            <ol>
              <li>
                <Link to="/help">Trung tâm hướng dẫn</Link>
              </li>
              <li>
                <span>{doc.productName}</span>
              </li>
              <li>
                <span aria-current="page">{doc.title}</span>
              </li>
            </ol>
          </nav>
          <Button
            icon={<ArrowLeftOutlined aria-hidden="true" />}
            onClick={() => void navigate('/help')}
            type="text"
          >
            Quay lại danh sách
          </Button>
        </div>

        <div className="pub-help-detail-grid">
          <article className="pub-help-reader-card">
            <header className="pub-help-reader-header">
              <div className="pub-help-reader-meta">
                <StatusChip tone="primary">{doc.productName}</StatusChip>
                {doc.planName ? <StatusChip tone="neutral">{doc.planName}</StatusChip> : null}
                <span className="pub-help-reader-date">
                  Cập nhật: {new Date(doc.updatedAt).toLocaleDateString('vi-VN')}
                </span>
              </div>

              <h1 className="heading-display pub-help-reader-title">{doc.title}</h1>

              {doc.summary ? <p className="pub-help-reader-summary">{doc.summary}</p> : null}

              {doc.tags && doc.tags.length > 0 ? (
                <div className="pub-help-article-tags">
                  {doc.tags.map((tag) => (
                    <span className="pub-help-chip" key={tag}>
                      {tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </header>

            <div className="pub-help-prose">
              {doc.chunks && doc.chunks.length > 0 ? (
                doc.chunks.map((chunk, idx) => {
                  const chunkId = chunk.id || `chunk-${idx}`;
                  return (
                    <section className="pub-help-chunk" id={chunkId} key={chunkId}>
                      {chunk.heading ? (
                        <h2 className="heading-display pub-help-chunk-heading">{chunk.heading}</h2>
                      ) : null}
                      <div className="pub-help-chunk-body">
                        {chunk.content.split('\n\n').map((paragraph, pIdx) => {
                          const trimmed = paragraph.trim();
                          if (!trimmed) return null;

                          if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
                            const listItems = trimmed
                              .split('\n')
                              .map((line) => line.replace(/^[-*]\s+/, '').trim())
                              .filter(Boolean);
                            return (
                              <ul className="pub-help-prose-list" key={pIdx}>
                                {listItems.map((it, iIdx) => (
                                  <li key={iIdx}>{it}</li>
                                ))}
                              </ul>
                            );
                          }

                          if (/^\d+\.\s+/.test(trimmed)) {
                            const listItems = trimmed
                              .split('\n')
                              .map((line) => line.replace(/^\d+\.\s+/, '').trim())
                              .filter(Boolean);
                            return (
                              <ol className="pub-help-prose-list" key={pIdx}>
                                {listItems.map((it, iIdx) => (
                                  <li key={iIdx}>{it}</li>
                                ))}
                              </ol>
                            );
                          }

                          return <p key={pIdx}>{trimmed}</p>;
                        })}
                      </div>
                    </section>
                  );
                })
              ) : (
                <p className="pub-help-plain">{doc.content}</p>
              )}
            </div>
          </article>

          <aside className="pub-help-detail-aside">
            {headings.length > 1 ? (
              <div className="pub-help-aside-card">
                <div className="pub-help-aside-title">
                  <BookOutlined aria-hidden="true" />
                  <span>Mục lục bài viết</span>
                </div>
                <nav aria-label="Mục lục bài viết" className="pub-help-toc">
                  {headings.map((h) => (
                    <button
                      className="pub-help-toc-link"
                      key={h.id}
                      onClick={() => scrollToHeading(h.id)}
                      type="button"
                    >
                      {h.title}
                    </button>
                  ))}
                </nav>
              </div>
            ) : null}

            <div className="pub-help-aside-card">
              <div className="pub-help-aside-title">
                <ShoppingOutlined aria-hidden="true" />
                <span>Sản phẩm liên quan</span>
              </div>
              <div className="pub-help-related-product">
                <div className="pub-help-related-product-name">{doc.productName}</div>
                {doc.planName ? (
                  <div className="pub-help-related-product-plan">
                    Áp dụng cho: <strong>{doc.planName}</strong>
                  </div>
                ) : null}
                <Button
                  block
                  onClick={() => void navigate(`/products/id/${doc.productId}`)}
                  type="default"
                >
                  Xem chi tiết sản phẩm
                </Button>
              </div>
            </div>

            {doc.relatedDocuments && doc.relatedDocuments.length > 0 ? (
              <div className="pub-help-aside-card">
                <div className="pub-help-aside-title">
                  <FileTextOutlined aria-hidden="true" />
                  <span>Bài viết cùng chủ đề</span>
                </div>
                <div className="pub-help-related-list">
                  {doc.relatedDocuments.map((rel) => (
                    <div
                      className="pub-help-related-item"
                      key={rel.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => void navigate(`/help/${rel.id}`)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void navigate(`/help/${rel.id}`);
                        }
                      }}
                    >
                      <div className="pub-help-related-title">{rel.title}</div>
                      {rel.tags && rel.tags.length > 0 ? (
                        <div className="pub-help-article-tags">
                          {rel.tags.slice(0, 2).map((t) => (
                            <span className="pub-help-chip" key={t}>
                              {t}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="pub-help-aside-card pub-help-aside-card--support">
              <div className="pub-help-aside-title">
                <QuestionCircleOutlined aria-hidden="true" />
                <span>Cần trợ giúp thêm?</span>
              </div>
              <p className="pub-help-support-copy">
                Nếu gặp sự cố kích hoạt hoặc cần hỗ trợ trực tiếp từ đội ngũ kỹ thuật:
              </p>
              <Button
                block
                type="primary"
                onClick={() =>
                  void navigate(
                    auth?.user
                      ? auth.user.role === 'CUSTOMER'
                        ? '/buyer/support'
                        : '/buyer'
                      : '/auth?redirect=/buyer/support',
                  )
                }
              >
                {auth?.user ? 'Mở khu vực hỗ trợ' : 'Đăng nhập để được hỗ trợ'}
              </Button>
            </div>
          </aside>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
