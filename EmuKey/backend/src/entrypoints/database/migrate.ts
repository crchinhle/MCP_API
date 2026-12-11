// Kiểm tra schema nền và áp dụng migration theo chế độ được chọn.
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { canonicalCatalogSql, databaseCliLogger, readDatabaseSql, withDatabase } from '../../platform/database/database-cli.js';
import { LEGACY_RELAYER_NONCE_INDEX, PROMOTIONS_V1_MISSING, verifyBaselineDatabase, type BaselineDatabaseReport } from '../../platform/database/verify-baseline-database.js';

const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false } } });
// The historical nonce upgrade can be a prerequisite for the separate online index migration.
const baselineOptions = { checkManagedIndexes: false };
const legacyChainCommandGuardHash = '15fa17e185c2c071250ae528fa507e0c14f83e23833ae10d810f48c62f002284';

/** Lọc các sai khác schema cần xử lý trước bước nâng cấp khuyến mãi. */
function driftBeforePromotions(report: BaselineDatabaseReport) {
  const missing = Object.entries(PROMOTIONS_V1_MISSING)
    .every(([key, names]) => names.every((name) => report[key as keyof typeof PROMOTIONS_V1_MISSING].includes(name)));
  return {
    needsPromotions: missing,
    drift: Object.entries(report).flatMap(([key, values]) => {
      if (!Array.isArray(values)) return [];
      const expected: readonly string[] = missing ? PROMOTIONS_V1_MISSING[key as keyof typeof PROMOTIONS_V1_MISSING] ?? [] : [];
      const names = (values as string[]).filter((name) => !expected.includes(name));
      return names.length ? [[key, names] as const] : [];
    }),
  };
}

