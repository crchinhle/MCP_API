import type { StatusTone } from '../../domain/workspace';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';
import { formatDateVi } from '../formatters';

export function licenseInfoPath(licenseId: string) {
  return `/buyer/licenses/${encodeURIComponent(licenseId)}`;
}

export function licenseManagePath(licenseId: string) {
  return `${licenseInfoPath(licenseId)}/manage`;
}

export function licenseRecoveryPath(licenseId: string, commandId?: string | null) {
  const params = new URLSearchParams({ recover: '1' });
  if (commandId) {
    params.set('recoveryLicense', licenseId);
    params.set('recoveryCommand', commandId);
  }
  return `${licenseManagePath(licenseId)}?${params}#ma`;
}

export function licenseDeviceUsage(license: LicenseProjectionDto): { used: number; max: number } | 'HANDOFF_PENDING' {
  if (license.fulfillmentMode === 'PROVIDER_HANDOFF' && license.providerDeliveryStatus !== 'DELIVERED') {
    return 'HANDOFF_PENDING';
  }
  return { used: license.activeDeviceCount ?? 0, max: license.maxActiveDevices };
}

export function licenseDaysRemaining(expiresAt: string) {
  const expiry = Date.parse(expiresAt);
  return Number.isFinite(expiry) ? Math.max(0, Math.ceil((expiry - Date.now()) / 86_400_000)) : 0;
}

export function licenseDateLabel(value: string) {
  return formatDateVi(value);
}

export function licenseStatusTone(status: string): StatusTone {
  if (status === 'ACTIVE') return 'success';
  if (status === 'PENDING_ONCHAIN' || status === 'SUSPENDED') return 'warning';
  if (status === 'EXPIRED' || status === 'REVOKED') return 'error';
  return 'neutral';
}
