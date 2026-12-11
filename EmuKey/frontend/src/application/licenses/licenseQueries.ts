/**
 * Tầng application (module licenses): các helper trạng thái bàn giao/nhãn hiển thị,
 * hàm ánh xạ lỗi và React Query hook cho vòng đời bản quyền, thiết bị, mã kích hoạt và entitlement.
 */
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';

import type {
  ActivateDeviceDto,
  ActivationChallengeDto,
  ActivationKeyDto,
  DeviceChallengeDto,
  LicenseDeviceDto,
  EntitlementDto,
  EntitlementValidationDto,
  LicenseProjectionDto,
  LicensingActionResolutionDto,
  Phase6CommandDto,
  Phase6CommandStatusDto,
  PublicLicenseVerificationDto,
  ProviderKeyActivationDto,
  RevokeDeviceDto,
  RotateActivationKeyDto,
} from '../../infrastructure/api/generated';
import { requestJson, useAuth, type ApiRequestError } from '../auth/authContext';

/**
 * Kiểm tra bản quyền đã sẵn sàng để khách hàng sử dụng hay chưa: nếu là chế độ `PROVIDER_HANDOFF`,
 * phải đồng thời đạt trạng thái `DELIVERED`, `ACTIVE`, `TRUSTED`, đã xác nhận blockchain và chưa hết hạn.
 */
export function providerLicenseReady(license: LicenseProjectionDto): boolean {
  return license.fulfillmentMode!=='PROVIDER_HANDOFF' || (license.providerDeliveryStatus==='DELIVERED' &&
    license.status==='ACTIVE' && license.activationKeyTrustStatus==='TRUSTED' && ['CONFIRMED','CHAIN_CONFIRMED'].includes(license.finality) && Date.parse(license.expiresAt)>Date.now());
}

/** Customer-facing progress; authorization and delivery admission stay on the API. */
export function providerHandoffStatus(license: LicenseProjectionDto): {
  stage: 'blockchain' | 'review' | 'handoff' | 'failed' | 'delivered' | 'received' | 'inactive';
  label: string;
  description: string;
  tone: 'info' | 'warning' | 'success';
} | null {
  if (license.fulfillmentMode !== 'PROVIDER_HANDOFF') return null;
  if (['SUSPENDED', 'REVOKED', 'EXPIRED'].includes(license.status) || (license.status !== 'PENDING_ONCHAIN' && Date.parse(license.expiresAt) <= Date.now())) {
    return { stage: 'inactive', label: license.status === 'SUSPENDED' ? 'Bản quyền tạm ngưng' : license.status === 'REVOKED' ? 'Bản quyền đã thu hồi' : 'Bản quyền đã hết hạn',
      description: 'Quyền sử dụng do nhà cung cấp thực thi theo trạng thái và thời hạn hiện tại. Kiểm tra chi tiết bản quyền hoặc liên hệ hỗ trợ.', tone: 'warning' };
  }
  if (['UNTRUSTED_REORG', 'PROJECTION_STALE', 'REORGED'].includes(license.activationKeyTrustStatus) || ['PROJECTION_STALE', 'UNTRUSTED_REORG', 'REORGED'].includes(license.finality)) {
    return { stage: 'review', label: 'Đang xác minh lại blockchain', description: 'Bằng chứng blockchain đang được kiểm tra lại. Chưa thể nhận mã; bạn không cần thanh toán lại.', tone: 'warning' };
  }
  if (license.status === 'PENDING_ONCHAIN' || license.activationKeyTrustStatus !== 'TRUSTED' || !['CONFIRMED', 'CHAIN_CONFIRMED'].includes(license.finality)) {
    return { stage: 'blockchain', label: 'Đang xác nhận blockchain', description: 'Thanh toán đã được ghi nhận. Hệ thống đang chờ blockchain xác nhận trước khi bàn giao bản quyền cho nhà cung cấp. Bạn không cần thanh toán lại.', tone: 'info' };
  }
  if (license.providerDeliveryStatus === 'FAILED') {
    return { stage: 'failed', label: 'Bàn giao bản quyền cần xử lý', description: 'Thanh toán và blockchain đã được xác nhận. Chưa nhận được xác nhận lưu từ nhà cung cấp; không thanh toán lại. Liên hệ hỗ trợ theo đơn hàng.', tone: 'warning' };
  }
  if (license.providerDeliveryStatus !== 'DELIVERED') {
    return { stage: 'handoff', label: 'Đang bàn giao cho nhà cung cấp', description: 'Blockchain đã được xác nhận. Mã sẽ sẵn sàng sau khi hệ thống nhà cung cấp xác nhận đã lưu. Bạn có thể quay về đơn hàng và kiểm tra lại sau.', tone: 'info' };
  }
  if (license.activationKeyAvailable === false) {
    return { stage: 'received', label: 'Mã bản quyền đã được nhận', description: 'Nhà cung cấp đã nhận bản quyền và mã đã được giao cho bạn. Nếu mất mã, mở quản lý bản quyền để khôi phục qua email.', tone: 'success' };
  }
  return { stage: 'delivered', label: 'Nhà cung cấp đã nhận bản quyền', description: 'Bản quyền đã được bàn giao. Bạn có thể nhận mã một lần và lưu an toàn để dùng trong sản phẩm của nhà cung cấp.', tone: 'success' };
}

