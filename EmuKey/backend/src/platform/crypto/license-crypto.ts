// Tạo các digest và commitment license theo định dạng dùng chung với contract.
import canonicalize from 'canonicalize';
import {
  encodeAbiParameters,
  getAddress,
  keccak256,
  parseAbiParameters,
  stringToHex,
  type Address,
  type Hex,
} from 'viem';

export const DOMAIN_PLAN_V2 = keccak256(
  stringToHex('LICENSE_PLAN_COMMITMENT_V2'),
);
export const DOMAIN_PLAN_V3 = keccak256(stringToHex('LICENSE_PLAN_COMMITMENT_V3'));

/** Ánh xạ namespace nhà cung cấp sang digest cố định cho contract. */
export function providerNamespaceDigest(namespace: string): Hex {
  const canonical = namespace.toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(canonical) || canonical.length > 100) {
    throw new Error('Invalid provider namespace');
  }
  return keccak256(stringToHex(`EMUKEY_PROVIDER_NAMESPACE_V1:${canonical}`));
}

function assertCanonicalJson(value: unknown, seen = new Set<object>()): void {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return;
  }
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return;
    throw new Error('Unsupported entitlement value');
  }
  if (typeof value !== 'object') {
    throw new Error('Unsupported entitlement value');
  }
  if (seen.has(value)) throw new Error('Unsupported entitlement value');
  seen.add(value);
  if (Array.isArray(value)) {
    for (const entry of value) assertCanonicalJson(entry, seen);
  } else {
    const prototype = Object.getPrototypeOf(value) as object | null;
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error('Unsupported entitlement value');
    }
    for (const entry of Object.values(value as Record<string, unknown>)) {
      assertCanonicalJson(entry, seen);
    }
  }
  seen.delete(value);
}

/** Kiểm tra và chuẩn hóa JSON quyền lợi để tạo đầu vào băm ổn định. */
export function canonicalizeEntitlements(value: unknown): string {
  assertCanonicalJson(value);
  const result = canonicalize(value);
  if (result === undefined) throw new Error('Unsupported entitlement value');
  return result;
}

/** Tạo digest của quyền lợi theo biểu diễn JSON chuẩn hóa. */
export function entitlementsHash(value: unknown): Hex {
  return keccak256(stringToHex(canonicalizeEntitlements(value)));
}

/** Chuyển UUID hợp lệ sang dạng bytes16 dùng khi mã hóa dữ liệu contract. */
export function uuidToBytes16(value: string): Hex {
  // Encode the canonical PostgreSQL UUID value, not a UUID generation policy.
  // Seeded/imported IDs and UUIDv7 must retain all 128 bits unchanged.
  // https://www.postgresql.org/docs/current/datatype-uuid.html
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    throw new Error('Invalid UUID');
  }
  return `0x${value.replaceAll('-', '').toLowerCase()}`;
}

export interface PlanCommitmentInput {
  durationMonths: number;
  entitlements: unknown;
  maxActiveDevices: number;
  planId: string;
  planVersion: number;
  productId: string;
  providerChainAddress: Address;
}

function positiveUint(value: number, name: string): bigint {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive safe integer`);
  }
  return BigInt(value);
}

/** Ràng buộc dữ liệu gói và địa chỉ nhà cung cấp trong commitment V2. */
export function planCommitment(input: PlanCommitmentInput): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters(
        'bytes32, address, bytes16, bytes16, uint256, uint256, uint256, bytes32',
      ),
      [
        DOMAIN_PLAN_V2,
        getAddress(input.providerChainAddress),
        uuidToBytes16(input.productId),
        uuidToBytes16(input.planId),
        positiveUint(input.planVersion, 'planVersion'),
        positiveUint(input.durationMonths, 'durationMonths'),
        positiveUint(input.maxActiveDevices, 'maxActiveDevices'),
        entitlementsHash(input.entitlements),
      ],
    ),
  );
}

/** Ràng buộc dữ liệu gói với namespace nhà cung cấp trong commitment V3. */
export function planCommitmentForProvider(input: Omit<PlanCommitmentInput, 'providerChainAddress'> & { providerNamespace: Hex }): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(input.providerNamespace) || /^0x0{64}$/.test(input.providerNamespace)) {
    throw new Error('Invalid provider namespace digest');
  }
  return keccak256(encodeAbiParameters(
    parseAbiParameters('bytes32, bytes32, bytes16, bytes16, uint256, uint256, uint256, bytes32'),
    [
      DOMAIN_PLAN_V3,
      input.providerNamespace,
      uuidToBytes16(input.productId),
      uuidToBytes16(input.planId),
      positiveUint(input.planVersion, 'planVersion'),
      positiveUint(input.durationMonths, 'durationMonths'),
      positiveUint(input.maxActiveDevices, 'maxActiveDevices'),
      entitlementsHash(input.entitlements),
    ],
  ));
}

/** Băm secret kích hoạt để tạo commitment dùng khi đối chiếu. */
export function activationCommitment(secret32: Hex): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(secret32)) {
    throw new Error('Activation secret must contain exactly 32 bytes');
  }
  return keccak256(secret32);
}
