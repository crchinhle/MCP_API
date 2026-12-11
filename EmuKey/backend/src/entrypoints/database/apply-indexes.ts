// Quản lý việc áp dụng và gỡ index PostgreSQL trong phiên bảo trì.
import { setTimeout as delay } from 'node:timers/promises';
import type { Client } from 'pg';
import {
  databaseCliLogger,
  matchesManagedIndex,
  readManagedIndexes,
  readPublicIndexes,
  requiredEnvironment,
  RETIRED_INDEXES,
  withDatabase,
} from '../../platform/database/database-cli.js';
import {
  inspectBaselineTables,
  inspectRetirementReplacements,
  verifyBeforeIndexRetirement,
} from '../../platform/database/verify-baseline-database.js';

const maintenanceKey = "hashtext('emukey-schema-maintenance')";
const lockAttempts = 30;
const log = databaseCliLogger.child({ event: 'database.indexes' });

/** Chờ lấy khóa bảo trì cấp phiên trong số lần thử giới hạn. */
async function acquireMaintenanceLock(database: Client) {
  for (let attempt = 1; attempt <= lockAttempts; attempt++) {
    const { rows } = await database.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_lock(${maintenanceKey}) AS acquired`,
    );
    if (rows[0]?.acquired) return;
    if (attempt === lockAttempts) break;
    // Back off outside PostgreSQL so the waiting process releases its snapshot.
    log.info({ action: 'wait-for-maintenance-lock', attempt });
    await delay(Math.min(attempt * 200, 1_000));
  }
  throw new Error(`Could not acquire the schema maintenance lock after ${lockAttempts} attempts. Retry after the other maintenance session finishes.`);
}

/** Xác minh schema đáp ứng điều kiện trước khi thay đổi index. */
async function checkPrerequisites(database: Client) {
  const { missingTables } = await inspectBaselineTables(database);
  if (missingTables.length > 0) {
    throw new Error(`Missing baseline tables: ${missingTables.join(', ')}`);
  }
  const { missing, mismatched } = await inspectRetirementReplacements(database);
  if (missing.length > 0 || mismatched.length > 0) {
    throw new Error(`Missing or mismatched replacement unique constraints: ${[...missing, ...mismatched].join(', ')}`);
  }
}

/** Áp dụng các index được quản lý sau khi kiểm tra trạng thái hiện tại. */
async function applyIndexes(database: Client) {
  const managed = await readManagedIndexes();
  const existing = await readPublicIndexes(database);
  for (const expected of managed) {
    const index = existing.get(expected.name);
    if (index && !matchesManagedIndex(index, expected)) {
      throw new Error(`Definition mismatch for public.${expected.name}. Expected: ${expected.definition}. Found: ${index.definition}`);
    }
  }

  for (const { name, createConcurrently } of managed) {
    const index = existing.get(name);
    if (index?.valid) {
      log.info({ action: 'skip-valid', index: name });
      continue;
    }
    if (index) {
      log.info({ action: 'drop-invalid', index: name });
      await database.query(`DROP INDEX CONCURRENTLY IF EXISTS public.${name}`);
    }
    log.info({ action: 'create', index: name });
    await database.query(createConcurrently);
  }

  // CREATE INDEX IF NOT EXISTS can also skip a same-name relation that is not an index.
  const current = await readPublicIndexes(database);
  for (const expected of managed) {
    const index = current.get(expected.name);
    if (!index?.valid || !matchesManagedIndex(index, expected)) {
      throw new Error(`Expected a valid managed index at public.${expected.name}: ${expected.definition}`);
    }
  }
}

/** Gỡ index cũ sau khi xác minh các index thay thế. */
async function retireIndexes(database: Client) {
  await verifyBeforeIndexRetirement(database);
  const existing = await readPublicIndexes(database);
  const retired = Object.entries(RETIRED_INDEXES);
  for (const [name, tableName] of retired) {
    const index = existing.get(name);
    if (index && (index.tableName !== tableName || index.isUnique)) {
      throw new Error(`Unexpected index at public.${name}; expected a non-unique index on public.${tableName}`);
    }
  }
  for (const [name] of retired) {
    if (!existing.has(name)) {
      log.info({ action: 'skip-absent', index: name });
      continue;
    }
    log.info({ action: 'drop-retired', index: name });
    await database.query(`DROP INDEX CONCURRENTLY IF EXISTS public.${name}`);
  }
}

const args = process.argv.slice(2);
const retire = args.length === 1 && args[0] === '--retire';
// Khóa bảo trì gắn với phiên PostgreSQL nên cần giữ cùng kết nối qua các câu lệnh.
const sessionRequirement = 'DATABASE_URL must point to a direct PostgreSQL session connection. Transaction and statement pooling are unsupported.';
if (args.length && !retire) {
  throw new Error(`Usage: apply-indexes [--retire]. ${sessionRequirement}`);
}
const url = URL.parse(requiredEnvironment('DATABASE_URL'));
if (!url) throw new Error(`Invalid DATABASE_URL. ${sessionRequirement}`);
const poolMode = url.searchParams.get('pool_mode')?.toLowerCase();
if (/^(true|1|yes)$/i.test(url.searchParams.get('pgbouncer') ?? '') || poolMode === 'transaction' || poolMode === 'statement') {
  throw new Error(sessionRequirement);
}
if (url.port === '6432' || /pgbouncer|pooler/i.test(url.hostname)) {
  log.warn({ action: 'possible-pooler' }, sessionRequirement);
}

await withDatabase(async (database) => {
  await database.query("SET statement_timeout = '30s'");
  await database.query("SET lock_timeout = '5s'");
  await database.query('SET search_path = pg_catalog, public');
  await acquireMaintenanceLock(database);
  try {
    await checkPrerequisites(database);
    // Each concurrent DDL statement has a total budget covering scans and waits.
    await database.query("SET statement_timeout = '15min'");
    await database.query('SET lock_timeout = 0');
    if (retire) await retireIndexes(database);
    else await applyIndexes(database);
  } finally {
    await database.query(`SELECT pg_advisory_unlock(${maintenanceKey})`);
  }
});