/**
 * Giải mã `actionToken` từ liên kết xác minh email; đặt `staleTime: Infinity` và `gcTime: 0`
 * vì token dùng một lần, không tự retry hay giữ cache sau khi rời màn hình.
 */
export function useResolveLicensingAction(token: string) {
  return useQuery({
    queryKey: ['licenses', 'action-resolution', token],
    enabled: Boolean(token),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    queryFn: () => requestJson<LicensingActionResolutionDto>('/licenses/action-verification/resolve', {
      method: 'POST', body: JSON.stringify({ actionToken: token }),
    }),
  });
}

/** Phân loại lỗi xác minh bản quyền công khai sang thông báo tiếng Việt và cờ `retryable`. */
export function publicVerificationError(error: unknown): { message: string; retryable: boolean } {
  if (error && typeof error === 'object' && 'status' in error) {
    const status = Number((error as ApiRequestError).status);
    const retryAfter = Number((error as ApiRequestError).retryAfterSeconds ?? 0);
    if (status === 400) return { message: 'Mã xác thực không đúng định dạng. Vui lòng kiểm tra và thử lại.', retryable: false };
    if (status === 404) return { message: 'Không tìm thấy License phù hợp với mã xác thực.', retryable: false };
    if (status === 429) return { message: retryAfter ? `Hệ thống đang giới hạn yêu cầu. Vui lòng thử lại sau ${retryAfter} giây.` : 'Hệ thống đang giới hạn yêu cầu. Vui lòng thử lại sau ít phút.', retryable: true };
  }
  return { message: 'Không thể xác minh lúc này. Vui lòng kiểm tra kết nối và thử lại.', retryable: true };
}

/** Trả về chuỗi thông báo lỗi ngắn gọn cho màn hình xác minh bản quyền công khai. */
export function publicVerificationErrorLabel(error: unknown): string {
  return publicVerificationError(error).message;
}

/** Chuyển đổi lỗi API khi nhận mã kích hoạt (404/409/403/429 hoặc mã lỗi giao key) sang thông báo tiếng Việt. */
export function activationKeyErrorLabel(error: unknown): string {
  if (error && typeof error === 'object' && 'status' in error) {
    const status = Number((error as ApiRequestError).status);
    const code = 'code' in error ? String((error as ApiRequestError).code ?? '') : '';
    if (status === 404 || ['ACTIVATION_KEY_UNAVAILABLE', 'ACTIVATION_KEY_ALREADY_RETRIEVED', 'KEY_DELIVERY_EXPIRED', 'KEY_ALREADY_DELIVERED', 'KEY_UNAVAILABLE'].includes(code)) return 'Mã bản quyền đã được nhận hoặc hiện không còn sẵn sàng. Nếu bạn đã mất mã, hãy dùng quy trình khôi phục mã.';
    if (status === 409) return 'Mã bản quyền chưa thể nhận ở trạng thái hiện tại. Hãy kiểm tra lại trạng thái bản quyền.';
    if (status === 403) return 'Bạn không có quyền nhận mã bản quyền này.';
    if (status === 429) return 'Bạn đã yêu cầu quá nhiều lần. Vui lòng thử lại sau.';
  }
  return 'Không thể nhận mã bản quyền lúc này. Vui lòng thử lại khi bản quyền vẫn đang sẵn sàng.';
}

