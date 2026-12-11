// Cung cấp tiện ích kết nối và đọc schema cho các lệnh quản trị PostgreSQL.
import pino from 'pino';
import { Client, type QueryResultRow } from 'pg';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export const databaseCliLogger = pino({ name: 'emukey-database' });

export const RETIRED_INDEXES = {
  ix_messages_timeline: 'messages',
  ix_chain_commands_causal_order: 'chain_commands',
} as const;

interface ManagedIndex {
  name: string;
  tableName: string;
  definition: string;
  createConcurrently: string;
}

// Render the online section's supported predicate forms as pg_get_indexdef
// does. Keep literals case-sensitive and reject new forms until covered here.
function catalogPredicate(predicate: string): string {
  const terms = predicate.split(/\s+AND\s+/).map((term) => {
    if (/^[a-z_]+$/.test(term)) return term;
    if (/^[a-z_]+ IS (?:NOT )?NULL$/.test(term)) return `(${term})`;

    const comparison = /^([a-z_]+) (=|<>|IS DISTINCT FROM) ('[A-Z_]+')$/.exec(term);
    if (comparison) {
      const [, column, operator, literal] = comparison;
      return `((${column})::text ${operator} ${literal}::text)`;
    }

    const list = /^([a-z_]+) IN \(('[A-Z_]+'(?:, '[A-Z_]+')+)\)$/.exec(term);
    if (list) {
      const elements = list[2]!.split(', ').map((literal) => `${literal}::text`).join(', ');
      const column = list[1];
      return `((${column})::text = ANY (ARRAY[${elements}]))`;
    }
    throw new Error(`Unsupported predicate in managed index: ${term}`);
  });
  return terms.length === 1 ? terms[0]! : `(${terms.join(' AND ')})`;
}

function catalogIndexDefinition(name: string, tableName: string, method: string, keys: string, predicate?: string): string {
  let catalogKeys: string;
  const jsonField = /^\(data\s*->>\s*('[A-Za-z]+')\)$/.exec(keys);
  if (/^[a-z_]+(?: (?:ASC|DESC))?(?:, [a-z_]+(?: (?:ASC|DESC))?)*$/.test(keys)) {
    catalogKeys = keys.replace(/ ASC\b/g, '');
  } else if (jsonField) {
    catalogKeys = `((data ->> ${jsonField[1]}::text))`;
  } else if (keys === "to_tsvector('simple', content)") {
    catalogKeys = "to_tsvector('simple'::regconfig, content)";
  } else {
    throw new Error(`Unsupported keys in managed index: ${name}`);
  }
  const where = predicate ? ` WHERE ${catalogPredicate(predicate)}` : '';
  return `CREATE INDEX ${name} ON public.${tableName} USING ${method} (${catalogKeys})${where}`;
}

/** Đọc định nghĩa index do dự án quản lý để đối chiếu với PostgreSQL. */
export async function readManagedIndexes(): Promise<ManagedIndex[]> {
  const schema = await readFile(resolve(process.cwd(), 'database', 'schema.sql'), 'utf8');
  const sections = schema.split(/^-- emukey:online-indexes:(?:begin|end)\r?$/m);
  const block = sections[1]?.trim();
  if (sections.length !== 3 || !block?.endsWith(';')) {
    throw new Error('Missing or malformed online index section in schema.sql');
  }

  const names = new Set<string>();
  return block.slice(0, -1).split(';').map((entry) => {
    const statement = entry.trim();
    const match = /^CREATE INDEX (ix_[a-z0-9_]+) ON public\.([a-z][a-z0-9_]*) (?:USING ([a-z]+) )?\((.+?)\)(?: WHERE (.+))?$/
      .exec(statement.replace(/\s+/g, ' '));
    const [, name, tableName, method = 'btree', keys, predicate] = match ?? [];
    if (!name || !tableName || !keys) throw new Error('Expected a plain public CREATE INDEX in the online index section');
    if (names.has(name) || Object.hasOwn(RETIRED_INDEXES, name)) {
      throw new Error(`Duplicate or retired online index: ${name}`);
    }
    names.add(name);
    return {
      name,
      tableName,
      definition: catalogIndexDefinition(name, tableName, method, keys, predicate),
      createConcurrently: statement.replace('CREATE INDEX ', 'CREATE INDEX CONCURRENTLY IF NOT EXISTS '),
    };
  });
}

