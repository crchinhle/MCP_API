/**
 * Tầng application (module auth): các React Query hook truy vấn dữ liệu định danh
 * phục vụ màn hình quản trị người dùng và lời mời nhà cung cấp.
 */
import { useQuery } from '@tanstack/react-query';

import type { ProviderInvitationDto } from '../../infrastructure/api/generated';
import { requestJson, type AuthUser } from './authContext';

/** Lấy danh sách người dùng hệ thống theo từ khóa tìm kiếm `query`; tách cache theo từng chuỗi `query`. */
export function useSystemUsers(query = '', enabled = true) {
  return useQuery({
    queryKey: ['identity', 'users', query],
    queryFn: () => requestJson<AuthUser[]>(`/auth/users${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''}`),
    enabled,
  });
}

/** Lấy danh sách lời mời đăng ký dành cho nhà cung cấp (provider invitations). */
export function useProviderInvitations() {
  return useQuery({
    queryKey: ['identity', 'provider-invitations'],
    queryFn: () => requestJson<ProviderInvitationDto[]>('/auth/provider-invitations'),
  });
}