/** Ánh xạ trạng thái bản quyền sang nhãn hiển thị tiếng Việt cho giao diện khách hàng. */
export function licenseStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    ACTIVE: 'Hoạt động',
    PENDING_ONCHAIN: 'Đang chờ xác nhận',
    SUSPENDED: 'Tạm ngưng',
    EXPIRED: 'Đã hết hạn',
    REVOKED: 'Đã thu hồi',
  };
  return labels[status] ?? status;
}

/** Ánh xạ trạng thái thiết bị kích hoạt sang nhãn tiếng Việt. */
export function deviceStatusLabel(status: string): string {
  return status === 'ACTIVE' ? 'Đang sử dụng' : status === 'REVOKED' ? 'Đã thu hồi' : status;
}

/** Ánh xạ trạng thái finality trên blockchain sang mô tả tiếng Việt cho khách hàng. */
export function finalityLabel(finality: string | null | undefined): string {
  switch (finality) {
    case 'CHAIN_CONFIRMED': return 'Đã xác nhận trên blockchain';
    case 'PENDING_FINALITY': return 'Đang chờ finality';
    case 'UNTRUSTED_REORG': return 'Chưa tin cậy — blockchain có reorg';
    case 'PROJECTION_STALE': return 'Dữ liệu đang đồng bộ lại';
    case 'REORGED': return 'Đang xác minh lại sau reorg';
    default: return finality ?? 'Chưa rõ trạng thái';
  }
}

// Provider copy is intentionally separate from Customer and System Admin views.
export const providerLicenseLabels = {
  PENDING_ONCHAIN: 'Đang phát hành',
  ACTIVE: 'Có hiệu lực',
  SUSPENDED: 'Tạm ngưng',
  EXPIRED: 'Hết hạn',
  REVOKED: 'Đã thu hồi',
} satisfies Record<LicenseProjectionDto['status'], string>;

export const providerFinalityLabels: Record<string, string> = {
  PENDING: 'Chưa ghi nhận xác nhận',
  PENDING_FINALITY: 'Chờ đủ xác nhận',
  CONFIRMED: 'Đã ghi nhận trên blockchain',
  CHAIN_CONFIRMED: 'Đã ghi nhận trên blockchain',
  PROJECTION_STALE: 'Đang chờ đồng bộ dữ liệu',
  REORGED: 'Cần kiểm tra ghi nhận blockchain',
  UNTRUSTED_REORG: 'Cần kiểm tra độ tin cậy',
};

/** Ánh xạ trạng thái finality sang nhãn riêng dành cho góc nhìn nhà cung cấp. */
export function providerFinalityLabel(finality: string): string {
  return providerFinalityLabels[finality] ?? 'Chưa có thông tin xác nhận';
}

export type ProviderLifecycleAction = 'SUSPEND_LICENSE' | 'RESUME_LICENSE' | 'REVOKE_LICENSE';
export const providerActionLabels: Record<ProviderLifecycleAction, string> = {
  SUSPEND_LICENSE: 'Tạm ngưng', RESUME_LICENSE: 'Khôi phục', REVOKE_LICENSE: 'Thu hồi',
};