// Each supported transition has explicit preconditions and verifies its target.
await withDatabase(async (database) => {
  await database.query('BEGIN');
  try {
    await database.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s'");
    // Dùng chung khóa bảo trì với các lệnh schema khác để tránh cập nhật đồng thời.
    await database.query("SELECT pg_advisory_xact_lock(hashtext('emukey-schema-maintenance'))");
    let before = await verifyBaselineDatabase(database, baselineOptions);
    const schema = await readDatabaseSql();
    const guard = /^CREATE FUNCTION guard_chain_command_immutable_fields\(\)[\s\S]*?AS \$\$([\s\S]*?)\$\$;/m.exec(schema);
    if (!guard?.[1]) throw new Error('MIGRATION_CHAIN_COMMAND_GUARD_DDL_MISSING');
    const current = await database.query<{ prosrc: string }>(
      "SELECT prosrc FROM pg_proc WHERE oid=to_regprocedure('public.guard_chain_command_immutable_fields()')",
    );
    const guardBody = (body: string) => body.replaceAll('\r\n', '\n').trim();
    const installedGuard = guardBody(current.rows[0]?.prosrc ?? '');
    const needsNonceRelease = installedGuard !== guardBody(guard[1]);
    if (needsNonceRelease && createHash('sha256').update(installedGuard).digest('hex') !== legacyChainCommandGuardHash) {
      throw new Error('MIGRATION_UNEXPECTED_CHAIN_COMMAND_GUARD');
    }
    if (before.matchesBaseline && !needsNonceRelease) {
      await database.query('ROLLBACK');
      databaseCliLogger.info({ event: 'database.migration', status: 'ALREADY_CURRENT' });
      return;
    }
    const migrations: string[] = [];
    let archivedRows: string | undefined;
    const nonceIndex = 'uq_chain_commands_relayer_nonce';
    const nonceColumn = 'chain_commands.verified_historical_nonce';
    const nonceConstraint = 'ck_chain_commands_verified_historical_nonce';
    const needsNonceUpgrade =
      before.missingCriticalColumns.includes(nonceColumn) &&
      before.mismatchedCriticalIndexes.includes(nonceIndex);
    if (needsNonceUpgrade) {
      const unexpectedDrift = driftBeforePromotions(before).drift.some(([name, value]) => {
        return !(
          (name === 'missingCriticalColumns' && value.length === 1 && value[0] === nonceColumn) ||
          (name === 'missingCriticalConstraints' && value.length === 1 && value[0] === nonceConstraint) ||
          (name === 'mismatchedCriticalIndexes' && value.length === 1 && value[0] === nonceIndex) ||
          (name === 'extraTables' && value.length === 1 && value[0] === 'schema_versions')
        );
      });
      if (unexpectedDrift) throw new Error('MIGRATION_UNKNOWN_SCHEMA_DRIFT');
      await database.query('LOCK TABLE public.chain_commands IN ACCESS EXCLUSIVE MODE');
      const source = await database.query<{ definition: string }>(
        "SELECT pg_get_indexdef(to_regclass('public.uq_chain_commands_relayer_nonce')) AS definition",
      );
      if (canonicalCatalogSql(source.rows[0]?.definition ?? '') !== canonicalCatalogSql(LEGACY_RELAYER_NONCE_INDEX)) {
        throw new Error('MIGRATION_UNEXPECTED_RELAYER_NONCE_INDEX');
      }
      const index = schema.match(/^CREATE UNIQUE INDEX uq_chain_commands_relayer_nonce\b[^;]+;/m)?.[0];
      const constraint = schema.match(/^ALTER TABLE chain_commands ADD CONSTRAINT ck_chain_commands_verified_historical_nonce\b[^;]+;/m)?.[0];
      if (!index || !constraint) throw new Error('MIGRATION_NONCE_DDL_MISSING');
      await database.query('SET LOCAL search_path=public');
      await database.query('ALTER TABLE public.chain_commands ADD COLUMN verified_historical_nonce BIGINT');
      await database.query(constraint);
      await database.query('DROP INDEX public.uq_chain_commands_relayer_nonce');
      await database.query(index);
      migrations.push('verified-historical-nonce');
      before = await verifyBaselineDatabase(database, baselineOptions);
    }

    const { drift, needsPromotions } = driftBeforePromotions(before);
    if (drift.length) {
      if (drift.length !== 1 || before.extraTables.length !== 1 || before.extraTables[0] !== 'schema_versions') {
        throw new Error('MIGRATION_UNKNOWN_SCHEMA_DRIFT');
      }
      const target = await database.query<{ name: string | null }>("SELECT to_regclass('emukey_maintenance.schema_versions') AS name");
      if (target.rows[0]?.name) throw new Error('MIGRATION_ARCHIVE_TARGET_EXISTS');
      await database.query('LOCK TABLE public.schema_versions IN ACCESS EXCLUSIVE MODE');
      const source = await database.query<{ oid: string; rows: string }>("SELECT 'public.schema_versions'::regclass::oid::text AS oid, count(*)::text AS rows FROM public.schema_versions");
      await database.query('CREATE SCHEMA IF NOT EXISTS emukey_maintenance');
      await database.query('ALTER TABLE public.schema_versions SET SCHEMA emukey_maintenance');
      const archived = await database.query<{ oid: string; rows: string }>("SELECT 'emukey_maintenance.schema_versions'::regclass::oid::text AS oid, count(*)::text AS rows FROM emukey_maintenance.schema_versions");
      if (source.rows[0]?.oid !== archived.rows[0]?.oid || source.rows[0]?.rows !== archived.rows[0]?.rows) {
        throw new Error('MIGRATION_ARCHIVE_IDENTITY_MISMATCH');
      }
      archivedRows = archived.rows[0]?.rows;
      migrations.push('archive-legacy-schema-versions');
    }

    if (needsPromotions) {
      const sections = schema.split(/^-- emukey:promotions-v1:(?:begin|end)\r?$/m);
      if (sections.length !== 3 || !sections[1]?.trim()) throw new Error('MIGRATION_PROMOTIONS_DDL_MISSING');
      await database.query('SET LOCAL search_path=public');
      await database.query(sections[1]);
      migrations.push('promotions-v1');
    }
    let releasedReservations: number | null | undefined;
    if (needsNonceRelease) {
      await database.query('SET LOCAL search_path=public');
      await database.query('LOCK TABLE public.chain_commands IN SHARE ROW EXCLUSIVE MODE');
      await database.query(guard[0].replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION'));
      // Invoke the updated failure trigger for unsigned reservations left by older workers.
      const released = await database.query(`
        UPDATE public.chain_commands SET updated_at=now()
        WHERE status IN ('RETRYABLE_FAILED', 'DEAD_LETTER') AND locked_at IS NULL
          AND nonce IS NOT NULL AND signed_transaction IS NULL AND transaction_hash IS NULL
          AND verified_historical_nonce IS NULL AND submitted_at IS NULL`);
      releasedReservations = released.rowCount;
      migrations.push('unsigned-nonce-release');
    }
    const after = await verifyBaselineDatabase(database, baselineOptions);
    if (!after.matchesBaseline) throw new Error(`MIGRATION_TARGET_BASELINE_MISMATCH: ${JSON.stringify(after)}`);
    // Rollback ở chế độ kiểm tra để đánh giá migration mà không lưu thay đổi.
    await database.query(values.apply ? 'COMMIT' : 'ROLLBACK');
    const statuses: Record<string, string> = {
      'verified-historical-nonce': 'HISTORICAL_NONCE_SCHEMA_UPGRADED',
      'archive-legacy-schema-versions': 'LEGACY_METADATA_ARCHIVED',
      'promotions-v1': 'PROMOTIONS_SCHEMA_UPGRADED',
      'unsigned-nonce-release': 'UNSIGNED_NONCE_RELEASE_ENABLED',
    };
    for (const migration of migrations) {
      databaseCliLogger.info({ event: 'database.migration', migration,
        status: values.apply ? statuses[migration] : 'REHEARSAL_ROLLED_BACK',
        archivedRows, businessTables: after.tables,
        ...(migration === 'unsigned-nonce-release' ? { releasedReservations } : {}) });
    }
  } catch (error) {
    await database.query('ROLLBACK');
    throw error;
  }
});
