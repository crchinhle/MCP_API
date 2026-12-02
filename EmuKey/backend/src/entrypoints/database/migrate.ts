import { parseArgs } from 'node:util';
import { canonicalCatalogSql, databaseCliLogger, readDatabaseSql, withDatabase } from '../../platform/database/database-cli.js';
import { LEGACY_RELAYER_NONCE_INDEX, verifyBaselineDatabase } from '../../platform/database/verify-baseline-database.js';

const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false } } });

// Each supported transition has explicit preconditions and verifies its target.
await withDatabase(async (database) => {
  await database.query('BEGIN');
  try {
    await database.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s'");
    await database.query("SELECT pg_advisory_xact_lock(hashtext('emukey-schema-maintenance'))");
    let before = await verifyBaselineDatabase(database);
    if (before.matchesBaseline) {
      await database.query('ROLLBACK');
      databaseCliLogger.info({ event: 'database.migration', status: 'ALREADY_CURRENT' });
      return;
    }
    const nonceIndex = 'uq_chain_commands_relayer_nonce';
    const nonceColumn = 'chain_commands.verified_historical_nonce';
    const nonceConstraint = 'ck_chain_commands_verified_historical_nonce';
    const needsNonceUpgrade =
      before.missingCriticalColumns.includes(nonceColumn) &&
      before.mismatchedCriticalIndexes.includes(nonceIndex);
    if (needsNonceUpgrade) {
      const unexpectedDrift = Object.entries(before).some(([name, value]) => {
        if (!Array.isArray(value) || value.length === 0) return false;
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
      const schema = await readDatabaseSql();
      const index = schema.match(/^CREATE UNIQUE INDEX uq_chain_commands_relayer_nonce\b[^;]+;/m)?.[0];
      const constraint = schema.match(/^ALTER TABLE chain_commands ADD CONSTRAINT ck_chain_commands_verified_historical_nonce\b[^;]+;/m)?.[0];
      if (!index || !constraint) throw new Error('MIGRATION_NONCE_DDL_MISSING');
      await database.query('SET LOCAL search_path=public');
      await database.query('ALTER TABLE public.chain_commands ADD COLUMN verified_historical_nonce BIGINT');
      await database.query(constraint);
      await database.query('DROP INDEX public.uq_chain_commands_relayer_nonce');
      await database.query(index);
      before = await verifyBaselineDatabase(database);
      if (before.matchesBaseline) {
        await database.query(values.apply ? 'COMMIT' : 'ROLLBACK');
        databaseCliLogger.info({ event: 'database.migration', migration: 'verified-historical-nonce',
          status: values.apply ? 'HISTORICAL_NONCE_SCHEMA_UPGRADED' : 'REHEARSAL_ROLLED_BACK' });
        return;
      }
    }
    const otherDrift = Object.entries(before).some(([name, value]) =>
      name !== 'extraTables' && Array.isArray(value) && value.length > 0);
    if (otherDrift || before.extraTables.length !== 1 || before.extraTables[0] !== 'schema_versions') {
      throw new Error('MIGRATION_UNKNOWN_SCHEMA_DRIFT: only legacy schema_versions metadata can be archived');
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
    const after = await verifyBaselineDatabase(database);
    if (!after.matchesBaseline) throw new Error('MIGRATION_TARGET_BASELINE_MISMATCH');
    await database.query(values.apply ? 'COMMIT' : 'ROLLBACK');
    databaseCliLogger.info({ event: 'database.migration', migration: 'archive-legacy-schema-versions',
      status: values.apply ? 'LEGACY_METADATA_ARCHIVED' : 'REHEARSAL_ROLLED_BACK',
      archivedRows: archived.rows[0]?.rows, businessTables: after.tables });
  } catch (error) {
    await database.query('ROLLBACK');
    throw error;
  }
});