/** Xác định các thao tác vòng đời hợp lệ (tạm ngưng, khôi phục, thu hồi) theo trạng thái và hạn dùng hiện tại. */
export function providerLicenseActions(license: LicenseProjectionDto): ProviderLifecycleAction[] {
  // Mirrors createLifecycleCommand; the server still enforces ownership/state.
  if (license.status === 'ACTIVE') {
    return Date.parse(license.expiresAt) > Date.now() ? ['SUSPEND_LICENSE', 'REVOKE_LICENSE'] : ['REVOKE_LICENSE'];
  }
  return license.status === 'SUSPENDED' ? ['RESUME_LICENSE', 'REVOKE_LICENSE'] : [];
}

/** Định dạng chuỗi ngày ISO sang `dd/mm/yyyy` theo locale `vi-VN`, có fallback khi dữ liệu không hợp lệ. */
export function providerLicenseDate(value: string): string {
  return Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' }) : 'Chưa có thông tin';
}

/**
 * Lấy danh sách bản quyền của người dùng hiện tại; tự động polling mỗi 5 giây
 * nếu còn ít nhất một bản quyền `PROVIDER_HANDOFF` đang chờ bàn giao.
 */
export function useLicenses() {
  return useQuery({
    queryKey: ['licenses'],
    queryFn: () => requestJson<LicenseProjectionDto[]>('/licenses'),
    refetchInterval:(query)=>query.state.data?.some((license)=>license.fulfillmentMode==='PROVIDER_HANDOFF' && !['DELIVERED','FAILED'].includes(license.providerDeliveryStatus ?? ''))?5000:false,
  });
}

/**
 * Lấy chi tiết một bản quyền theo `licenseId`; tận dụng `initialData` từ cache danh sách `['licenses']`
 * để hiển thị tức thì và tự polling mỗi 5 giây khi bàn giao cho nhà cung cấp chưa hoàn tất.
 */
export function useLicense(licenseId: string | undefined) {
  const queryClient = useQueryClient();
  return useQuery({
    enabled: Boolean(licenseId),
    queryKey: ['licenses', 'detail', licenseId],
    queryFn: () =>
      requestJson<LicenseProjectionDto>(
        `/licenses/${encodeURIComponent(licenseId!)}`,
      ),
    initialData: () =>
      licenseId
        ? queryClient
            .getQueryData<LicenseProjectionDto[]>(['licenses'])
            ?.find((item) => item.id === licenseId)
        : undefined,
    initialDataUpdatedAt: () =>
      queryClient.getQueryState(['licenses'])?.dataUpdatedAt,
    refetchInterval: (query) => {
      const license = query.state.data;
      return license?.fulfillmentMode === 'PROVIDER_HANDOFF' &&
        !['DELIVERED', 'FAILED'].includes(license.providerDeliveryStatus ?? '')
        ? 5000
        : false;
    },
  });
}

/**
 * Theo dõi (polling mỗi 2 giây) bản quyền gắn với một đơn hàng sau khi thanh toán hoặc gia hạn;
 * chỉ dừng polling khi bản quyền đạt `ACTIVE` + `TRUSTED` + sẵn sàng bàn giao (và đạt `requiredExpiresAt` nếu là gia hạn)
 * hoặc rơi vào trạng thái kết thúc (`SUSPENDED`/`EXPIRED`/`REVOKED`).
 */
export function useOrderLicense(
  orderId: string,
  enabled: boolean,
  licenseId?: string | null,
  continuePollingAfterReady = false,
  requiredExpiresAt?: string | null,
) {
  return useQuery({
    enabled: Boolean(orderId) && enabled,
    queryKey: ['licenses', 'order', orderId, licenseId ?? null, requiredExpiresAt ?? null],
    queryFn: async () => {
      if (licenseId) {
        return requestJson<LicenseProjectionDto>(
          `/licenses/${encodeURIComponent(licenseId)}`,
        );
      }
      const licenses = await requestJson<LicenseProjectionDto[]>('/licenses');
      return licenses.find((license) => license.originOrderId === orderId) ?? null;
    },
    refetchInterval: (query) => {
      const license = query.state.data;
      // Chain timestamps are whole seconds; command payloads may retain milliseconds.
      const expiryUpdated = !requiredExpiresAt || (license &&
        Math.floor(Date.parse(license.expiresAt) / 1000) >= Math.floor(Date.parse(requiredExpiresAt) / 1000));
      if (
        !continuePollingAfterReady && expiryUpdated &&
        license?.status === 'ACTIVE' &&
        license.activationKeyTrustStatus === 'TRUSTED' && providerLicenseReady(license)
      ) return false;
      if (!continuePollingAfterReady && expiryUpdated && license && ['SUSPENDED', 'EXPIRED', 'REVOKED'].includes(license.status)) return false;
      return 2_000;
    },
    refetchIntervalInBackground: false,
  });
}

