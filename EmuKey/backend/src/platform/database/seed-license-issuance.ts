// Lập kế hoạch và ghi lệnh phát hành on-chain cho license demo.
import type { Client } from 'pg';
import { getAddress, zeroAddress } from 'viem';
import { buildIssueCommand, type IssueRegistry, type IssueSnapshot } from '../../modules/commerce-payment/domain/issue-command.js';
import { encodeChainCommand } from '../../modules/blockchain/infrastructure/viem-chain-relayer.js';
import { entitlementsHash } from '../crypto/license-crypto.js';
import { requiredEnvironment } from './database-cli.js';

export const DEMO_NAMESPACE = 'emukey-root-demo-v1';
export const EXPIRED_SEED_REASON = 'SEED_LICENSE_EXPIRED_NOT_ISSUED';
export const SEPOLIA_CHAIN_ID = 11155111;
type Database = Pick<Client, 'query'>;

export interface SeedLicense extends IssueSnapshot {
  providerUserId: string;
  orderId: string;
  publicLicenseId: string;
  eventId: string;
  status: string;
  trust: string;
  fulfillmentMode: string;
  confirmed: boolean;
  hasOtherEvents: boolean;
  hasOtherCommands: boolean;
  fixtureOrder: boolean;
  commandStatus: string | null;
  commandMatchesLicense: boolean;
  commandIsRealIssue: boolean;
  commandIsLegacyFixture: boolean;
  eventIsLegacyFixture: boolean;
}

export type SeedAction = 'QUEUE_ISSUE' | 'ABANDON_EXPIRED' | 'SKIP_CONFIRMED' | 'SKIP_ALREADY_PREPARED';

/** Quyết định phát hành, bỏ qua hoặc đánh dấu hết hạn theo tình trạng license seed. */
export function planSeedLicense(license: SeedLicense, now: Date): SeedAction {
  if (license.confirmed) return 'SKIP_CONFIRMED';
  if (license.commandMatchesLicense && license.commandIsRealIssue && !license.eventIsLegacyFixture) {
    return 'SKIP_ALREADY_PREPARED';
  }
  if (!license.fixtureOrder || !license.commandMatchesLicense || !license.commandIsLegacyFixture ||
      !license.eventIsLegacyFixture || license.hasOtherEvents || license.hasOtherCommands ||
      license.status !== 'PENDING_ONCHAIN' || license.trust !== 'PENDING_FINALITY' ||
      license.fulfillmentMode !== 'LEGACY_DEVICE' || !Number.isFinite(license.expiresAt.getTime())) {
    throw new Error('SEED_ISSUE_UNEXPECTED_STATE');
  }
  return Math.floor(license.expiresAt.getTime() / 1_000) <= Math.floor(now.getTime() / 1_000)
    ? 'ABANDON_EXPIRED' : 'QUEUE_ISSUE';
}

/** Xác định thông tin registry dùng để phát hành license seed. */
export function seedIssueRegistry(): IssueRegistry {
  if (requiredEnvironment('EVM_NETWORK') !== 'sepolia' ||
      requiredEnvironment('EVM_CHAIN_ID') !== String(SEPOLIA_CHAIN_ID)) {
    throw new Error('SEED_ISSUE_REQUIRES_SEPOLIA');
  }
  const address = getAddress(requiredEnvironment('EVM_CONTRACT_ADDRESS')).toLowerCase();
  const namespace = process.env.EVM_NAMESPACE_CONTRACT_ADDRESS?.trim();
  const namespaceAddress = namespace ? getAddress(namespace).toLowerCase() : undefined;
  if (address === zeroAddress || namespaceAddress === zeroAddress || namespaceAddress === address) {
    throw new Error('SEED_ISSUE_INVALID_REGISTRY');
  }
  return { network: 'sepolia', chainId: SEPOLIA_CHAIN_ID, contractAddress: address,
    ...(namespaceAddress ? { namespaceContractAddress: namespaceAddress } : {}) };
}

