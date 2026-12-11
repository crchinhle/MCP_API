import { readDatabaseSql, readManagedIndexes, RETIRED_INDEXES, transactionBody } from '../../../../../EmuKey/backend/src/platform/database/database-cli.js';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { Client } from 'pg';
import { verify } from 'argon2';

import { LEGACY_RELAYER_NONCE_INDEX, verifyBaselineDatabase } from '../../../../../EmuKey/backend/src/platform/database/verify-baseline-database.js';
import { enqueueFreshDemoIssues } from '../../../../../EmuKey/backend/src/platform/database/seed-license-issuance.js';

const demoRegistry = { network: 'sepolia', chainId: 11155111, contractAddress: `0x${'42'.repeat(20)}` };
const demoRegistryEnv = {
  EVM_NETWORK: demoRegistry.network,
  EVM_CHAIN_ID: String(demoRegistry.chainId),
  EVM_CONTRACT_ADDRESS: demoRegistry.contractAddress,
  EVM_NAMESPACE_CONTRACT_ADDRESS: '',
};

describe('account-linked Customer PostgreSQL baseline', () => {
  let container: StartedPostgreSqlContainer;
  let database: Client;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('pgvector/pgvector:pg15')
      .withDatabase('EmuKey')
      .withUsername('emukey')
      .withPassword('test-password')
      .start();
    database = new Client({ connectionString: container.getConnectionUri() });
    await database.connect();
    await database.query(await readFile(resolve(process.cwd(), 'database/schema.sql'), 'utf8'));
  }, 120_000);

  afterAll(async () => {
    if (database) await database.end();
    if (container) await container.stop();
  });

  it('initializes the account-linked schema including durable provider invitations', async () => {
     const report = await verifyBaselineDatabase(database);
     expect(report).toMatchObject({
      extraTables: [],
      matchesBaseline: true,
      missingExtensions: [],
      missingTables: [],
      tables: 25,
    });
  });

  it('ships one SQL source for the final schema and demo seed', async () => {
    const files = await readdir(resolve(process.cwd(), 'database'), { recursive: true });
    expect(files.filter((name) => name.endsWith('.sql'))).toEqual(['schema.sql']);
  });

  it('serializes online builds, verifies before retirement, and repairs an invalid index', async () => {
    await database.query('CREATE DATABASE emukey_online_index_migration');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/emukey_online_index_migration';
    const isolated = new Client({ connectionString: url.toString() });
    const run = promisify(execFile);
    const apply = (...args: string[]) => run(process.execPath, ['dist/entrypoints/database/apply-indexes.js', ...args], {
      env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: url.toString() },
      timeout: 90_000,
    });
    const indexDefinitions = `SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' ORDER BY indexname`;

    try {
      await isolated.connect();
      await expect(apply()).rejects.toMatchObject({
        stderr: expect.stringContaining('Missing baseline tables'),
      });
      // Pin the revision so the fixture still exercises the upgrade after C6 lands.
      const { stdout: previousSchema } = await run('git', [
        'show', '936b3424881e4a264b3881694ba0ab1f54123379:EmuKey/backend/database/schema.sql',
      ], { cwd: new URL('../../../../../', import.meta.url) });
      await isolated.query(previousSchema);
      await run(process.execPath, ['dist/entrypoints/database/migrate.js', '--apply'], {
        env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: url.toString() },
      });
      const previousReport = await verifyBaselineDatabase(isolated);
      expect(previousReport.missingCriticalIndexes).toContain('ix_orders_customer_cursor');
      expect(previousReport.retiredIndexes).toEqual(
        expect.arrayContaining(['ix_chain_commands_causal_order', 'ix_messages_timeline']),
      );

      await isolated.query('ALTER TABLE messages DROP CONSTRAINT uq_messages_sequence');
      for (const args of [[], ['--retire']]) {
        await expect(apply(...args)).rejects.toMatchObject({
          stderr: expect.stringContaining('uq_messages_sequence'),
        });
      }
      expect(await verifyBaselineDatabase(isolated)).toMatchObject({
        missingCriticalIndexes: previousReport.missingCriticalIndexes,
        retiredIndexes: previousReport.retiredIndexes,
      });
      await isolated.query('ALTER TABLE messages ADD CONSTRAINT uq_messages_sequence UNIQUE (conversation_id, server_sequence)');
      await expect(apply('--retire')).rejects.toMatchObject({
        stderr: expect.stringContaining('Database does not match baseline'),
      });

      // Hold up the first build until the second process is retrying the maintenance lock.
      const waitForSession = (condition: string) => expect.poll(async () => {
        const { rows } = await database.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE datname = 'emukey_online_index_migration'
             AND application_name = 'emukey-database-cli' AND ${condition}`,
        );
        return rows.length;
      }, { timeout: 10_000 }).toBeGreaterThan(0);
      await isolated.query('BEGIN; LOCK TABLE public.notification_deliveries IN ROW EXCLUSIVE MODE');
      const runs = [Promise.allSettled([apply()])];
      try {
        await waitForSession("wait_event_type = 'Lock' AND query LIKE 'CREATE INDEX CONCURRENTLY%ix_notification_deliveries_push_token%'");
        runs.push(Promise.allSettled([apply()]));
        await waitForSession("state = 'idle' AND query LIKE 'SELECT pg_try_advisory_lock%'");
      } finally {
        await isolated.query('ROLLBACK');
        await Promise.all(runs);
      }
      const results = (await Promise.all(runs)).flat();
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
      }
      expect(results[0]).toMatchObject({
        value: { stdout: expect.stringContaining('"action":"create"') },
      });
      expect(results[1]).toMatchObject({
        value: { stdout: expect.stringContaining('"action":"skip-valid"') },
      });

      const stagedReport = await verifyBaselineDatabase(isolated, { allowRetiredIndexes: true });
      expect(stagedReport).toMatchObject({
        matchesBaseline: true, retiredIndexes: previousReport.retiredIndexes, invalidIndexes: [],
      });
      expect(await verifyBaselineDatabase(isolated)).toMatchObject({ matchesBaseline: false });
      expect((await apply('--retire')).stdout).toContain('"action":"drop-retired"');
      expect((await apply('--retire')).stdout).not.toContain('"action":"drop-retired"');
      const freshReport = await verifyBaselineDatabase(database);
      expect(freshReport.indexes).toBe(previousReport.indexes + 42);
      expect(await verifyBaselineDatabase(isolated)).toMatchObject({
        matchesBaseline: true, indexes: freshReport.indexes, invalidIndexes: [],
      });
      expect((await isolated.query(indexDefinitions)).rows).toEqual((await database.query(indexDefinitions)).rows);

      const indexOid = async () => (await isolated.query<{ oid: string }>(
        "SELECT 'public.ix_orders_customer_cursor'::regclass::oid::text AS oid",
      )).rows[0].oid;
      const originalOid = await indexOid();
      const { stdout: secondRun } = await apply();
      expect(secondRun).toContain('"action":"skip-valid"');
      expect(secondRun).not.toMatch(/"action":"(?:create|drop-invalid|drop-retired)"/);
      expect(await indexOid()).toBe(originalOid);

      // Inject the catalog state left by an interrupted build in this disposable database.
      await isolated.query(`UPDATE pg_index SET indisvalid = false
        WHERE indexrelid = 'public.ix_orders_customer_cursor'::regclass`);
      expect(await verifyBaselineDatabase(isolated)).toMatchObject({
        matchesBaseline: false, invalidIndexes: ['ix_orders_customer_cursor'],
      });
      const { stdout: repairRun } = await apply();
      expect(repairRun).toContain('"action":"drop-invalid"');
      expect(await indexOid()).not.toBe(originalOid);
      expect(await verifyBaselineDatabase(isolated)).toMatchObject({ matchesBaseline: true, invalidIndexes: [] });
      expect((await isolated.query(indexDefinitions)).rows).toEqual((await database.query(indexDefinitions)).rows);

      for (const wrongDefinition of [
        'ON public.products (name DESC, id) WHERE status = \'PUBLISHED\'',
        'ON public.products (name, id) WHERE status = \'published\'',
      ]) {
        await isolated.query(`DROP INDEX public.ix_products_public_name_cursor;
          CREATE INDEX ix_products_public_name_cursor ${wrongDefinition}`);
        await isolated.query('BEGIN READ ONLY');
        try {
          expect(await verifyBaselineDatabase(isolated)).toMatchObject({
            matchesBaseline: false, mismatchedCriticalIndexes: ['ix_products_public_name_cursor'],
          });
        } finally {
          await isolated.query('ROLLBACK');
        }
        await expect(apply()).rejects.toMatchObject({
          stderr: expect.stringContaining('Definition mismatch for public.ix_products_public_name_cursor'),
        });
      }
    } finally {
      await isolated.end();
      await database.query('DROP DATABASE emukey_online_index_migration');
    }
  }, 120_000);

  it('rehearses and applies both nonce upgrades while preserving signed reservations', async () => {
    await database.query('CREATE DATABASE emukey_historical_nonce_migration');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/emukey_historical_nonce_migration';
    const isolated = new Client({ connectionString: url.toString() });
    await isolated.connect();
    const run = promisify(execFile);
    const entrypoint = resolve(process.cwd(), 'dist/entrypoints/database/migrate.js');
    const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: url.toString() };
    try {
      const schema = await readDatabaseSql({ demo: true });
      const legacySchema = schema.replace(
        /^    -- Release only after the immutability checks[^\r\n]*\r?\n[\s\S]*?^    END IF;\r?\n\r?\n/m, '',
      );
      expect(legacySchema).not.toBe(schema);
      await isolated.query(`BEGIN; SET LOCAL emukey.seed_environment='development'; ${transactionBody(legacySchema, 'schema.sql')}`);
      await enqueueFreshDemoIssues(isolated, demoRegistry);
      // Exercise preservation of a reserved transaction alongside pristine ISSUE commands.
      await isolated.query(`UPDATE chain_commands SET status='DEAD_LETTER', relayer_address=$1, nonce=68,
          signed_transaction='0x01', transaction_hash=$2
        WHERE id=(SELECT id FROM chain_commands ORDER BY id LIMIT 1)`,
      [`0x${'13'.repeat(20)}`, `0x${'7a'.repeat(32)}`]);
      await isolated.query(`UPDATE chain_commands SET status='DEAD_LETTER', relayer_address=$1, nonce=67
        WHERE id=(SELECT id FROM chain_commands ORDER BY id OFFSET 1 LIMIT 1)`, [`0x${'13'.repeat(20)}`]);
      await isolated.query('COMMIT');
      await isolated.query('ALTER TABLE chain_commands DROP COLUMN verified_historical_nonce');
      await isolated.query(LEGACY_RELAYER_NONCE_INDEX);
      const commands = () => isolated.query('SELECT id, nonce, relayer_address, status, transaction_hash FROM chain_commands ORDER BY id');
      const original = (await commands()).rows;
      expect(original).toHaveLength(30);
      expect(original[0]).toMatchObject({ nonce: '68', transaction_hash: `0x${'7a'.repeat(32)}` });
      expect(original[1]).toMatchObject({ nonce: '67', status: 'DEAD_LETTER', transaction_hash: null });
      expect((await run(process.execPath, [entrypoint], { env })).stdout).toContain('REHEARSAL_ROLLED_BACK');
      expect((await commands()).rows).toEqual(original);
      expect((await verifyBaselineDatabase(isolated)).missingCriticalColumns).toContain('chain_commands.verified_historical_nonce');
      const applied = await run(process.execPath, [entrypoint, '--apply'], { env });
      expect(applied.stdout).toContain('HISTORICAL_NONCE_SCHEMA_UPGRADED');
      expect(applied.stdout).toContain('UNSIGNED_NONCE_RELEASE_ENABLED');
      expect(applied.stdout).toContain('"releasedReservations":1');
      // Dropping the historical nonce column also removed an index that uses it.
      await run(process.execPath, ['dist/entrypoints/database/apply-indexes.js'], { env });
      expect(await verifyBaselineDatabase(isolated)).toMatchObject({ matchesBaseline: true });
      expect((await commands()).rows).toEqual(
        original.map((row, index) => index === 1 ? { ...row, nonce: null, relayer_address: null } : row),
      );
      expect((await run(process.execPath, [entrypoint, '--apply'], { env })).stdout).toContain('ALREADY_CURRENT');
    } finally {
      await isolated.end();
      await database.query('DROP DATABASE emukey_historical_nonce_migration');
    }
  });

  it('adds promotions to the pre-promotions baseline and preserves historical orders', async () => {
    await database.query('CREATE DATABASE emukey_promotions_migration');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/emukey_promotions_migration';
    const isolated = new Client({ connectionString: url.toString() });
    const run = promisify(execFile);
    const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: url.toString() };
    const migrate = (...args: string[]) => run(process.execPath, ['dist/entrypoints/database/migrate.js', ...args], { env });
    try {
      await isolated.connect();
      // Pin the old schema from EmuKey HEAD. The workspace revision also supports checkouts without nested Git.
      const previous = await run('git', ['show', '7a9810e531a8ad479dec9ac8d565d905f14b9ed0:backend/database/schema.sql'],
        { cwd: resolve(process.cwd(), '..') }).catch(() =>
        run('git', ['show', '936b3424881e4a264b3881694ba0ab1f54123379:EmuKey/backend/database/schema.sql'],
          { cwd: resolve(process.cwd(), '../..') }));
      await isolated.query(`BEGIN; SET LOCAL emukey.seed_demo = 'true'; SET LOCAL emukey.seed_environment = 'development';
        SET LOCAL emukey.seed_password_hash = '$argon2id$garbage'; ${transactionBody(previous.stdout, 'schema.sql')}`);
      await enqueueFreshDemoIssues(isolated, demoRegistry);
      await isolated.query('COMMIT');
      // Apply the independent online-index baseline to the historical schema fixture.
      for (const index of await readManagedIndexes()) await isolated.query(index.createConcurrently);
      for (const name of Object.keys(RETIRED_INDEXES)) await isolated.query(`DROP INDEX IF EXISTS public.${name}`);
      const original = (await isolated.query('SELECT to_jsonb(o) AS snapshot FROM orders o ORDER BY id')).rows;
      expect(original.length).toBeGreaterThan(0);
      expect((await migrate()).stdout).toContain('REHEARSAL_ROLLED_BACK');
      expect((await verifyBaselineDatabase(isolated)).missingTables).toEqual(['promotions']);
      await isolated.query('ALTER TABLE orders ADD COLUMN promotion_id UUID');
      await expect(migrate('--apply')).rejects.toMatchObject({ stderr: expect.stringContaining('MIGRATION_UNKNOWN_SCHEMA_DRIFT') });
      await isolated.query('ALTER TABLE orders DROP COLUMN promotion_id');
      expect((await migrate('--apply')).stdout).toContain('"migration":"promotions-v1"');
      expect(await verifyBaselineDatabase(isolated)).toMatchObject({ matchesBaseline: true, tables: 25 });
      expect((await isolated.query(`
        SELECT to_jsonb(o) - ARRAY['list_price_vnd_snapshot', 'discount_vnd', 'promotion_id', 'promotion_code_snapshot'] AS snapshot
        FROM orders o ORDER BY id`)).rows).toEqual(original);
      expect((await isolated.query(`SELECT count(*)::int AS count FROM orders
        WHERE list_price_vnd_snapshot IS NOT NULL OR discount_vnd <> 0 OR promotion_id IS NOT NULL OR promotion_code_snapshot IS NOT NULL`)).rows).toEqual([{ count: 0 }]);
      expect((await migrate('--apply')).stdout).toContain('ALREADY_CURRENT');
    } finally {
      await isolated.end();
      await database.query('DROP DATABASE emukey_promotions_migration');
    }
  });

  it('archives only recognized legacy metadata without losing rows and rehearses with rollback', async () => {
    await database.query('CREATE DATABASE emukey_metadata_migration');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/emukey_metadata_migration';
    const isolated = new Client({ connectionString: url.toString() });
    await isolated.connect();
    const run = promisify(execFile);
    const entrypoint = resolve(process.cwd(), 'dist/entrypoints/database/migrate.js');
    const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: url.toString() };
    try {
      await isolated.query(await readFile(resolve(process.cwd(), 'database/schema.sql'), 'utf8'));
      await isolated.query("CREATE TABLE schema_versions(version text PRIMARY KEY, evidence jsonb); INSERT INTO schema_versions VALUES ('historical', '{\"preserve\":true}')");
      const original = (await isolated.query('SELECT * FROM schema_versions')).rows;
      expect((await run(process.execPath, [entrypoint], { env })).stdout).toContain('REHEARSAL_ROLLED_BACK');
      expect((await isolated.query('SELECT * FROM public.schema_versions')).rows).toEqual(original);
      await isolated.query('CREATE TABLE unrelated_sentinel(id integer)');
      await expect(run(process.execPath, [entrypoint, '--apply'], { env })).rejects.toMatchObject({ stderr: expect.stringContaining('MIGRATION_UNKNOWN_SCHEMA_DRIFT') });
      expect((await isolated.query('SELECT * FROM public.schema_versions')).rows).toEqual(original);
      await isolated.query('DROP TABLE unrelated_sentinel');
      expect((await run(process.execPath, [entrypoint, '--apply'], { env })).stdout).toContain('LEGACY_METADATA_ARCHIVED');
      expect(await verifyBaselineDatabase(isolated)).toMatchObject({ matchesBaseline: true, tables: 25 });
      expect((await isolated.query('SELECT * FROM emukey_maintenance.schema_versions')).rows).toEqual(original);
      expect((await run(process.execPath, [entrypoint, '--apply'], { env })).stdout).toContain('ALREADY_CURRENT');
      await isolated.query('BEGIN; ALTER TABLE emukey_maintenance.schema_versions SET SCHEMA public; COMMIT;');
      expect((await isolated.query('SELECT * FROM public.schema_versions')).rows).toEqual(original);
      expect((await verifyBaselineDatabase(isolated)).extraTables).toEqual(['schema_versions']);
    } finally {
      await isolated.end();
      await database.query('DROP DATABASE emukey_metadata_migration');
    }
  });

  it('requires explicit consent before rebuilding and initializes without a version table', async () => {
    await database.query('CREATE DATABASE emukey_rebuild_cli_test');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/emukey_rebuild_cli_test';
    const isolated = new Client({ connectionString: url.toString() });
    await isolated.connect();
    const run = promisify(execFile);
    const entrypoint = resolve(process.cwd(), 'dist/entrypoints/database/initialize.js');
    const env = { ...process.env, NODE_ENV: 'development', DATABASE_URL: url.toString() };
    try {
      await run(process.execPath, [entrypoint], { env });
      expect(await verifyBaselineDatabase(isolated)).toMatchObject({ matchesBaseline: true, tables: 25 });
      expect((await isolated.query("SELECT to_regclass('public.schema_versions') AS name")).rows[0].name).toBeNull();
      await isolated.query('CREATE TABLE rebuild_sentinel (id integer); INSERT INTO rebuild_sentinel VALUES (1)');
      await expect(run(process.execPath, [entrypoint], { env })).rejects.toMatchObject({
        stderr: expect.stringContaining('Database is not empty'),
      });
      expect((await isolated.query('SELECT * FROM rebuild_sentinel')).rows).toEqual([{ id: 1 }]);
      await run(process.execPath, [entrypoint, '--allow-destructive'], { env });
      expect((await isolated.query("SELECT to_regclass('public.rebuild_sentinel') AS name")).rows[0].name).toBeNull();
      expect(await verifyBaselineDatabase(isolated)).toMatchObject({ matchesBaseline: true, tables: 25 });
    } finally {
      await isolated.end();
      await database.query('DROP DATABASE emukey_rebuild_cli_test');
    }
  });

  it('omits obsolete profile, lease and message receipt fields while retaining historical token estimates', async () => {
    const result = await database.query(`SELECT table_name || '.' || column_name AS field
      FROM information_schema.columns WHERE table_schema = 'public' AND
      (table_name, column_name) IN (('provider_invitations','display_name'),
      ('provider_invitations','organization_name'), ('chain_commands','lease_owner'),
      ('chain_commands','lease_expires_at'), ('messages','read_at'),
      ('plans','provider_user_id'), ('plans','provider_role'), ('plans','billing_cycle'),
      ('orders','billing_cycle_snapshot'), ('knowledge_documents','provider_user_id'))`);
    expect(result.rows).toEqual([]);
    expect((await database.query("SELECT data_type,is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='knowledge_chunks' AND column_name='token_count'")).rows).toEqual([{data_type:'integer',is_nullable:'YES'}]);
  });

  it('rejects dangling typed conversation context at the database boundary', async () => {
    await database.query('BEGIN');
    try {
      const user = await database.query(`INSERT INTO users(email,password_hash,display_name,role,status,customer_type,email_verified_at)
        VALUES ('context-fk@example.test','hash','Context','CUSTOMER','ACTIVE','INDIVIDUAL',now()) RETURNING id`);
      await expect(database.query(`INSERT INTO conversations(customer_user_id, product_id)
        VALUES ($1, 'ffffffff-ffff-4fff-8fff-ffffffffffff')`, [user.rows[0].id])).rejects.toMatchObject({ code: '23503' });
    } finally { await database.query('ROLLBACK'); }
  });

  it('seeds the SQL demo with ISSUE commands only in explicit development mode and can run twice', async () => {
    const seed = await readDatabaseSql({ demo: true, seedOnly: true });
    await expect(database.query(seed)).rejects.toThrow('development');
    await database.query('ROLLBACK');
    expect((await database.query('SELECT count(*)::int AS total FROM users')).rows[0].total).toBe(0);
    for (let run = 0; run < 2; run += 1) {
      await database.query('BEGIN');
      try {
        await database.query("SET LOCAL emukey.seed_environment='development'");
        // A caller's malformed hash must not overwrite the known demo login hash.
        await database.query("SET LOCAL emukey.seed_password_hash='$argon2id$garbage'");
        await database.query(transactionBody(seed, 'schema.sql'));
        await enqueueFreshDemoIssues(database, demoRegistry);
        await database.query('COMMIT');
      } catch (error) { await database.query('ROLLBACK'); throw error; }
    }
    const counts = (await database.query(`SELECT
      (SELECT count(*)::int FROM users) AS users,
      (SELECT count(*)::int FROM products) AS products,
      (SELECT count(*)::int FROM plans) AS plans,
      (SELECT count(*)::int FROM licenses) AS licenses,
      (SELECT count(*)::int FROM chain_commands c JOIN licenses l ON l.id=c.license_id
        WHERE c.command_type='ISSUE_LICENSE' AND c.status='PENDING' AND c.order_id=l.origin_order_id
          AND c.contract_address=$1 AND c.payload->>'activationCommitment'='0x'||encode(l.activation_commitment,'hex')
          AND c.nonce IS NULL AND c.transaction_hash IS NULL) AS pending_issues,
      (SELECT count(*)::int FROM chain_events) AS chain_events`, [demoRegistry.contractAddress])).rows[0];
    expect(counts).toEqual({ users: 30, products: 50, plans: 30, licenses: 30, pending_issues: 30, chain_events: 0 });
    const account = (await database.query("SELECT password_hash FROM users WHERE email='admin01@demo.emukey.local'")).rows[0];
    expect(await verify(account.password_hash, 'Emu@1234')).toBe(true);
    expect(await verifyBaselineDatabase(database)).toMatchObject({ matchesBaseline: true, tables: 25 });
  });

  it('recreates the final schema by default and removes old public objects without seeding', async () => {
    const sql = await readFile(resolve(process.cwd(), 'database/schema.sql'), 'utf8');
    await database.query('BEGIN');
    try {
      await database.query('CREATE TABLE obsolete_table (id integer); INSERT INTO obsolete_table VALUES (1)');
      await database.query(transactionBody(sql, 'schema.sql'));
      expect((await database.query("SELECT to_regclass('public.obsolete_table') AS name")).rows[0].name).toBeNull();
      expect((await database.query('SELECT count(*)::int AS total FROM users')).rows[0].total).toBe(0);
      expect(await verifyBaselineDatabase(database)).toMatchObject({ matchesBaseline: true, tables: 25 });
      await database.query(transactionBody(sql, 'schema.sql'));
      expect(await verifyBaselineDatabase(database)).toMatchObject({ matchesBaseline: true, tables: 25 });
    } finally { await database.query('ROLLBACK'); }
  });

  it('resets and verifies inside one reversible transaction', async () => {
    await database.query('BEGIN');
    try {
      await database.query("INSERT INTO users (email,password_hash,display_name,role,status) VALUES ('reset-check@example.test','hash','Reset check','SYSTEM_ADMIN','ACTIVE')");
      await database.query('SAVEPOINT before_reset');
      await database.query(transactionBody(await readDatabaseSql(), 'schema.sql'));
      expect((await database.query('SELECT count(*)::int AS total FROM users')).rows[0].total).toBe(0);
      expect(await verifyBaselineDatabase(database)).toMatchObject({ matchesBaseline: true, tables: 25 });
      await database.query('ROLLBACK TO SAVEPOINT before_reset');
      expect((await database.query("SELECT count(*)::int AS total FROM users WHERE email='reset-check@example.test'")).rows[0].total).toBe(1);
    } finally { await database.query('ROLLBACK'); }
  });

  it('keeps independent objects in other schemas and disables inherited demo settings in the CLI', async () => {
    await database.query('BEGIN');
    try {
      await database.query('CREATE SCHEMA independent; CREATE TABLE independent.keep_me (id integer); INSERT INTO independent.keep_me VALUES (1)');
      await database.query("SET LOCAL emukey.seed_demo='true'");
      await database.query(transactionBody(await readDatabaseSql(), 'schema.sql'));
      expect((await database.query('SELECT id FROM independent.keep_me')).rows).toEqual([{ id: 1 }]);
      expect((await database.query('SELECT count(*)::int AS total FROM users')).rows[0].total).toBe(0);
    } finally { await database.query('ROLLBACK'); }
  });

  it('initializes and seeds atomically, restoring old data when demo seed fails', async () => {
    await database.query('CREATE DATABASE emukey_demo_initialize_test');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/emukey_demo_initialize_test';
    const fresh = new Client({ connectionString: url.toString() });
    await fresh.connect();
    const initialize = (contractAddress: string) => promisify(execFile)(process.execPath, [
      resolve(process.cwd(), 'dist/entrypoints/database/initialize.js'), '--demo', '--allow-destructive',
    ], { env: { ...process.env, ...demoRegistryEnv, EVM_CONTRACT_ADDRESS: contractAddress,
      NODE_ENV: 'development', DATABASE_URL: url.toString() } });
    try {
      await fresh.query('CREATE TABLE old_data (id integer PRIMARY KEY); INSERT INTO old_data VALUES (1)');
      await expect(initialize(`0x${'0'.repeat(40)}`)).rejects.toMatchObject({
        stderr: expect.stringContaining('SEED_ISSUE_INVALID_REGISTRY'),
      });
      expect((await fresh.query('SELECT id FROM old_data')).rows).toEqual([{ id: 1 }]);
      await initialize(demoRegistry.contractAddress);
      expect((await fresh.query("SELECT to_regclass('public.old_data') AS name")).rows[0].name).toBeNull();
      expect((await fresh.query('SELECT count(*)::int AS total FROM products')).rows[0].total).toBe(50);
      expect((await fresh.query('SELECT count(*)::int AS total FROM chain_commands')).rows[0].total).toBe(30);
      expect(await verifyBaselineDatabase(fresh)).toMatchObject({ matchesBaseline: true, tables: 25 });
    } finally {
      await fresh.end();
      await database.query('DROP DATABASE emukey_demo_initialize_test');
    }
  });

  it('has no user audit table', async () => {
    expect((await database.query("SELECT to_regclass('public.audit_logs') AS name")).rows).toEqual([{ name: null }]);
  });

  it('owns orders and licenses through customer accounts without controller keys', async () => {
    const result = await database.query<{ name: string }>(
      `SELECT table_name || '.' || column_name AS name
       FROM information_schema.columns
       WHERE table_schema='public'
         AND column_name='customer_user_id'
         AND table_name IN ('orders','licenses','conversations')
       ORDER BY name`,
    );
    expect(result.rows.map(({ name }) => name)).toEqual([
      'conversations.customer_user_id',
      'licenses.customer_user_id',
      'orders.customer_user_id',
    ]);
    const controllerTables = await database.query(
      "SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='customer_controllers'",
    );
    expect(controllerTables.rows).toEqual([]);
  });

  it('does not retain the removed order access-token column', async () => {
    const result = await database.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='orders' AND column_name='access_token_hash'",
    );
    expect(result.rows).toEqual([]);
  });

  it('seeds guides and accounts twice against the reduced schema without duplicating rows', async () => {
    await database.query('CREATE DATABASE emukey_demo_fixture_test');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/emukey_demo_fixture_test';
    const fixture = new Client({ connectionString: url.toString() });
    const seedPath = resolve(process.cwd(), '../../tooling/emukey/fixtures/seed-demo-data.mjs');
    const runSeed = async () => {
      const { stdout } = await promisify(execFile)(process.execPath, [seedPath, '--yes', '--skip-image-check'], {
        env: { ...process.env, ...demoRegistryEnv, NODE_ENV: 'development', DATABASE_URL: url.toString() },
      });
      return (JSON.parse(stdout) as { seededRows: Record<string, number> }).seededRows;
    };
    try {
      await fixture.connect();
      await fixture.query(await readDatabaseSql());
      const first = await runSeed();
      expect(first).toMatchObject({ chain_commands: 30, users: 30, knowledge_documents: 30, knowledge_chunks: 30, messages: 30 });
      const extraMessage = (await fixture.query(`
        INSERT INTO messages (conversation_id, sender_user_id, sender_type, client_message_id, server_sequence, content)
        SELECT conversation_id, sender_user_id, sender_type, gen_random_uuid(), 2, 'User-added message survives reseeding'
        FROM messages ORDER BY id LIMIT 1 RETURNING id
      `)).rows[0] as { id: string };
      expect(await runSeed()).toEqual(first);
      expect((await fixture.query('SELECT content FROM messages WHERE id = $1', [extraMessage.id])).rows)
        .toEqual([{ content: 'User-added message survives reseeding' }]);
    } finally {
      await fixture.end();
      await database.query('DROP DATABASE emukey_demo_fixture_test');
    }
  });

  it('keeps unused fields absent and provisions the required catalog vector extension', async () => {
    const removed = await database.query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND (
         (table_name = 'users' AND column_name IN ('representative_name', 'tax_code')) OR
         (table_name = 'knowledge_chunks' AND column_name IN ('embedding', 'embedding_model', 'embedding_dimension', 'source_metadata')) OR
         (table_name = 'messages' AND column_name = 'model_name') OR
         (table_name = 'audit_logs' AND column_name = 'actor_email_snapshot')
       )`,
    );
    expect(removed.rows).toEqual([]);
    expect((await database.query("SELECT 1 FROM pg_extension WHERE extname = 'vector'")).rows).toHaveLength(1);
    expect((await database.query("SELECT to_regclass('public.catalog_ai_embeddings') IS NOT NULL AS present")).rows[0].present).toBe(true);
  });

  it('requires normalized EVM provider addresses and keeps them unique', async () => {
    await database.query('BEGIN');
    try {
      await database.query(
        `INSERT INTO users
          (id, email, password_hash, display_name, role, status,
           organization_name, provider_chain_address, provider_chain_namespace)
         VALUES
          ('00000000-0000-4000-8000-000000000091', 'provider.case-a@example.test',
           'hash', 'Provider Case A', 'PROVIDER_ADMIN', 'ACTIVE',
          'Provider Case A', '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd', 'provider-case-a')`,
      );

      await database.query('SAVEPOINT invalid_provider_address');
      await expect(
        database.query(
          `INSERT INTO users
            (id, email, password_hash, display_name, role, status,
             organization_name, provider_chain_address, provider_chain_namespace)
           VALUES
            ('00000000-0000-4000-8000-000000000092', 'provider.case-b@example.test',
             'hash', 'Provider Case B', 'PROVIDER_ADMIN', 'ACTIVE',
             'Provider Case B', '0xABCDEFABCDEFABCDEFABCDEFABCDEFABCDEFABCD', 'provider-case-b')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await database.query('ROLLBACK TO SAVEPOINT invalid_provider_address');

      await expect(
        database.query(
          `INSERT INTO users
            (id, email, password_hash, display_name, role, status,
             organization_name, provider_chain_address, provider_chain_namespace)
           VALUES
            ('00000000-0000-4000-8000-000000000093', 'provider.case-c@example.test',
             'hash', 'Provider Case C', 'PROVIDER_ADMIN', 'ACTIVE',
             'Provider Case C', '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd', 'provider-case-c')`,
        ),
      ).rejects.toMatchObject({ code: '23505' });
    } finally {
      await database.query('ROLLBACK');
    }
  });

  it('rejects a schema that omits pending activation-key rotation state', async () => {
    await database.query('BEGIN');
    try {
      await database.query(
        'ALTER TABLE licenses DROP CONSTRAINT ck_licenses_pending_activation',
      );
      await database.query(
        'ALTER TABLE licenses DROP COLUMN pending_activation_commitment, DROP COLUMN pending_activation_key_version, DROP COLUMN pending_activation_command_id CASCADE',
      );

      const report = await verifyBaselineDatabase(database);

      expect(report.matchesBaseline).toBe(false);
      expect(report.missingCriticalColumns).toEqual(
        expect.arrayContaining([
          'licenses.pending_activation_commitment',
          'licenses.pending_activation_key_version',
          'licenses.pending_activation_command_id',
        ]),
      );
      expect(report.missingCriticalConstraints).toContain(
        'ck_licenses_pending_activation',
      );
    } finally {
      await database.query('ROLLBACK');
    }
  });

  it('rejects a schema that drops device-shape or command-admission guards', async () => {
    await database.query('BEGIN');
    try {
      await database.query(
        'ALTER TABLE license_devices DROP CONSTRAINT ck_license_devices_ref, DROP CONSTRAINT ck_license_devices_signer_address',
      );
      await database.query(
        'DROP INDEX uq_orders_one_open_renewal, uq_chain_commands_one_forward_mutation, uq_chain_commands_current_issue_order, uq_chain_commands_current_renewal_order',
      );

      const report = await verifyBaselineDatabase(database);

      expect(report.matchesBaseline).toBe(false);
      expect(report.missingCriticalConstraints).toEqual(
        expect.arrayContaining([
          'ck_license_devices_ref',
          'ck_license_devices_signer_address',
        ]),
      );
      expect(report.missingCriticalIndexes).toEqual(
        expect.arrayContaining([
          'uq_orders_one_open_renewal',
          'uq_chain_commands_one_forward_mutation',
          'uq_chain_commands_current_issue_order',
          'uq_chain_commands_current_renewal_order',
        ]),
      );
    } finally {
      await database.query('ROLLBACK');
    }
  });

});
