// Đối chiếu schema PostgreSQL với các đối tượng mà backend yêu cầu.
import type { Client, QueryResultRow } from 'pg';
import {
  canonicalCatalogSql,
  matchesManagedIndex,
  readManagedIndexes,
  readPublicIndexes,
  RETIRED_INDEXES,
} from './database-cli.js';

const EXPECTED_TABLES = [
  'catalog_ai_embeddings',
  'chain_commands',
  'chain_events',
  'chain_indexer_checkpoints',
  'conversations',
  'knowledge_chunks',
  'knowledge_documents',
  'license_devices',
  'license_key_deliveries',
  'license_key_materials',
  'provider_integrations',
  'provider_license_deliveries',
  'licenses',
  'messages',
  'mobile_push_tokens',
  'notifications',
  'notification_deliveries',
  'orders',
  'payment_attempts',
  'payment_transactions',
  'plans',
  'products',
  'promotions',
  'provider_invitations',
  'users',
] as const;

const EXPECTED_EXTENSIONS = ['citext', 'pgcrypto', 'vector'] as const;

const PROMOTION_CONSTRAINTS = {
  fk_promotions_provider: 'FOREIGN KEY (provider_user_id, provider_role) REFERENCES users(id, role) ON DELETE RESTRICT',
  fk_promotions_product: 'FOREIGN KEY (product_id, provider_user_id) REFERENCES products(id, provider_user_id) ON DELETE RESTRICT',
  fk_promotions_plan: 'FOREIGN KEY (plan_id, product_id) REFERENCES plans(id, product_id) ON DELETE RESTRICT',
  fk_orders_promotion: 'FOREIGN KEY (promotion_id, provider_user_id) REFERENCES promotions(id, provider_user_id) ON DELETE RESTRICT',
  uq_promotions_id_provider: 'UNIQUE (id, provider_user_id)',
  ck_promotions_scope: 'CHECK (plan_id IS NULL OR product_id IS NOT NULL)',
  ck_promotions_period: 'CHECK (ends_at IS NULL OR ends_at > starts_at)',
  ck_orders_promotion_snapshot: 'CHECK (promotion_id IS NULL AND promotion_code_snapshot IS NULL AND discount_vnd = 0 AND (list_price_vnd_snapshot IS NULL OR list_price_vnd_snapshot = price_vnd_snapshot) OR promotion_id IS NOT NULL AND promotion_code_snapshot IS NOT NULL AND list_price_vnd_snapshot IS NOT NULL AND discount_vnd > 0 AND list_price_vnd_snapshot = (price_vnd_snapshot + discount_vnd))',
} as const;

const EXPECTED_CRITICAL_CONSTRAINTS = {
  ...PROMOTION_CONSTRAINTS,
  ck_chain_commands_verified_historical_nonce:
    'CHECK (verified_historical_nonce IS NULL OR relayer_address IS NOT NULL AND transaction_hash IS NOT NULL AND nonce IS NOT NULL AND verified_historical_nonce >= 0 AND verified_historical_nonce < nonce)',
  ck_license_devices_ref:
    "CHECK (octet_length(device_ref::text) >= 1 AND octet_length(device_ref::text) <= 128)",
  ck_license_devices_signer_address:
    "CHECK (device_signer_address::text ~ '^0x[0-9a-f]{40}$'::text)",
  ck_license_devices_status:
    "CHECK (status::text = ANY (ARRAY['ACTIVE'::character varying, 'REVOKED'::character varying]::text[]))",
  ck_licenses_pending_activation:
    "CHECK (pending_activation_commitment IS NULL AND pending_activation_key_version IS NULL AND pending_activation_command_id IS NULL OR status::text <> 'PENDING_ONCHAIN'::text AND pending_activation_commitment IS NOT NULL AND pending_activation_key_version = (activation_key_version + 1) AND pending_activation_command_id IS NOT NULL AND octet_length(pending_activation_commitment) = 32)",
  fk_conversations_customer:
    'FOREIGN KEY (customer_user_id, customer_role) REFERENCES users(id, role) ON DELETE RESTRICT',
  fk_chain_commands_issue_order_license:
    'FOREIGN KEY (license_id, provider_user_id, issue_order_id) REFERENCES licenses(id, provider_user_id, origin_order_id) ON DELETE RESTRICT',
  fk_chain_commands_order_provider:
    'FOREIGN KEY (order_id, provider_user_id) REFERENCES orders(id, provider_user_id) ON DELETE RESTRICT',
  fk_chain_commands_renewal_order_license:
    'FOREIGN KEY (renewal_order_id, provider_user_id, license_id, renewal_order_type) REFERENCES orders(id, provider_user_id, target_license_id, order_type) ON DELETE RESTRICT',
  fk_chain_events_command_subject:
    'FOREIGN KEY (chain_command_id, provider_user_id, license_id) REFERENCES chain_commands(id, provider_user_id, license_id) ON DELETE RESTRICT',
  fk_licenses_last_chain_event:
    'FOREIGN KEY (last_applied_chain_event_id, id) REFERENCES chain_events(confirmed_license_event_id, license_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED',
  fk_licenses_plan:
    'FOREIGN KEY (plan_id, product_id) REFERENCES plans(id, product_id) ON DELETE RESTRICT',
  fk_orders_plan:
    'FOREIGN KEY (plan_id, product_id) REFERENCES plans(id, product_id) ON DELETE RESTRICT',
  fk_orders_target_license:
    'FOREIGN KEY (target_license_id, provider_user_id, customer_user_id, product_id, plan_id, plan_commitment_snapshot) REFERENCES licenses(id, provider_user_id, customer_user_id, product_id, plan_id, plan_commitment) ON DELETE RESTRICT',
  fk_payment_transactions_attempt_order:
    'FOREIGN KEY (payment_attempt_id, order_id) REFERENCES payment_attempts(id, order_id) ON DELETE RESTRICT',
} as const;