/** Đọc snapshot license seed và khóa bản ghi khi caller yêu cầu. */
export async function readSeedLicenses(database: Database, lock = false): Promise<SeedLicense[]> {
  const { rows } = await database.query<SeedLicense>(
    `WITH seed AS (
       SELECT i,
              md5($1 || ':license:' || i)::uuid AS license_id,
              md5($1 || ':order:' || i)::uuid AS order_id,
              md5($1 || ':chain-command:' || i)::uuid AS command_id,
              md5($1 || ':chain-event:' || i)::uuid AS event_id,
              '0x' || substr(md5($1 || ':contract-a') || md5($1 || ':contract-b'), 1, 40) AS contract_address,
              '0x' || encode(digest($1 || ':transaction:' || i, 'sha256'), 'hex') AS tx_hash
       FROM generate_series(1, 30) AS series(i)
     )
     SELECT seed.command_id AS "commandId", l.id AS "licenseId", l.public_license_id AS "publicLicenseId",
            seed.event_id AS "eventId", l.origin_order_id AS "orderId", l.provider_user_id AS "providerUserId",
            l.status, l.activation_key_trust_status AS trust, l.fulfillment_mode AS "fulfillmentMode",
            l.expires_at AS "expiresAt", l.activation_key_version AS "keyVersion",
            '0x' || encode(l.activation_commitment,'hex') AS "activationCommitment",
            '0x' || encode(l.plan_commitment,'hex') AS "planCommitment", l.plan_id AS "planId",
            o.plan_version_snapshot AS "planVersion", l.max_active_devices AS "maxActiveDevices",
            l.product_id AS "productId", u.provider_chain_address AS "providerAddress",
            u.provider_chain_namespace AS "providerNamespace", c.status AS "commandStatus",
            (l.origin_order_id = seed.order_id AND o.entitlements_snapshot->>'demoSeed' = $1
              AND EXISTS (SELECT 1 FROM payment_transactions p WHERE p.fulfillment_order_id = o.id
                          AND p.raw_payload->>'seedNamespace' = $1)) AS "fixtureOrder",
            EXISTS (SELECT 1 FROM chain_events x WHERE x.license_id=l.id AND x.finality_status='CONFIRMED') AS confirmed,
            EXISTS (SELECT 1 FROM chain_events x WHERE x.license_id=l.id AND x.id<>seed.event_id) AS "hasOtherEvents",
            EXISTS (SELECT 1 FROM chain_commands x WHERE x.license_id=l.id AND x.id<>seed.command_id) AS "hasOtherCommands",
            COALESCE(c.license_id=l.id AND c.order_id=o.id AND c.provider_user_id=l.provider_user_id
              AND c.command_type='ISSUE_LICENSE' AND c.license_command_sequence=1, false) AS "commandMatchesLicense",
            COALESCE(c.payload->>'commandId'=c.id::text AND c.payload->>'licenseId'=l.id::text
              AND c.payload->>'seedNamespace' IS NULL AND c.network='sepolia' AND c.chain_id=11155111
              AND c.contract_address<>seed.contract_address
              AND c.transaction_hash IS DISTINCT FROM seed.tx_hash, false) AS "commandIsRealIssue",
            COALESCE(c.status='DEAD_LETTER' AND c.last_error='ACTIVATION_ROTATION_NOT_ALLOWED'
              AND c.idempotency_key=md5($1 || ':chain-idempotency:' || seed.i)::uuid
              AND c.network='sepolia' AND c.chain_id=11155111 AND c.contract_address=seed.contract_address
              AND c.payload=jsonb_build_object('seedNamespace',$1::text,'licenseId',l.id)
              AND c.payload_hash=digest($1 || ':payload:' || seed.i,'sha256')
              AND c.relayer_address='0x' || substr(md5($1 || ':relayer-a') || md5($1 || ':relayer-b'),1,40)
              AND c.nonce=seed.i AND c.verified_historical_nonce IS NULL AND c.locked_by IS NULL
              AND c.signed_transaction='0x' || encode(digest($1 || ':signed-transaction:' || seed.i,'sha256'),'hex')
              AND c.transaction_hash=seed.tx_hash AND c.submitted_at IS NULL
              AND c.receipt_status IS NULL AND c.receipt_checked_at IS NULL, false) AS "commandIsLegacyFixture",
            COALESCE(e.chain_command_id=c.id AND e.license_id=l.id AND e.finality_status='PENDING'
              AND e.event_type='LICENSE_ISSUED' AND e.block_number=1000+seed.i AND e.log_index=0
              AND e.network='sepolia' AND e.chain_id=11155111 AND e.contract_address=seed.contract_address
              AND e.transaction_hash=seed.tx_hash AND e.confirmation_count=0 AND e.reorg_count=0
              AND e.activation_commitment=l.activation_commitment AND e.activation_key_version=l.activation_key_version
              AND e.block_hash='0x' || encode(digest($1 || ':block:' || seed.i,'sha256'),'hex')
              AND e.payload=jsonb_build_object('seedNamespace',$1::text,'licenseId',l.id), false) AS "eventIsLegacyFixture"
     FROM seed JOIN licenses l ON l.id=seed.license_id
     JOIN orders o ON o.id=l.origin_order_id JOIN users u ON u.id=l.provider_user_id
     LEFT JOIN chain_commands c ON c.id=seed.command_id
     LEFT JOIN chain_events e ON e.id=seed.event_id
     ORDER BY seed.i ${lock ? 'FOR UPDATE OF l' : ''}`,
    [DEMO_NAMESPACE],
  );
  return rows;
}

