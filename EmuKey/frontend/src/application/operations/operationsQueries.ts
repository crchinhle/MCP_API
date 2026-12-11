/**
 * Tầng application (module operations): các React Query hook phục vụ vận hành hệ thống
 * gồm thống kê tổng quan admin, tích hợp/bàn giao nhà cung cấp, sức khỏe trợ lý và đối soát blockchain.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { requestJson } from '../auth/authContext';
import type { BlockchainHealthDto, DeadLetterRecoveryDto, OperationsHealthDto, Phase6CommandDto } from '../../infrastructure/api/generated';
import type { ChainCommandReconciliationDto, LicenseReconciliationDto, OperationsChainCommandPageDto } from '../../infrastructure/api/generated';
import type {ProviderIntegrationViewDto,ProviderDeliveryViewDto,SaveProviderIntegrationDto} from '../../infrastructure/api/generated';

export interface AdminOverviewCountsDto {
  readonly totalUsers: number;
  readonly activeProviderAdmins: number;
  readonly publishedDocuments: number;
  readonly pendingDocuments: number;
  readonly openPaymentReviews: number;
  readonly invitations: {
    readonly PENDING: number;
    readonly EXPIRED: number;
    readonly ACCEPTED: number;
  };
}

/** Lấy các chỉ số đếm tổng quan cho bảng điều khiển quản trị (cache 30 giây). */
export function useAdminOverviewCounts(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['admin', 'overview-counts'],
    queryFn: () => requestJson<AdminOverviewCountsDto>('/admin/overview-counts'),
    staleTime: 30_000,
  });
}

/** Lấy cấu hình tích hợp webhook/bàn giao hiện tại của nhà cung cấp; tắt `retry` để hiện lỗi cấu hình ngay. */
export function useProviderIntegration() {
  return useQuery({queryKey:['operations','provider-integration'],queryFn:()=>requestJson<ProviderIntegrationViewDto|null>('/provider/integration'),retry:false});
}
/**
 * Lưu, kiểm tra kết nối hoặc bật/tắt tích hợp nhà cung cấp;
 * cập nhật thẳng cache `provider-integration` bằng `setQueryData` và làm mới danh sách bàn giao.
 */
export function useUpdateProviderIntegration() {
  const client=useQueryClient();
  return useMutation({mutationFn:({action,input}:{action:'save'|'test'|'ENABLE'|'DISABLE';input?:SaveProviderIntegrationDto|{configVersion:number}})=>
    requestJson<ProviderIntegrationViewDto>(action==='save'?'/provider/integration':action==='test'?'/provider/integration/test':'/provider/integration/state',{
      method:action==='save'?'PUT':'POST',body:JSON.stringify(action==='ENABLE'||action==='DISABLE'?{...input,action}:input ?? {})}),
    onSuccess:(data)=>{client.setQueryData(['operations','provider-integration'],data);void client.invalidateQueries({queryKey:['operations','provider-deliveries']});}});
}
/** Lấy danh sách lượt bàn giao bản quyền cho nhà cung cấp theo `scope`, `status` và `page`, tự polling mỗi 10 giây. */
export function useProviderDeliveries(scope:'provider'|'operations',status:string,page:number) {
  return useQuery({queryKey:['operations','provider-deliveries',scope,status,page],
    queryFn:()=>requestJson<ProviderDeliveryViewDto[]>(`/${scope}/license-deliveries?status=${encodeURIComponent(status)}&page=${page}`),retry:false,refetchInterval:10000});
}
/** Thử lại một lượt bàn giao bản quyền thất bại kèm lý do, sau đó làm mới cache danh sách bàn giao. */
export function useRetryProviderDelivery(scope:'provider'|'operations') {
  const client=useQueryClient();
  return useMutation({mutationFn:({id,reason}:{id:string;reason:string})=>requestJson(`/${scope}/license-deliveries/${encodeURIComponent(id)}/retry`,{method:'POST',body:JSON.stringify({reason})}),
    onSuccess:()=>{void client.invalidateQueries({queryKey:['operations','provider-deliveries']});}});
}