const RETIREMENT_REPLACEMENTS = {
  uq_chain_commands_license_sequence: {
    tableName: 'chain_commands', definition: 'UNIQUE (license_id, license_command_sequence)',
  },
  uq_messages_sequence: {
    tableName: 'messages', definition: 'UNIQUE (conversation_id, server_sequence)',
  },
} as const;

export const LEGACY_RELAYER_NONCE_INDEX =
  "CREATE UNIQUE INDEX uq_chain_commands_relayer_nonce ON public.chain_commands USING btree (network, chain_id, lower((relayer_address)::text), nonce) WHERE ((relayer_address IS NOT NULL) AND (nonce IS NOT NULL) AND (NOT (((status)::text = ANY ((ARRAY['ABANDONED'::character varying, 'SUPERSEDED'::character varying])::text[])) AND ((resolution_evidence_type)::text = 'NONCE_RESERVATION_RELEASED'::text))))";

const PROMOTION_INDEXES = {
  ix_promotions_provider: 'CREATE INDEX ix_promotions_provider ON public.promotions USING btree (provider_user_id, created_at DESC, id DESC)',
  uq_promotions_provider_code: 'CREATE UNIQUE INDEX uq_promotions_provider_code ON public.promotions USING btree (provider_user_id, upper((code)::text))',
  ix_orders_promotion: 'CREATE INDEX ix_orders_promotion ON public.orders USING btree (promotion_id) WHERE (promotion_id IS NOT NULL)',
} as const;