/** Chuẩn bị dữ liệu phát hành on-chain từ snapshot và cấu hình registry. */
export function prepareSeedIssue(license: SeedLicense, chain: IssueRegistry) {
  const { registry, payload } = buildIssueCommand({
    commandId: license.commandId, licenseId: license.licenseId, expiresAt: license.expiresAt,
    keyVersion: license.keyVersion, activationCommitment: license.activationCommitment,
    planCommitment: license.planCommitment, maxActiveDevices: license.maxActiveDevices,
    productId: license.productId, planId: license.planId, planVersion: license.planVersion,
    providerAddress: license.providerAddress, providerNamespace: license.providerNamespace,
  }, chain);
  const input = { ...registry, commandType: 'ISSUE_LICENSE', commandId: license.commandId,
    payload, payloadHash: entitlementsHash(payload) };
  return { license, input, data: encodeChainCommand(input), to: getAddress(registry.contractAddress) };
}

/** Ghi dữ liệu chuẩn bị phát hành cho license seed. */
export async function insertSeedIssue(database: Database, { license, input }: ReturnType<typeof prepareSeedIssue>) {
  await database.query(
    `INSERT INTO chain_commands (id,idempotency_key,command_type,provider_user_id,order_id,
       license_id,license_command_sequence,network,chain_id,contract_address,payload,payload_hash)
     VALUES ($1,$1,'ISSUE_LICENSE',$2,$3,$4,1,$5,$6,$7,$8,decode($9,'hex'))`,
    [license.commandId, license.providerUserId, license.orderId, license.licenseId,
      input.network, input.chainId, input.contractAddress.toLowerCase(), JSON.stringify(input.payload), input.payloadHash.slice(2)],
  );
}

/** Đưa license demo đủ điều kiện vào hàng đợi phát hành. */
export async function enqueueFreshDemoIssues(database: Database, registry?: IssueRegistry): Promise<number> {
  const licenses = await readSeedLicenses(database);
  if (licenses.length !== 30) throw new Error('DEMO_LICENSE_COUNT_MISMATCH');
  if (licenses.some((license) => license.commandStatus !== null && !license.commandMatchesLicense)) {
    throw new Error('DEMO_ISSUE_UNEXPECTED_STATE');
  }
  const missing = licenses.filter((license) => license.commandStatus === null);
  if (!missing.length) return licenses.length;
  const chain = registry ?? seedIssueRegistry();
  for (const license of missing) {
    if (!license.fixtureOrder || license.confirmed || license.hasOtherCommands || license.hasOtherEvents ||
        license.status !== 'PENDING_ONCHAIN' || license.fulfillmentMode !== 'LEGACY_DEVICE') {
      throw new Error('DEMO_ISSUE_UNEXPECTED_STATE');
    }
    await insertSeedIssue(database, prepareSeedIssue(license, chain));
  }
  return licenses.length;
}