/** Lấy danh sách bản quyền thuộc phạm vi quản lý của nhà cung cấp; tự polling 5 giây khi còn bàn giao đang xử lý. */
export function useProviderLicenses() {
  return useQuery({
    queryKey: ['licenses', 'provider'],
    queryFn: () => requestJson<LicenseProjectionDto[]>('/licenses'),
    refetchInterval:(query)=>query.state.data?.some((license)=>license.fulfillmentMode==='PROVIDER_HANDOFF' && !['DELIVERED','FAILED'].includes(license.providerDeliveryStatus ?? ''))?5000:false,
  });
}

/**
 * Lấy tổng hợp trạng thái kích hoạt từ hệ thống nhà cung cấp cho các bản quyền đã bàn giao key,
 * chia lô tối đa 100 `licenseIds` mỗi request và tự polling mỗi 15 giây.
 */
export function useProviderActivationSummary(licenses: LicenseProjectionDto[]) {
  const { user } = useAuth();
  const keys = licenses.filter(license => license.fulfillmentMode === 'PROVIDER_HANDOFF'
    && license.providerCurrentKeyDelivered)
    .map(license => ({ id: license.id, version: license.keyVersion, revision: license.providerRevision }));
  return useQuery({
    queryKey: ['provider-activation', user?.id, 'summary', keys],
    enabled: keys.length > 0,
    refetchInterval: 15_000,
    queryFn: async ({ signal }) => {
      const rows: ProviderKeyActivationDto[] = [];
      for (let offset = 0; offset < keys.length; offset += 100) {
        if (signal.aborted) break;
        const licenseIds = keys.slice(offset, offset + 100).map(key => key.id);
        const result = await requestJson<ProviderKeyActivationDto[]>('/provider/license-activations', {
          method: 'POST', body: JSON.stringify({ licenseIds }), signal,
        }).catch(() => []);
        rows.push(...result);
      }
      return rows;
    },
  });
}

/**
 * Lấy chi tiết thiết bị đã kích hoạt trên hệ thống nhà cung cấp cho một bản quyền cụ thể
 * (hỗ trợ cả góc nhìn `provider` và `customer`), polling mỗi 10 giây và khớp đúng `keyVersion`.
 */
export function useProviderActivationDetail(
  license: LicenseProjectionDto | undefined,
  scope: 'provider' | 'customer' = 'provider',
) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['provider-activation', user?.id, 'detail', scope, license?.id, license?.keyVersion, license?.providerRevision],
    enabled: license?.fulfillmentMode === 'PROVIDER_HANDOFF' && (scope === 'customer' || Boolean(license.providerCurrentKeyDelivered)),
    queryFn: async ({ signal }) => {
      const id = encodeURIComponent(license!.id);
      const items = await requestJson<ProviderKeyActivationDto[]>(
        scope === 'customer' ? `/licenses/${id}/provider-devices` : `/provider/license-activations/${id}`,
        { signal },
      );
      return items.find(item => item.licenseId === license!.id && item.keyVersion === license!.keyVersion) ?? null;
    },
    refetchInterval: 10_000,
    retry: false,
  });
}

/**
 * Gỡ một thiết bị đã kích hoạt trên hệ thống nhà cung cấp và `invalidateQueries`
 * nhóm `['provider-activation', user?.id]` để cập nhật lại danh sách thiết bị.
 */