const EXPECTED_CRITICAL_INDEXES = {
  ...PROMOTION_INDEXES,
  chain_indexer_checkpoints_pkey:
    'CREATE UNIQUE INDEX chain_indexer_checkpoints_pkey ON public.chain_indexer_checkpoints USING btree (network, chain_id, contract_address)',
  ix_chain_commands_retry:
    "CREATE INDEX ix_chain_commands_retry ON public.chain_commands USING btree (status, next_attempt_at, created_at) WHERE ((status)::text = ANY ((ARRAY['PENDING'::character varying, 'SUBMITTED_UNKNOWN'::character varying, 'RETRYABLE_FAILED'::character varying])::text[]))",
  ix_chain_events_finality:
    'CREATE INDEX ix_chain_events_finality ON public.chain_events USING btree (network, chain_id, contract_address, finality_status, block_number)',
  uq_chain_commands_tx_hash:
    'CREATE UNIQUE INDEX uq_chain_commands_tx_hash ON public.chain_commands USING btree (network, chain_id, lower((transaction_hash)::text)) WHERE (transaction_hash IS NOT NULL)',
  uq_chain_commands_relayer_nonce:
    LEGACY_RELAYER_NONCE_INDEX.replace('(nonce IS NOT NULL) AND', '(nonce IS NOT NULL) AND (verified_historical_nonce IS NULL) AND'),
  uq_chain_commands_one_forward_mutation:
    "CREATE UNIQUE INDEX uq_chain_commands_one_forward_mutation ON public.chain_commands USING btree (license_id) WHERE (((status)::text = ANY ((ARRAY['PENDING'::character varying, 'SUBMITTED'::character varying, 'RETRYABLE_FAILED'::character varying])::text[])) AND ((command_type)::text <> 'SYNC_DEVICE_COUNT'::text))",
  uq_chain_commands_current_issue_order:
    "CREATE UNIQUE INDEX uq_chain_commands_current_issue_order ON public.chain_commands USING btree (issue_order_id) WHERE ((issue_order_id IS NOT NULL) AND ((status)::text <> ALL ((ARRAY['ABANDONED'::character varying, 'SUPERSEDED'::character varying])::text[])))",
  uq_chain_commands_current_renewal_order:
    "CREATE UNIQUE INDEX uq_chain_commands_current_renewal_order ON public.chain_commands USING btree (renewal_order_id) WHERE ((renewal_order_id IS NOT NULL) AND ((status)::text <> ALL ((ARRAY['ABANDONED'::character varying, 'SUPERSEDED'::character varying])::text[])))",
  uq_knowledge_documents_one_current:
    'CREATE UNIQUE INDEX uq_knowledge_documents_one_current ON public.knowledge_documents USING btree (product_id, logical_document_key) WHERE is_current',
  uq_orders_one_open_renewal:
    "CREATE UNIQUE INDEX uq_orders_one_open_renewal ON public.orders USING btree (target_license_id) WHERE (((order_type)::text = 'RENEWAL'::text) AND ((order_status)::text = ANY ((ARRAY['WAITING_SERVICE_TERMS_ACCEPTANCE'::character varying, 'WAITING_PAYMENT'::character varying])::text[])))",
  uq_users_provider_chain_address:
    'CREATE UNIQUE INDEX uq_users_provider_chain_address ON public.users USING btree (lower((provider_chain_address)::text)) WHERE (provider_chain_address IS NOT NULL)',
  uq_users_provider_chain_namespace:
    'CREATE UNIQUE INDEX uq_users_provider_chain_namespace ON public.users USING btree (provider_chain_namespace) WHERE (provider_chain_namespace IS NOT NULL)',
} as const;

const PROMOTION_COLUMNS = {
  'orders.list_price_vnd_snapshot': { dataType: 'bigint', expression: null, isGenerated: 'NEVER', isNullable: 'YES' },
  'orders.discount_vnd': { dataType: 'bigint', expression: null, isGenerated: 'NEVER', isNullable: 'NO' },
  'orders.promotion_id': { dataType: 'uuid', expression: null, isGenerated: 'NEVER', isNullable: 'YES' },
  'orders.promotion_code_snapshot': { dataType: 'character varying', expression: null, isGenerated: 'NEVER', isNullable: 'YES' },
  'promotions.discount_value': { dataType: 'bigint', expression: null, isGenerated: 'NEVER', isNullable: 'NO' },
  'promotions.usage_limit': { dataType: 'integer', expression: null, isGenerated: 'NEVER', isNullable: 'YES' },
  'promotions.per_customer_limit': { dataType: 'integer', expression: null, isGenerated: 'NEVER', isNullable: 'YES' },
} as const;

export const PROMOTIONS_V1_MISSING = {
  missingTables: ['promotions'],
  missingCriticalColumns: Object.keys(PROMOTION_COLUMNS),
  missingCriticalConstraints: Object.keys(PROMOTION_CONSTRAINTS),
  missingCriticalIndexes: Object.keys(PROMOTION_INDEXES),
} as const;

