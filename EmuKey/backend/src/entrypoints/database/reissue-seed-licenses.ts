// Đánh giá và chuẩn bị lại việc phát hành các license từ dữ liệu seed.
import { parseArgs } from 'node:util';
import type { Client } from 'pg';
import { createPublicClient, formatEther, keccak256, parseAbi, stringToHex } from 'viem';
import { sepolia } from 'viem/chains';
import { LocalPrivateKeyChainSigner } from '../../modules/blockchain/infrastructure/local-private-key-chain-signer.js';
import { createViemRpcTransport } from '../../platform/blockchain/viem-rpc-transport.js';
import { databaseCliLogger as logger, requiredEnvironment, withDatabase } from '../../platform/database/database-cli.js';
import {
  DEMO_NAMESPACE, EXPIRED_SEED_REASON, SEPOLIA_CHAIN_ID, insertSeedIssue, planSeedLicense,
  prepareSeedIssue, readSeedLicenses, seedIssueRegistry,
} from '../../platform/database/seed-license-issuance.js';
import { errorDiagnostics } from '../../platform/observability/error-diagnostics.js';

const CHECKPOINT_FIXTURES = `
  FROM chain_indexer_checkpoints c CROSS JOIN generate_series(1,10) AS seed(i)
  WHERE c.network='demo-indexer-' || lpad(seed.i::text, 2, '0') AND c.chain_id=11155111
    AND c.contract_address='0x' || substr(md5($1 || ':checkpoint-contract-a:' || seed.i) ||
                                         md5($1 || ':checkpoint-contract-b:' || seed.i),1,40)
    AND c.next_block=1200+seed.i AND c.last_scanned_block=1199+seed.i
    AND c.last_scanned_block_hash='0x' || encode(digest($1 || ':checkpoint-block:' || seed.i,'sha256'),'hex')
    AND c.locked_by IS NULL AND c.locked_at IS NULL AND c.created_at=c.updated_at`;
const ACCESS_CONTROL_ABI = parseAbi(['function hasRole(bytes32 role, address account) view returns (bool)']);

/** Dọn dữ liệu fixture cũ liên quan đến lệnh và sự kiện phát hành. */
async function removeLegacyFixtures(database: Client, commandIds: string[], eventIds: string[]) {
  const guards = await database.query<{ ready: boolean }>(
    `SELECT count(*)=2 AS ready FROM pg_trigger
     WHERE (tgrelid,tgname) IN (('public.chain_events'::regclass,'chain_events_no_delete'),
                               ('public.chain_commands'::regclass,'chain_commands_no_delete'))
       AND tgenabled='O' AND tgtype=10 AND NOT tgisinternal
       AND tgfoid='public.reject_durable_evidence_removal()'::regprocedure`,
  );
  if (guards.rows[0]?.ready !== true) throw new Error('SEED_DELETE_GUARDS_MISMATCH');
  // The caller holds exclusive table locks and has checked the full fixture
  // fingerprints. FK/other triggers remain active and DDL rolls back on error.
  await database.query('ALTER TABLE public.chain_events DISABLE TRIGGER chain_events_no_delete');
  await database.query('ALTER TABLE public.chain_commands DISABLE TRIGGER chain_commands_no_delete');
  const events = await database.query(
    `DELETE FROM chain_events WHERE id=ANY($1::uuid[]) AND chain_command_id=ANY($2::uuid[])
       AND finality_status='PENDING' AND payload->>'seedNamespace'=$3`,
    [eventIds, commandIds, DEMO_NAMESPACE],
  );
  const commands = await database.query(
    `DELETE FROM chain_commands WHERE id=ANY($1::uuid[]) AND status='DEAD_LETTER'
       AND payload->>'seedNamespace'=$2`, [commandIds, DEMO_NAMESPACE],
  );
  if (events.rowCount !== eventIds.length || commands.rowCount !== commandIds.length) {
    throw new Error('SEED_FIXTURE_DELETE_COUNT_MISMATCH');
  }
  await database.query('SET CONSTRAINTS ALL IMMEDIATE');
  await database.query('ALTER TABLE public.chain_events ENABLE TRIGGER chain_events_no_delete');
  await database.query('ALTER TABLE public.chain_commands ENABLE TRIGGER chain_commands_no_delete');
  await database.query('SET CONSTRAINTS ALL DEFERRED');
}