export function useRemoveProviderDevice(scope: 'provider' | 'customer' = 'provider') {
  const { user } = useAuth();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ licenseId, keyVersion, deviceId }: { licenseId: string; keyVersion: number; deviceId: string }) => {
      const id = encodeURIComponent(licenseId);
      const path = scope === 'customer' ? `/licenses/${id}/provider-devices` : `/provider/license-activations/${id}/devices`;
      return requestJson<{ removed: boolean }>(
        `${path}/${encodeURIComponent(deviceId)}/remove`,
        { method: 'POST', body: JSON.stringify({ keyVersion }) },
      );
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['provider-activation', user?.id] }),
  });
}

export interface LicenseLifecycleHistoryItem {
  commandId: string;
  action: ProviderLifecycleAction;
  reason: string | null;
  actorUserId: string | null;
  actorName: string | null;
  requestedAt: string;
  status:
    | 'PENDING'
    | 'SUBMITTED'
    | 'SUBMITTED_UNKNOWN'
    | 'CONFIRMED'
    | 'RETRYABLE_FAILED'
    | 'DEAD_LETTER'
    | 'ABANDONED'
    | 'SUPERSEDED';
  confirmedAt: string | null;
  transactionHash: string | null;
}

/** Lấy lịch sử các lệnh thay đổi vòng đời (tạm ngưng/khôi phục/thu hồi) của một bản quyền. */
export function useLicenseLifecycleHistory(licenseId: string | undefined) {
  return useQuery({
    enabled: Boolean(licenseId),
    queryKey: ['licenses', 'lifecycle-history', licenseId],
    queryFn: () =>
      requestJson<LicenseLifecycleHistoryItem[]>(
        `/licenses/${encodeURIComponent(licenseId!)}/lifecycle-history`,
      ),
  });
}

/**
 * Gửi lệnh thay đổi vòng đời bản quyền (tạm ngưng/khôi phục/thu hồi) từ phía nhà cung cấp
 * và làm mới cache danh sách bản quyền nhà cung cấp + lịch sử vòng đời.
 */
export function useLicenseLifecycle() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      licenseId,
      command,
      reason,
      confirmed,
    }: {
      licenseId: string;
      command: ProviderLifecycleAction;
      reason: string;
      confirmed: true;
    }) =>
      requestJson<Phase6CommandDto>(`/licenses/${encodeURIComponent(licenseId)}/lifecycle`, {
        body: JSON.stringify({ command, reason, confirmed }),
        method: 'POST',
      }),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['licenses', 'provider'] });
      void queryClient.invalidateQueries({
        queryKey: ['licenses', 'lifecycle-history', variables.licenseId],
      });
    },
  });
}

/** Yêu cầu backend gửi email xác minh hành động nhạy cảm (xoay key, thu hồi thiết bị, khôi phục key). */
export function useRequestLicensingActionVerification() {
  return useMutation({
    mutationFn: ({ licenseId, action, deviceId }: { licenseId: string; action: 'ROTATE_KEY' | 'REVOKE_DEVICE' | 'REMOTE_REVOKE_DEVICE' | 'KEY_RECOVERY'; deviceId?: string }) =>
      requestJson<{ accepted: boolean }>('/licenses/action-verification', {
        body: JSON.stringify({ action, ...(deviceId ? { deviceId } : {}), licenseId }),
        method: 'POST',
      }),
  });
}

/**
 * Polling trạng thái lệnh on-chain (Phase 6) mỗi 2 giây cho tới khi đạt trạng thái kết thúc
 * (`CONFIRMED`, `DEAD_LETTER`, `ABANDONED` hoặc `SUPERSEDED`).
 */
export function usePhase6Command(commandId: string | undefined) {
  return useQuery({
    enabled: Boolean(commandId),
    queryKey: ['phase6-command', commandId],
    queryFn: () => requestJson<Phase6CommandStatusDto>(`/commands/${encodeURIComponent(commandId!)}`),
    refetchInterval: (query) => ['CONFIRMED', 'DEAD_LETTER', 'ABANDONED', 'SUPERSEDED'].includes(query.state.data?.status ?? '') ? false : 2_000,
  });
}