const EXPECTED_CRITICAL_COLUMNS = {
  ...PROMOTION_COLUMNS,
  'orders.purchase_snapshot': { dataType: 'jsonb', expression: null, isGenerated: 'NEVER', isNullable: 'NO' },
  'license_key_deliveries.delivery_id': { dataType: 'uuid', expression: null, isGenerated: 'NEVER', isNullable: 'NO' },
  'license_key_deliveries.retry_until': { dataType: 'timestamp with time zone', expression: null, isGenerated: 'NEVER', isNullable: 'NO' },
  'payment_transactions.review_evidence': { dataType: 'jsonb', expression: null, isGenerated: 'NEVER', isNullable: 'NO' },
  'messages.citation_details': { dataType: 'jsonb', expression: null, isGenerated: 'NEVER', isNullable: 'NO' },
  'messages.ai_metadata': { dataType: 'jsonb', expression: null, isGenerated: 'NEVER', isNullable: 'NO' },
  'conversations.claim_expires_at': { dataType: 'timestamp with time zone', expression: null, isGenerated: 'NEVER', isNullable: 'YES' },
  'conversations.claim_version': { dataType: 'bigint', expression: null, isGenerated: 'NEVER', isNullable: 'NO' },
  'license_devices.display_name': { dataType: 'character varying', expression: null, isGenerated: 'NEVER', isNullable: 'YES' },
  'provider_invitations.token_hash': {
    dataType: 'bytea', expression: null, isGenerated: 'NEVER', isNullable: 'NO',
  },
  'provider_invitations.expires_at': {
    dataType: 'timestamp with time zone', expression: null, isGenerated: 'NEVER', isNullable: 'NO',
  },
  'provider_invitations.accepted_at': {
    dataType: 'timestamp with time zone', expression: null, isGenerated: 'NEVER', isNullable: 'YES',
  },
  'orders.service_terms_accepted_at': {
    dataType: 'timestamp with time zone',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'YES',
  },
  'orders.plan_commitment_snapshot': {
    dataType: 'bytea',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'NO',
  },
  'users.customer_type': {
    dataType: 'character varying',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'YES',
  },
  'orders.customer_user_id': {
    dataType: 'uuid',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'NO',
  },
  'licenses.customer_user_id': {
    dataType: 'uuid',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'NO',
  },
  'licenses.pending_activation_commitment': {
    dataType: 'bytea',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'YES',
  },
  'licenses.pending_activation_key_version': {
    dataType: 'integer',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'YES',
  },
  'licenses.pending_activation_command_id': {
    dataType: 'uuid',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'YES',
  },
  'license_devices.device_ref': {
    dataType: 'character varying',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'NO',
  },
  'license_devices.device_signer_address': {
    dataType: 'character varying',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'NO',
  },
  'licenses.active_device_count': {
    dataType: 'integer',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'NO',
  },
  'licenses.device_state_version': {
    dataType: 'bigint',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'NO',
  },
  'conversations.customer_user_id': {
    dataType: 'uuid',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'NO',
  },
  'chain_indexer_checkpoints.next_block': {
    dataType: 'bigint',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'NO',
  },
  'chain_commands.nonce': {
    dataType: 'bigint',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'YES',
  },
  'chain_commands.verified_historical_nonce': {
    dataType: 'bigint',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'YES',
  },
  'chain_commands.receipt_status': {
    dataType: 'character varying',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'YES',
  },
  'chain_commands.relayer_address': {
    dataType: 'character varying',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'YES',
  },
  'chain_commands.signed_transaction': {
    dataType: 'text',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'YES',
  },
  'chain_commands.issue_order_id': {
    dataType: 'uuid',
    expression:
      "CASE WHEN ((command_type)::text = 'ISSUE_LICENSE'::text) THEN order_id ELSE NULL::uuid END",
    isGenerated: 'ALWAYS',
    isNullable: 'YES',
  },
  'chain_commands.renewal_order_id': {
    dataType: 'uuid',
    expression:
      "CASE WHEN ((command_type)::text = 'RENEW_LICENSE'::text) THEN order_id ELSE NULL::uuid END",
    isGenerated: 'ALWAYS',
    isNullable: 'YES',
  },
  'chain_commands.renewal_order_type': {
    dataType: 'character varying',
    expression:
      "CASE WHEN ((command_type)::text = 'RENEW_LICENSE'::text) THEN 'RENEWAL'::text ELSE NULL::text END",
    isGenerated: 'ALWAYS',
    isNullable: 'YES',
  },
  'products.image_url': {
    dataType: 'text',
    expression: null,
    isGenerated: 'NEVER',
    isNullable: 'YES',
  },
} as const;

interface CountRow extends QueryResultRow {
  count: string;
}

interface NameRow extends QueryResultRow {
  name: string;
}

interface DefinitionRow extends NameRow {
  definition: string;
}

interface ColumnRow extends QueryResultRow {
  columnName: string;
  dataType: string;
  generationExpression: string | null;
  isGenerated: string;
  isNullable: string;
  tableName: string;
}

export interface BaselineDatabaseReport {
  constraints: number;
  extraTables: string[];
  foreignKeys: number;
  indexes: number;
  invalidIndexes: string[];
  matchesBaseline: boolean;
  missingCriticalColumns: string[];
  missingCriticalConstraints: string[];
  mismatchedCriticalConstraints: string[];
  missingCriticalIndexes: string[];
  mismatchedCriticalIndexes: string[];
  mismatchedCriticalColumns: string[];
  missingExtensions: string[];
  missingTables: string[];
  retiredIndexes: string[];
  tables: number;
}

