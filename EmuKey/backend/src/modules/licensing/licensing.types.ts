// Khai báo trạng thái lệnh và dữ liệu dùng chung cho lịch sử license và bằng chứng thiết bị.
export const LICENSE_LIFECYCLE_COMMANDS = ['SUSPEND_LICENSE', 'RESUME_LICENSE', 'REVOKE_LICENSE'] as const;
export type LicenseLifecycleCommand = (typeof LICENSE_LIFECYCLE_COMMANDS)[number];

export const CHAIN_COMMAND_STATUSES = [
  'PENDING', 'SUBMITTED', 'SUBMITTED_UNKNOWN', 'CONFIRMED',
  'RETRYABLE_FAILED', 'DEAD_LETTER', 'ABANDONED', 'SUPERSEDED',
] as const;

export interface LicenseLifecycleHistoryItem {
  commandId: string;
  action: LicenseLifecycleCommand;
  reason: string | null;
  actorUserId: string | null;
  actorName: string | null;
  requestedAt: string;
  status: (typeof CHAIN_COMMAND_STATUSES)[number];
  confirmedAt: string | null;
  transactionHash: string | null;
}

export interface DeviceProofInput {
  deviceRef: string;
  devicePublicKey: string;
  proof: string;
}