/** Đánh giá lại license seed và chỉ lưu kết quả khi có cờ áp dụng. */
async function run(apply: boolean) {
  const chain = seedIssueRegistry();
  const signer = new LocalPrivateKeyChainSigner(requiredEnvironment('EVM_RELAYER_PRIVATE_KEY'));
  const relayer = await signer.publicAddress();
  const rpc = createPublicClient({ chain: sepolia, transport: createViemRpcTransport(
    requiredEnvironment('EVM_RPC_HTTP_URL'), process.env.EVM_RPC_FALLBACK_HTTP_URL?.trim() || undefined,
  ) });
  await withDatabase(async (database) => {
    await database.query('BEGIN');
    try {
      await database.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s'; SET LOCAL search_path=public");
      await database.query("SELECT pg_advisory_xact_lock(hashtext('emukey-schema-maintenance'))");
      if (await rpc.getChainId() !== SEPOLIA_CHAIN_ID) throw new Error('SEED_ISSUE_RPC_CHAIN_MISMATCH');
      const head = await rpc.getBlock({ blockTag: 'latest' });
      const now = new Date(Math.max(Date.now(), Number(head.timestamp) * 1_000));
      const plan = (await readSeedLicenses(database)).map((license) => {
        const action = planSeedLicense(license, now);
        logger.info({ event: 'database.seed-license-reissue-plan', mode: apply ? 'apply' : 'dry-run',
          license: license.publicLicenseId, commandId: license.commandId, expiresAt: license.expiresAt, action });
        return { license, action };
      });
      const changes = plan.flatMap(({ license, action }) =>
        action === 'QUEUE_ISSUE' || action === 'ABANDON_EXPIRED' ? [{ ...prepareSeedIssue(license, chain), action }] : [],
      );
      const queue = changes.filter(({ action }) => action === 'QUEUE_ISSUE');
      const { rows: checkpoints } = await database.query<{ network: string }>(
        `SELECT c.network ${CHECKPOINT_FIXTURES} ORDER BY c.network`, [DEMO_NAMESPACE],
      );
      const balance = await rpc.getBalance({ address: relayer, blockTag: 'pending' });
      let gasLimit = 0n;
      let budget = 0n;
      if (queue.length) {
        const role = keccak256(stringToHex('RELAYER_ROLE'));
        for (const address of new Set(queue.map(({ to }) => to))) {
          const allowed = await rpc.readContract({ address, abi: ACCESS_CONTROL_ABI,
            functionName: 'hasRole', args: [role, relayer] });
          if (allowed !== true) throw new Error('SEED_ISSUE_RELAYER_ROLE_REQUIRED');
        }
        const fees = await rpc.estimateFeesPerGas();
        for (const { data, to, license } of queue) {
          try {
            const gas = await rpc.estimateGas({ account: relayer, data, to });
            gasLimit += (gas * 120n) / 100n; // Same buffer as the normal relayer.
          } catch {
            logger.error({ event: 'database.seed-license-estimate-failed', license: license.publicLicenseId });
            throw new Error('SEED_ISSUE_GAS_ESTIMATE_FAILED');
          }
        }
        budget = gasLimit * fees.maxFeePerGas;
      }
      logger.info({ event: 'database.seed-license-reissue-budget', total: plan.length, queue: queue.length,
        abandonExpired: changes.length - queue.length, skipped: plan.length - changes.length,
        checkpointFixtures: checkpoints.map(({ network }) => network), gasLimit: String(gasLimit),
        feeBudgetEth: formatEther(budget), pendingBalanceEth: formatEther(balance), funded: balance >= budget });
      if (apply && balance < budget) throw new Error('SEED_ISSUE_RELAYER_INSUFFICIENT_FUNDS');

      if (changes.length) {
        await database.query('LOCK TABLE public.chain_commands, public.chain_events IN ACCESS EXCLUSIVE MODE');
        const current = await readSeedLicenses(database, true);
        // Abort instead of applying stale inputs if a license changed during RPC estimates.
        if (JSON.stringify(current) !== JSON.stringify(plan.map(({ license }) => license))) {
          throw new Error('SEED_ISSUE_PLAN_CHANGED');
        }
        const refreshedTime = new Date(Math.max(Date.now(), now.getTime()));
        if (changes.some(({ license, action }) => planSeedLicense(license, refreshedTime) !== action)) {
          throw new Error('SEED_ISSUE_PLAN_EXPIRED');
        }
        await removeLegacyFixtures(database, changes.map(({ license }) => license.commandId), changes.map(({ license }) => license.eventId));
        for (const change of changes) {
          await insertSeedIssue(database, change);
          if (change.action === 'ABANDON_EXPIRED') {
            await database.query(
              `UPDATE chain_commands SET status='ABANDONED', resolution_reason=$2,
                 resolution_evidence_type='PRE_SUBMISSION_ABORT',
                 resolution_evidence=jsonb_build_object('reasonCode',$2::text,'seedNamespace',$3::text,
                   'checkedAt', to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')),
                 updated_at=statement_timestamp() WHERE id=$1`,
              [change.license.commandId, EXPIRED_SEED_REASON, DEMO_NAMESPACE],
            );
            await database.query('UPDATE licenses SET status_reason=$2 WHERE id=$1', [change.license.licenseId, EXPIRED_SEED_REASON]);
          }
        }
      }
      if (apply && checkpoints.length) {
        const deleted = await database.query(
          `DELETE FROM chain_indexer_checkpoints WHERE (network,chain_id,contract_address) IN (
             SELECT c.network,c.chain_id,c.contract_address ${CHECKPOINT_FIXTURES}
           ) AND network=ANY($2::text[]) AND locked_by IS NULL AND created_at=updated_at`,
          [DEMO_NAMESPACE, checkpoints.map(({ network }) => network)],
        );
        if (deleted.rowCount !== checkpoints.length) throw new Error('SEED_CHECKPOINT_PLAN_CHANGED');
      }
      await database.query('SET CONSTRAINTS ALL IMMEDIATE');
      // Chỉ ghi kết quả khi người vận hành yêu cầu áp dụng rõ ràng.
      await database.query(apply ? 'COMMIT' : 'ROLLBACK');
      logger.info({ event: 'database.seed-license-reissue', status: apply ? 'COMMITTED' : 'REHEARSAL_ROLLED_BACK' });
    } catch (error) {
      await database.query('ROLLBACK');
      throw error;
    }
  });
}

try {
  const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false } } });
  await run(values.apply);
} catch (error) {
  logger.error({ event: 'database.seed-license-reissue-failed', ...errorDiagnostics(error) });
  process.exitCode = 1;
}