async function count(database: Client, sql: string): Promise<number> {
  const result = await database.query<CountRow>(sql);
  return Number(result.rows[0]?.count ?? 0);
}

function normalizeDefinition(definition: string): string {
  return canonicalCatalogSql(definition).replace(/\s+/g, ' ').trim().toLowerCase();
}

function compareDefinitions(
  rows: DefinitionRow[],
  expected: Readonly<Record<string, string>>,
): { missing: string[]; mismatched: string[] } {
  const actual = new Map(rows.map((row) => [row.name, row.definition]));
  const missing = Object.keys(expected).filter((name) => !actual.has(name));
  const mismatched = Object.entries(expected)
    .filter(([name, definition]) => {
      const actualDefinition = actual.get(name);
      return (
        actualDefinition !== undefined &&
        normalizeDefinition(actualDefinition) !==
          normalizeDefinition(definition)
      );
    })
    .map(([name]) => name);
  return { missing, mismatched };
}

/** Kiểm tra các bảng nền trong catalog thực tế. */
export async function inspectBaselineTables(database: Client) {
  const tableResult = await database.query<NameRow>(
    `SELECT tablename AS name
     FROM pg_tables
     WHERE schemaname = 'public'
     ORDER BY tablename`,
  );
  const actualTables = tableResult.rows.map(({ name }) => name);
  const missingTables = EXPECTED_TABLES.filter(
    (table) => !actualTables.includes(table),
  );
  const extraTables = actualTables.filter(
    (table) =>
      !EXPECTED_TABLES.includes(table as (typeof EXPECTED_TABLES)[number]),
  );
  return { tables: actualTables.length, missingTables, extraTables };
}

/** Kiểm tra index thay thế cần có trước khi dọn index cũ. */
export async function inspectRetirementReplacements(database: Client) {
  const expected = Object.entries(RETIREMENT_REPLACEMENTS);
  const { rows } = await database.query<DefinitionRow & { tableName: string }>(`
    SELECT c.conname AS name, t.relname AS "tableName", pg_get_constraintdef(c.oid, true) AS definition
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_index i ON i.indexrelid = c.conindid AND i.indrelid = c.conrelid
    WHERE n.nspname = 'public' AND c.conname = ANY($1::text[])
      AND c.contype = 'u' AND c.convalidated AND i.indisunique
      AND i.indisvalid AND i.indisready AND i.indislive
  `, [expected.map(([name]) => name)]);
  return compareDefinitions(
    rows.filter(({ name, tableName }) => expected.some(([key, value]) => name === key && tableName === value.tableName)),
    Object.fromEntries(expected.map(([name, { definition }]) => [name, definition])),
  );
}

