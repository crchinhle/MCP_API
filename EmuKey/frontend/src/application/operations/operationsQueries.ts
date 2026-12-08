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

export function useAdminOverviewCounts(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['admin', 'overview-counts'],
    queryFn: () => requestJson<AdminOverviewCountsDto>('/admin/overview-counts'),
    staleTime: 30_000,
  });
}

export function useProviderIntegration() {
  return useQuery({queryKey:['operations','provider-integration'],queryFn:()=>requestJson<ProviderIntegrationViewDto|null>('/provider/integration'),retry:false});
}
export function useUpdateProviderIntegration() {
  const client=useQueryClient();
  return useMutation({mutationFn:({action,input}:{action:'save'|'test'|'ENABLE'|'DISABLE';input?:SaveProviderIntegrationDto|{configVersion:number}})=>
    requestJson<ProviderIntegrationViewDto>(action==='save'?'/provider/integration':action==='test'?'/provider/integration/test':'/provider/integration/state',{
      method:action==='save'?'PUT':'POST',body:JSON.stringify(action==='ENABLE'||action==='DISABLE'?{...input,action}:input ?? {})}),
    onSuccess:(data)=>{client.setQueryData(['operations','provider-integration'],data);void client.invalidateQueries({queryKey:['operations','provider-deliveries']});}});
}
export function useProviderDeliveries(scope:'provider'|'operations',status:string,page:number) {
  return useQuery({queryKey:['operations','provider-deliveries',scope,status,page],
    queryFn:()=>requestJson<ProviderDeliveryViewDto[]>(`/${scope}/license-deliveries?status=${encodeURIComponent(status)}&page=${page}`),retry:false,refetchInterval:10000});
}
export function useRetryProviderDelivery(scope:'provider'|'operations') {
  const client=useQueryClient();
  return useMutation({mutationFn:({id,reason}:{id:string;reason:string})=>requestJson(`/${scope}/license-deliveries/${encodeURIComponent(id)}/retry`,{method:'POST',body:JSON.stringify({reason})}),
    onSuccess:()=>{void client.invalidateQueries({queryKey:['operations','provider-deliveries']});}});
}

export type AssistanceHealth = OperationsHealthDto;

export function useAssistanceHealth(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['operations', 'assistance-health'],
    queryFn: () => requestJson<AssistanceHealth>('/operations/health/assistance'),
    retry: false,
    refetchInterval: 15_000,
  });
}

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

export function useBlockchainStatus(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['operations', 'blockchain-status'],
    queryFn: () => requestJson<BlockchainHealthDto>('/operations/blockchain/status'),
    retry: false,
  });
}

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

export function useBlockchainCommands(page = 1, pageSize = 25, licenseId?: string) {
  const search = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (licenseId) search.set('licenseId', licenseId);
  return useQuery({
    queryKey: ['operations', 'blockchain-commands', page, pageSize, licenseId],
    queryFn: () => requestJson<OperationsChainCommandPageDto>(`/operations/blockchain/commands?${search}`),
    retry: false,
  });
}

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
