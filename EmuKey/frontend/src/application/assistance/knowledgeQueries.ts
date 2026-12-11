/**
 * Tầng application (module assistance): quản lý các React Query hook cho cơ sở tri thức
 * (knowledge base) gồm tài liệu nội bộ của nhà cung cấp/admin và trung tâm trợ giúp công khai.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type {
  KnowledgeCapabilitiesDto,
  KnowledgeDocumentDetailDto,
  KnowledgeDocumentDto,
  KnowledgeSourceDto,
  PublicKnowledgeDetailDto,
  PublicKnowledgeListResponseDto,
} from '../../infrastructure/api/generated';
import { requestJson } from '../auth/authContext';

/** Lấy cấu hình năng lực/giới hạn tải tài liệu tri thức (cache 60s vì ít thay đổi). */
export function useKnowledgeCapabilities(enabled: boolean) {
  return useQuery({
    queryKey: ['knowledge', 'capabilities'],
    enabled,
    queryFn: () => requestJson<KnowledgeCapabilitiesDto>('/knowledge/capabilities'),
    staleTime: 60_000,
  });
}

/**
 * Suy ra trạng thái hiển thị của một phiên bản tài liệu: `PUBLISHED` nếu đang là bản hiện hành,
 * `PREVIOUS` nếu đã có phiên bản mới hơn cùng `logicalDocumentKey` đang phát hành, ngược lại giữ `status` gốc.
 */
export function knowledgeDocumentState(document: KnowledgeDocumentDto, documents: readonly KnowledgeDocumentDto[]) {
  if (document.isCurrent) return 'PUBLISHED';
  if (
    documents.some(
      (other) =>
        other.providerUserId === document.providerUserId &&
        other.logicalDocumentKey === document.logicalDocumentKey &&
        other.isCurrent &&
        other.version > document.version,
    )
  )
    return 'PREVIOUS';
  return document.status;
}

/** Lấy danh sách toàn bộ tài liệu tri thức trong phạm vi quản trị của tài khoản hiện tại. */
export function useKnowledgeDocuments() {
  return useQuery({
    queryKey: ['knowledge', 'documents'],
    queryFn: () => requestJson<KnowledgeDocumentDto[]>('/knowledge/documents'),
  });
}

/** Lấy chi tiết một tài liệu tri thức theo `id`; chỉ gọi API khi `id` hợp lệ. */
export function useKnowledgeDocument(id: string | undefined) {
  return useQuery({
    queryKey: ['knowledge', 'documents', id],
    enabled: Boolean(id),
    queryFn: () => requestJson<KnowledgeDocumentDetailDto>(`/knowledge/documents/${encodeURIComponent(id!)}`),
  });
}

/**
 * Tải lên tài liệu tri thức mới (PDF/TXT) qua `FormData`; sau khi thành công sẽ
 * `invalidateQueries` nhóm `['knowledge', 'documents']` để làm mới danh sách.
 */
export function useCreateKnowledgeDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      file: File;
      productId: string;
      planId?: string;
      logicalDocumentKey: string;
      sourceType: 'PDF' | 'TXT';
      title: string;
      summary?: string;
      tags?: string[];
    }) => {
      const body = new FormData();
      body.append('file', input.file);
      body.append('productId', input.productId);
      if (input.planId) body.append('planId', input.planId);
      body.append('logicalDocumentKey', input.logicalDocumentKey);
      body.append('sourceType', input.sourceType);
      body.append('title', input.title);
      if (input.summary) body.append('summary', input.summary);
      if (input.tags && input.tags.length > 0) {
        input.tags.forEach((tag) => body.append('tags', tag));
      }
      return requestJson<KnowledgeDocumentDto>('/knowledge/documents', { method: 'POST', body });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['knowledge', 'documents'] });
    },
  });
}

/**
 * Phát hành (publish) một phiên bản tài liệu với kiểm tra phiên bản lạc quan (`expectedCurrentVersion`),
 * đồng thời làm mới cả cache nội bộ (`documents`) và cache công khai (`public`).
 */
export function usePublishKnowledgeDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, expectedCurrentVersion }: { id: string; expectedCurrentVersion: number }) =>
      requestJson<KnowledgeDocumentDto>(`/knowledge/documents/${encodeURIComponent(id)}/publish`, {
        method: 'POST',
        body: JSON.stringify({ expectedCurrentVersion }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['knowledge', 'documents'] });
      void queryClient.invalidateQueries({ queryKey: ['knowledge', 'public'] });
    },
  });
}

/** Truy vấn tìm kiếm ngữ nghĩa trong cơ sở tri thức; chỉ kích hoạt khi câu hỏi không rỗng. */
export function useKnowledgeSearch(question: string) {
  return useQuery({
    enabled: question.trim().length > 0,
    queryKey: ['knowledge', 'query', question],
    queryFn: () =>
      requestJson<KnowledgeSourceDto[]>('/knowledge/query', {
        body: JSON.stringify({ question: question.trim() }),
        method: 'POST',
      }),
  });
}

// PUBLIC READ HOOKS FOR HELP CENTER
/**
 * Lấy danh sách tài liệu công khai cho trang Help Center theo bộ lọc tìm kiếm, thẻ, sản phẩm và phân trang.
 * Loại bỏ giá trị thẻ mặc định `'Tất cả'` khỏi query string để lấy toàn bộ kết quả.
 */
export function usePublicKnowledgeDocuments(params: {
  search?: string;
  tag?: string;
  productId?: string;
  page?: number;
  limit?: number;
}) {
  const searchParams = new URLSearchParams();
  if (params.search && params.search.trim()) searchParams.set('search', params.search.trim());
  if (params.tag && params.tag.trim() && params.tag.trim() !== 'Tất cả') searchParams.set('tag', params.tag.trim());
  if (params.productId) searchParams.set('productId', params.productId);
  if (params.page) searchParams.set('page', String(params.page));
  if (params.limit) searchParams.set('limit', String(params.limit));

  const qs = searchParams.toString();
  const url = `/knowledge/public/documents${qs ? `?${qs}` : ''}`;

  return useQuery({
    queryKey: ['knowledge', 'public', 'list', params],
    queryFn: () => requestJson<PublicKnowledgeListResponseDto>(url),
    staleTime: 30_000,
  });
}

/** Lấy nội dung chi tiết một tài liệu công khai theo `id` cho trang Help Center (cache 60s). */
export function usePublicKnowledgeDocument(id: string | undefined) {
  return useQuery({
    queryKey: ['knowledge', 'public', 'detail', id],
    enabled: Boolean(id),
    queryFn: () => requestJson<PublicKnowledgeDetailDto>(`/knowledge/public/documents/${encodeURIComponent(id!)}`),
    staleTime: 60_000,
  });
}