interface PublicIndex extends QueryResultRow {
  name: string;
  tableName: string;
  definition: string;
  valid: boolean;
  isUnique: boolean;
}

/** Kiểm tra index hiện tại có khớp định nghĩa cần triển khai hay không. */
export function matchesManagedIndex(index: PublicIndex, managed: ManagedIndex): boolean {
  return canonicalCatalogSql(index.definition) === managed.definition;
}

/** Lấy catalog index của schema public để kiểm tra trạng thái thực tế. */
export async function readPublicIndexes(database: Client): Promise<Map<string, PublicIndex>> {
  const { rows } = await database.query<PublicIndex>(`
    SELECT idx.relname AS name, tbl.relname AS "tableName",
           pg_get_indexdef(idx.oid) AS definition, i.indisvalid AS valid, i.indisunique AS "isUnique"
    FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_class tbl ON tbl.oid = i.indrelid
    JOIN pg_namespace ns ON ns.oid = idx.relnamespace
    WHERE ns.nspname = 'public'
    ORDER BY idx.relname
  `);
  return new Map(rows.map((row) => [row.name, row]));
}

/** Normalize equivalent literal array casts when checking database constraints. */
/** Chuẩn hóa biểu diễn SQL của catalog để so sánh định nghĩa. */
export function canonicalCatalogSql(definition: string): string {
  const literal = "'(?:''|[^'])*'::character varying";
  const items = `${literal}(?:,\\s*${literal})*`;
  const arrayCast = new RegExp(`\\(ARRAY\\[(${items})\\]\\)::text\\[\\]|ARRAY\\[(${items})\\]::text\\[\\]`, 'g');
  const textArrays = definition.replace(arrayCast, (_match: string, wrapped: string | undefined, bare: string | undefined) =>
    `ARRAY[${(wrapped ?? bare!).replace(/('(?:''|[^'])*')::character varying/g, '$1::text')}]`);
  const element = `(?:\\(${literal}\\)|${literal})::text`;
  const restored = new RegExp(`ARRAY\\[(${element}(?:,\\s*${element})*)\\]`, 'g');
  return textArrays.replace(restored, (_match: string, values: string) =>
    `ARRAY[${values.replace(/\(('(?:''|[^'])*')::character varying\)::text/g, '$1::text')
      .replace(/('(?:''|[^'])*')::character varying::text/g, '$1::text')}]`);
}

/** Tách thân SQL để caller quản lý transaction theo vòng đời riêng. */
export function transactionBody(sql: string, source: string): string {
  const begin = sql.indexOf('BEGIN;');
  const commit = sql.lastIndexOf('COMMIT;');
  if (begin < 0 || commit < begin || sql.slice(commit + 7).trim() !== '') {
    throw new Error(`${source} must contain one outer BEGIN/COMMIT transaction`);
  }
  return sql.slice(begin + 6, commit);
}

/** Đọc phần SQL phù hợp với chế độ schema, demo hoặc seed. */
export async function readDatabaseSql(options: { demo?: boolean; seedOnly?: boolean } = {}): Promise<string> {
  if (options.seedOnly && !options.demo) throw new Error('Seed-only execution requires demo data');
  const sql = await readFile(resolve(process.cwd(), 'database', 'schema.sql'), 'utf8');
  let body = transactionBody(sql, 'schema.sql');
  if (options.seedOnly) {
    const sections = body.split('-- emukey:seed:begin');
    const seed = sections[1]?.split('-- emukey:seed:end');
    if (sections.length !== 2 || seed?.length !== 2) throw new Error('Missing or ambiguous SQL seed section');
    // Seed-only must never execute the destructive schema initializer.
    body = `SET LOCAL search_path = public;\n${seed[0]}`;
  }
  // Explicit LOCAL selection prevents inherited session settings from enabling demo data.
  return `BEGIN;\nSET LOCAL emukey.seed_demo = '${options.demo ? 'true' : 'false'}';\n${body}\nCOMMIT;\n`;
}

/** Yêu cầu biến môi trường cần thiết cho lệnh quản trị. */
export function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

/** Mở phiên PostgreSQL cho thao tác CLI và đóng phiên sau khi hoàn tất. */
export async function withDatabase(
  operation: (database: Client) => Promise<void>,
): Promise<void> {
  const database = new Client({
    application_name: 'emukey-database-cli',
    connectionString: requiredEnvironment('DATABASE_URL'),
  });
  await database.connect();
  try {
    await operation(database);
  } finally {
    await database.end();
  }
}