/** Tổng hợp sai khác giữa PostgreSQL hiện tại và schema nền kỳ vọng. */
export async function verifyBaselineDatabase(
  database: Client,
  { checkManagedIndexes = true, allowRetiredIndexes = false } = {},
): Promise<BaselineDatabaseReport> {
  const { tables, missingTables, extraTables } = await inspectBaselineTables(database);

  const extensionResult = await database.query<NameRow>(
    `SELECT extname AS name
     FROM pg_extension
     WHERE extname = ANY($1::text[])
     ORDER BY extname`,
    [[...EXPECTED_EXTENSIONS]],
  );
  const actualExtensions = extensionResult.rows.map(({ name }) => name);
  const missingExtensions = EXPECTED_EXTENSIONS.filter(
    (extension) => !actualExtensions.includes(extension),
  );

  const constraintResult = await database.query<DefinitionRow>(
    `SELECT c.conname AS name, pg_get_constraintdef(c.oid, true) AS definition
     FROM pg_constraint c
     JOIN pg_namespace n ON n.oid = c.connamespace
     WHERE n.nspname = 'public' AND c.conname = ANY($1::text[])
     ORDER BY c.conname`,
    [[...Object.keys(EXPECTED_CRITICAL_CONSTRAINTS)]],
  );
  const constraintDefinitions = compareDefinitions(
    constraintResult.rows,
    EXPECTED_CRITICAL_CONSTRAINTS,
  );
  const replacements = await inspectRetirementReplacements(database);
  constraintDefinitions.missing.push(...replacements.missing);
  constraintDefinitions.mismatched.push(...replacements.mismatched);

  const indexes = await readPublicIndexes(database);
  const indexDefinitions = compareDefinitions(
    [...indexes.values()],
    EXPECTED_CRITICAL_INDEXES,
  );
  const invalidIndexes = [...indexes.values()].filter((index) => !index.valid).map(({ name }) => name);
  const retiredIndexes = checkManagedIndexes
    ? Object.keys(RETIRED_INDEXES).filter((name) => indexes.has(name))
    : [];
  const allowedRetiredIndexes = new Set(
    Object.entries(RETIRED_INDEXES)
      .filter(([name, tableName]) => {
        const index = indexes.get(name);
        return allowRetiredIndexes && index?.tableName === tableName && !index.isUnique;
      })
      .map(([name]) => name),
  );
  if (checkManagedIndexes) {
    for (const managed of await readManagedIndexes()) {
      const index = indexes.get(managed.name);
      if (!index) indexDefinitions.missing.push(managed.name);
      else if (!matchesManagedIndex(index, managed)) indexDefinitions.mismatched.push(managed.name);
    }
  }

  const columnResult = await database.query<ColumnRow>(
    `SELECT
       table_name AS "tableName",
       column_name AS "columnName",
       data_type AS "dataType",
       is_nullable AS "isNullable",
       is_generated AS "isGenerated",
       generation_expression AS "generationExpression"
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name || '.' || column_name = ANY($1::text[])
     ORDER BY table_name, column_name`,
    [Object.keys(EXPECTED_CRITICAL_COLUMNS)],
  );
  const actualColumns = new Map(
    columnResult.rows.map((column) => [
      `${column.tableName}.${column.columnName}`,
      column,
    ]),
  );
  const missingCriticalColumns = Object.keys(EXPECTED_CRITICAL_COLUMNS).filter(
    (name) => !actualColumns.has(name),
  );
  const mismatchedCriticalColumns = Object.entries(EXPECTED_CRITICAL_COLUMNS)
    .filter(([name, expected]) => {
      const actual = actualColumns.get(name);
      return (
        actual !== undefined &&
        (actual.dataType !== expected.dataType ||
          actual.isNullable !== expected.isNullable ||
          actual.isGenerated !== expected.isGenerated ||
          normalizeDefinition(actual.generationExpression ?? '') !==
            normalizeDefinition(expected.expression ?? ''))
      );
    })
    .map(([name]) => name);

  const foreignKeys = await count(
    database,
    `SELECT COUNT(*)::text AS count
     FROM pg_constraint c
     JOIN pg_namespace n ON n.oid = c.connamespace
     WHERE n.nspname = 'public' AND c.contype = 'f'`,
  );
  const constraints = await count(
    database,
    `SELECT COUNT(*)::text AS count
     FROM pg_constraint c
     JOIN pg_namespace n ON n.oid = c.connamespace
     WHERE n.nspname = 'public' AND c.contype IN ('c', 'f', 'p', 'u')`,
  );

  return {
    constraints,
    extraTables,
    foreignKeys,
    indexes: indexes.size,
    invalidIndexes,
    matchesBaseline:
      missingTables.length === 0 &&
      extraTables.length === 0 &&
      missingExtensions.length === 0 &&
      missingCriticalColumns.length === 0 &&
      mismatchedCriticalColumns.length === 0 &&
      constraintDefinitions.missing.length === 0 &&
      constraintDefinitions.mismatched.length === 0 &&
      indexDefinitions.missing.length === 0 &&
      indexDefinitions.mismatched.length === 0 &&
      invalidIndexes.every((name) => allowedRetiredIndexes.has(name)) &&
      retiredIndexes.every((name) => allowedRetiredIndexes.has(name)),
    missingCriticalColumns,
    missingCriticalConstraints: constraintDefinitions.missing,
    mismatchedCriticalConstraints: constraintDefinitions.mismatched,
    missingCriticalIndexes: indexDefinitions.missing,
    mismatchedCriticalIndexes: indexDefinitions.mismatched,
    mismatchedCriticalColumns,
    missingExtensions: [...missingExtensions],
    missingTables: [...missingTables],
    retiredIndexes,
    tables,
  };
}

/** Xác minh điều kiện an toàn trước khi gỡ index cũ. */
export async function verifyBeforeIndexRetirement(database: Client): Promise<BaselineDatabaseReport> {
  const report = await verifyBaselineDatabase(database, { allowRetiredIndexes: true });
  if (!report.matchesBaseline) {
    throw new Error(`Database does not match baseline: ${JSON.stringify(report)}`);
  }
  return report;
}
