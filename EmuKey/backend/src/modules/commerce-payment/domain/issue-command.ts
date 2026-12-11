// Tạo payload cấp license từ dữ liệu phát hành đã chốt.
import type { Hex } from 'viem';
import { providerNamespaceDigest } from '../../../platform/crypto/license-crypto.js';

export interface IssueRegistry {
  network: string;
  chainId: number;
  contractAddress: string;
  namespaceContractAddress?: string;
}

export interface IssueSnapshot {
  commandId: string;
  licenseId: string;
  activationCommitment: Hex;
  expiresAt: Date;
  keyVersion: number;
  maxActiveDevices: number;
  planCommitment: Hex;
  planId: string;
  planVersion: number;
  productId: string;
  providerAddress: string | null;
  providerNamespace: string | null;
}

/** Ánh xạ snapshot đơn và thông tin registry thành đầu vào lệnh cấp license. */
export function buildIssueCommand(snapshot: IssueSnapshot, chain: IssueRegistry) {
  const {
    providerAddress, providerNamespace, expiresAt, ...payload
  } = snapshot;
  if (providerAddress !== null) {
    return { registry: chain, payload: { ...payload, expiresAt: expiresAt.toISOString(), protocolVersion: 1, providerAddress } };
  }
  if (!chain.namespaceContractAddress) throw new Error('PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED');
  return {
    registry: { ...chain, contractAddress: chain.namespaceContractAddress },
    payload: { ...payload, expiresAt: expiresAt.toISOString(), protocolVersion: 3, providerNamespace: providerNamespaceDigest(providerNamespace ?? '') },
  };
}