/**
 * Nhận mã kích hoạt một lần (one-time delivery): lưu `deliveryId` theo `keyVersion` vào `sessionStorage`
 * để đảm bảo idempotent nếu người dùng thử lại cùng phiên, và tắt `retry` tự động.
 */
export function useRetrieveActivationKey() {
  const { user } = useAuth();
  return useMutation({
    retry: false,
    mutationFn: async ({ id, keyVersion: observedVersion }: { id: string; keyVersion?: number }) => {
      const keyVersion = observedVersion ?? (await requestJson<LicenseProjectionDto>(`/licenses/${encodeURIComponent(id)}`)).keyVersion;
      const storageKey = `emukey-key-delivery:${user?.id}:${id}`;
      const previous = sessionStorage.getItem(storageKey);
      const receipt = previous ? JSON.parse(previous) as { deliveryId: string; keyVersion?: number } : null;
      const deliveryId = receipt?.keyVersion === keyVersion ? receipt.deliveryId : crypto.randomUUID();
      sessionStorage.setItem(storageKey, JSON.stringify({ deliveryId, keyVersion }));
      const result = await requestJson<ActivationKeyDto>(
        `/licenses/${encodeURIComponent(id)}/activation-key/retrieve`,
        { method: 'POST', body: JSON.stringify({ deliveryId }) },
      );
      sessionStorage.setItem(storageKey, JSON.stringify({ deliveryId, keyVersion: result.keyVersion }));
      return result;
    },
  });
}

/**
 * Xác nhận khách hàng đã lưu mã kích hoạt bằng biên nhận (`deliveryId`, `keyVersion`) trong `sessionStorage`,
 * sau đó `invalidateQueries` nhóm `['licenses']` để cập nhật cờ sẵn sàng nhận mã.
 */
export function useAcknowledgeActivationKey() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: async (id: string) => {
    const key = `emukey-key-delivery:${user?.id}:${id}`;
    const receipt = JSON.parse(sessionStorage.getItem(key) ?? '{}') as { deliveryId?: string; keyVersion?: number };
    if (!receipt.deliveryId || !receipt.keyVersion) throw new Error('KEY_DELIVERY_NOT_FOUND');
    return requestJson(`/licenses/${encodeURIComponent(id)}/activation-key/ack`, { method: 'POST', body: JSON.stringify(receipt) });
  }, onSuccess: () => queryClient.invalidateQueries({ queryKey: ['licenses'] }) });
}

/** Xác minh công khai tính hợp lệ của bản quyền thông qua `publicId`. */
export function usePublicLicenseVerification() {
  return useMutation({
    mutationFn: (publicId: string) =>
      requestJson<PublicLicenseVerificationDto>(
        `/public/licenses/${encodeURIComponent(publicId)}/verify`,
      ),
  });
}

/** Yêu cầu challenge mật mã từ server trước khi kích hoạt thiết bị. */
export function useActivationChallenge() {
  return useMutation({
    mutationFn: (input: ActivationChallengeDto) =>
      requestJson<DeviceChallengeDto>('/activations/challenge', {
        body: JSON.stringify(input),
        method: 'POST',
      }),
  });
}

/** Lấy danh sách thiết bị đã kích hoạt thuộc một bản quyền. */
export function useLicenseDevices(licenseId: string | undefined) {
  return useQuery({
    enabled: Boolean(licenseId),
    queryKey: ['licenses', licenseId, 'devices'],
    queryFn: () => requestJson<LicenseDeviceDto[]>(`/licenses/${encodeURIComponent(licenseId!)}/devices`),
  });
}

/** Truy vấn song song danh sách thiết bị cho nhiều `licenseIds` cùng lúc bằng `useQueries`. */
export function useAllLicenseDevices(licenseIds: readonly string[]) {
  return useQueries({
    queries: licenseIds.map((licenseId) => ({
      enabled: Boolean(licenseId),
      queryKey: ['licenses', licenseId, 'devices'],
      queryFn: () => requestJson<LicenseDeviceDto[]>(`/licenses/${encodeURIComponent(licenseId)}/devices`),
    })),
  });
}