export type AssistanceHealth = OperationsHealthDto;

/** Giám sát sức khỏe dịch vụ trợ lý/AI vận hành, tự polling mỗi 15 giây và không retry khi lỗi. */
export function useAssistanceHealth(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['operations', 'assistance-health'],
    queryFn: () => requestJson<AssistanceHealth>('/operations/health/assistance'),
    retry: false,
    refetchInterval: 15_000,
  });
}

/**
 * Khôi phục lệnh blockchain rơi vào hàng đợi dead-letter và `invalidateQueries`
 * cả cache lệnh Phase 6 lẫn toàn bộ nhánh `['operations']`.
 */
export function useDeadLetterRecovery() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ commandId, input }: { commandId: string; input: DeadLetterRecoveryDto }) =>
      requestJson<Phase6CommandDto>(`/operations/blockchain/dead-letters/${encodeURIComponent(commandId)}/recover`, { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['phase6-command'] });
      void queryClient.invalidateQueries({ queryKey: ['operations'] });
    },
  });
}

export interface BlockchainReconciliation {
  readonly health: {
    readonly active_without_finality: number;
    readonly pending_events: number;
    readonly reorged_events: number;
    readonly unknown_commands: number;
  };
  readonly indexedEvents: number;
  readonly processed: boolean;
  readonly projection: { readonly commandRepairs: number; readonly licenseRepairs: number; readonly remainingMismatches: number };
  readonly reconciledCommandIds: readonly string[];
}

/** Lấy trạng thái đồng bộ và sức khỏe blockchain hiện tại cho màn hình vận hành. */
export function useBlockchainStatus(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['operations', 'blockchain-status'],
    queryFn: () => requestJson<BlockchainHealthDto>('/operations/blockchain/status'),
    retry: false,
  });
}

/** Kích hoạt đối soát toàn bộ dữ liệu blockchain và làm mới cache `licenses` cùng `operations`. */
export function useBlockchainReconciliation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => requestJson<BlockchainReconciliation>('/operations/blockchain/reconcile', { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['licenses'] });
      void queryClient.invalidateQueries({ queryKey: ['operations'] });
    },
  });
}

/** Lấy danh sách phân trang các lệnh blockchain vận hành, có thể lọc theo `licenseId`. */
export function useBlockchainCommands(page = 1, pageSize = 25, licenseId?: string) {
  const search = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (licenseId) search.set('licenseId', licenseId);
  return useQuery({
    queryKey: ['operations', 'blockchain-commands', page, pageSize, licenseId],
    queryFn: () => requestJson<OperationsChainCommandPageDto>(`/operations/blockchain/commands?${search}`),
    retry: false,
  });
}

/** Đối soát riêng một lệnh blockchain theo `commandId` và làm mới cache `operations`, `licenses`, `phase6-command`. */
export function useBlockchainCommandReconciliation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (commandId: string) => requestJson<ChainCommandReconciliationDto>(
      `/operations/blockchain/commands/${encodeURIComponent(commandId)}/reconcile`,
      { method: 'POST' },
    ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['operations'] });
      void queryClient.invalidateQueries({ queryKey: ['licenses'] });
      void queryClient.invalidateQueries({ queryKey: ['phase6-command'] });
    },
  });
}

/** Đối soát trạng thái on-chain cho một bản quyền cụ thể và làm mới cache `operations`, `licenses`, `phase6-command`. */
export function useBlockchainLicenseReconciliation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (licenseId: string) => requestJson<LicenseReconciliationDto>(
      `/operations/blockchain/licenses/${encodeURIComponent(licenseId)}/reconcile`,
      { method: 'POST' },
    ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['operations'] });
      void queryClient.invalidateQueries({ queryKey: ['licenses'] });
      void queryClient.invalidateQueries({ queryKey: ['phase6-command'] });
    },
  });
}