/** Kích hoạt một thiết bị mới cho bản quyền bằng bằng chứng challenge đã ký. */
export function useActivateDevice() {
  return useMutation({
    mutationFn: (input: ActivateDeviceDto) =>
      requestJson<LicenseDeviceDto>('/activations', {
        body: JSON.stringify(input),
        method: 'POST',
      }),
  });
}

/** Thu hồi một thiết bị đang kích hoạt và làm mới cache danh sách thiết bị của bản quyền đó. */
export function useRevokeDevice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ licenseId, deviceId, input }: { licenseId: string; deviceId: string; input: RevokeDeviceDto }) =>
       requestJson<LicenseDeviceDto>(
         `/licenses/${encodeURIComponent(licenseId)}/devices/${encodeURIComponent(deviceId)}/revoke`,
        { body: JSON.stringify(input), method: 'POST' },
      ),
    onSuccess: (_value, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['licenses', variables.licenseId, 'devices'] });
    },
  });
}

/** Thu hồi thiết bị từ xa (yêu cầu `actionToken` xác minh email và mật khẩu hiện tại) rồi làm mới cache thiết bị. */
export function useRemoteRevokeDevice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ licenseId, deviceId, input }: { licenseId: string; deviceId: string; input: { actionToken: string; currentPassword: string } }) =>
       requestJson<LicenseDeviceDto>(
         `/licenses/${encodeURIComponent(licenseId)}/devices/${encodeURIComponent(deviceId)}/remote-revoke`,
        { body: JSON.stringify(input), method: 'POST' },
      ),
    onSuccess: (_value, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['licenses', variables.licenseId, 'devices'] });
    },
  });
}

/** Gửi lệnh xoay (rotate) mã kích hoạt mới cho bản quyền, trả về lệnh on-chain cần theo dõi. */
export function useRotateActivationKey() {
  return useMutation({
    mutationFn: ({ licenseId, input }: { licenseId: string; input: RotateActivationKeyDto }) =>
      requestJson<Phase6CommandDto>(
        `/licenses/${encodeURIComponent(licenseId)}/activation-key/rotate`,
        { body: JSON.stringify(input), method: 'POST' },
      ),
  });
}

/** Gửi lệnh khôi phục mã kích hoạt khi người dùng mất key (kèm `actionToken` và mật khẩu hiện tại). */
export function useRecoverActivationKey() {
  return useMutation({
    mutationFn: ({ licenseId, input }: { licenseId: string; input: { actionToken: string; currentPassword: string } }) =>
      requestJson<Phase6CommandDto>(
        `/licenses/${encodeURIComponent(licenseId)}/activation-key/recover`,
        { body: JSON.stringify(input), method: 'POST' },
      ),
  });
}

/** Cấp phát token entitlement mới cho thiết bị đã kích hoạt sau khi xác thực proof. */
export function useIssueEntitlement() {
  return useMutation({
    mutationFn: ({ licenseId, deviceId, challenge, proof }: { licenseId: string; deviceId: string; challenge: string; proof: string }) =>
      requestJson<EntitlementDto>('/entitlements/issue', {
        body: JSON.stringify({ challenge, deviceId, licenseId, proof }),
        method: 'POST',
      }),
  });
}

/** Gia hạn token entitlement hiện có cho thiết bị. */
export function useRefreshEntitlement() {
  return useMutation({
    mutationFn: ({ licenseId, deviceId, challenge, proof }: { licenseId: string; deviceId: string; challenge: string; proof: string }) =>
      requestJson<EntitlementDto>('/entitlements/refresh', {
        body: JSON.stringify({ challenge, deviceId, licenseId, proof }),
        method: 'POST',
      }),
  });
}

/** Xác minh tính hợp lệ của một chuỗi token entitlement. */
export function useVerifyEntitlement() {
  return useMutation({
    mutationFn: (token: string) =>
      requestJson<EntitlementValidationDto>('/entitlements/verify', {
        body: JSON.stringify({ token }),
        method: 'POST',
      }),
  });
}
