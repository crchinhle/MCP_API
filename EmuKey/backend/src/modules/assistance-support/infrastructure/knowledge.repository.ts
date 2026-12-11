// Lưu phiên bản tài liệu, đoạn trích và dữ liệu tra cứu kho tri thức.
import { BadRequestException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { PDFParse } from 'pdf-parse';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import { withTransaction } from '../../../platform/database/with-transaction.js';
import { cursorIntegerKey, paginate, parsePagination, type DecodedCursor, type Pagination } from '../../../platform/http/cursor-pagination.js';
import type { PrivateStoragePort } from '../../../platform/storage/private-storage.port.js';

/** Chuẩn hóa danh sách thẻ dùng cho lưu trữ và tra cứu. */
export function normalizeTags(tags?: string[]): string[] {
  if (!tags || !Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim().replace(/\s+/g, ' ');
    if (!trimmed || trimmed.length > 50) continue;
    const lower = trimmed.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      result.push(trimmed);
      if (result.length >= 10) break;
    }
  }
  return result;
}

function mapDocument(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    ...(typeof row.provider_user_id === 'string' ? { providerUserId: row.provider_user_id } : {}),
    ...(typeof row.product_id === 'string' ? { productId: row.product_id } : {}),
    ...(typeof row.product_name === 'string' ? { productName: row.product_name } : {}),
    ...(typeof row.plan_id === 'string' ? { planId: row.plan_id } : {}),
    ...(typeof row.plan_name === 'string' ? { planName: row.plan_name } : {}),
    title: String(row.title),
    ...(typeof row.summary === 'string' ? { summary: row.summary } : {}),
    ...(Array.isArray(row.tags) && row.tags.length > 0 ? { tags: row.tags as string[] } : {}),
    logicalDocumentKey: String(row.logical_document_key),
    version: Number(row.version),
    status: String(row.status),
    isCurrent: row.is_current === true,
    ...(row.created_at ? { createdAt: new Date(row.created_at as string).toISOString() } : {}),
    ...(row.updated_at ? { updatedAt: new Date(row.updated_at as string).toISOString() } : {}),
  };
}

const publicDocumentScope = `kd.status = 'READY' AND kd.is_current AND p.status = 'PUBLISHED'
  AND (kd.plan_id IS NULL OR EXISTS (
    SELECT 1 FROM plans visible_plan WHERE visible_plan.id = kd.plan_id
      AND visible_plan.product_id = kd.product_id AND visible_plan.status = 'PUBLISHED'
  ))`;
const publicMetadataTtlMs = 60_000;
const maxCachedPublicCounts = 128;

function documentCursorKey({ k, id }: DecodedCursor): [string, string, number] {
  try {
    const key: unknown = typeof k === 'string' ? JSON.parse(k) : null;
    if (Array.isArray(key) && key.length === 3) {
      const [provider, logicalKey, version] = key as unknown[];
      if (typeof provider === 'string' && isUUID(provider, 'loose') &&
          typeof logicalKey === 'string' && !logicalKey.includes('\0') && [...logicalKey].length <= 180 &&
          typeof version === 'number') {
        const integerVersion = cursorIntegerKey({ k: version, id });
        if (integerVersion > 0 && integerVersion <= 2_147_483_647) {
          return [provider, logicalKey, integerVersion];
        }
      }
    }
  } catch {
    // A malformed composite key uses the same error as an invalid envelope.
  }
  throw new BadRequestException({ code: 'INVALID_PAGINATION' });
}

/** Lưu phiên bản tài liệu, đoạn trích và dữ liệu tra cứu kho tri thức. */
export class KnowledgeRepository {
  private publicFacets?: {
    expiresAt: number;
    value: Promise<{ availableTags: string[]; products: { id: string; name: string }[] }>;
  };
  private readonly publicCounts = new Map<string, { expiresAt: number; value: Promise<number> }>();

  constructor(
    private readonly pool: Pool,
    private readonly storage?: PrivateStoragePort,
    private readonly limits = {
      maxFileBytes: 10_485_760,
      maxChunks: 500,
      maxChunkBytes: 12_000,
      allowedMimeTypes: ['application/pdf', 'text/plain'],
    },
  ) {}

  /** Trả khả năng và giới hạn xử lý tài liệu của kho tri thức. */
  capabilities() {
    return {
      maxFileBytes: Math.min(this.limits.maxFileBytes, 10_485_760),
      allowedMimeTypes: this.limits.allowedMimeTypes,
    };
  }

  /** Đọc nội dung đoạn trích trong phạm vi tài liệu được phép truy cập. */
  async chunk(actor: AuthPrincipal, documentId: string, chunkId: string) {
    const document = await this.detail(actor, documentId);
    const result = await this.pool.query<{ id: string; content: string; chunk_index: number; heading: string | null }>(
      'SELECT id, content, chunk_index, heading FROM knowledge_chunks WHERE id = $1 AND document_id = $2',
      [chunkId, documentId],
    );
    if (!result.rows[0]) throw new Error('KNOWLEDGE_DOCUMENT_NOT_FOUND');
    return {
      documentId,
      documentTitle: document.title,
      documentVersion: document.version,
      chunkId,
      content: result.rows[0].content,
      chunkIndex: result.rows[0].chunk_index,
      heading: result.rows[0].heading ?? undefined,
    };
  }

  /** Trích xuất tài liệu và lưu phiên bản cùng các đoạn tra cứu. */
  async create(
    actor: AuthPrincipal,
    input: {
      chunks?: string[];
      file?: { originalname: string; mimetype: string; size: number; buffer: Buffer };
      logicalDocumentKey: string;
      productId: string;
      planId?: string;
      sourceType: string;
      title: string;
      summary?: string;
      tags?: string[];
      version?: number;
    },
  ) {
    if (input.file && !this.storage) throw new Error('KNOWLEDGE_STORAGE_UNAVAILABLE');
    if (input.file && input.file.size > this.capabilities().maxFileBytes) throw new Error('KNOWLEDGE_FILE_TOO_LARGE');
    if (
      input.file &&
      (!this.limits.allowedMimeTypes.includes(input.file.mimetype) ||
        !validFile(input.file) ||
        (input.sourceType === 'PDF' && input.file.mimetype !== 'application/pdf') ||
        (input.sourceType === 'TXT' && input.file.mimetype !== 'text/plain'))
    )
      throw new Error('KNOWLEDGE_FILE_NOT_ALLOWED');

    const structuredChunks: Array<{ heading?: string; content: string }> = input.chunks
      ? input.chunks.map((content) => ({ content }))
      : input.file
        ? await extractStructuredChunks(input.file, this.limits.maxChunkBytes)
        : [];

    if (
      structuredChunks.length === 0 ||
      structuredChunks.length > this.limits.maxChunks ||
      structuredChunks.some((chunk) => Buffer.byteLength(chunk.content, 'utf8') > this.limits.maxChunkBytes)
    )
      throw new Error('KNOWLEDGE_CHUNK_LIMIT');

    // Reject unauthorized uploads before writing an object, then recheck under row locks.
    if (input.file) await this.checkUploadTarget(this.pool, actor.sub, input, false);

    const checksum = input.file ? createHash('sha256').update(input.file.buffer).digest('hex') : null;
    const storageKey = input.file ? `knowledge/${actor.sub}/${input.productId}/${randomUUID()}` : null;
    const normalizedTags = normalizeTags(input.tags);
    let commitStarted = false;
    try {
      if (input.file && storageKey) await this.storage!.put(storageKey, input.file.buffer, input.file.mimetype);
      return await withTransaction(this.pool, async (client) => {
        await this.checkUploadTarget(client, actor.sub, input, true);

        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [
          `knowledge:${input.productId}:${input.logicalDocumentKey}`,
        ]);
        const versions = await client.query<{ next_version: number }>(
          'SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM knowledge_documents WHERE product_id = $1 AND logical_document_key = $2',
          [input.productId, input.logicalDocumentKey],
        );
        const version = input.version ?? Number(versions.rows[0]?.next_version ?? 1);
        const duplicate = await client.query(
          'SELECT id FROM knowledge_documents WHERE product_id = $1 AND logical_document_key = $2 AND version = $3',
          [input.productId, input.logicalDocumentKey, version],
        );
        if (duplicate.rows[0]) throw new Error('KNOWLEDGE_VERSION_EXISTS');

        // Ghi dữ liệu và các tham chiếu liên quan trong cùng câu lệnh.
        const document = await client.query<Record<string, unknown>>(
          `INSERT INTO knowledge_documents (
            product_id, plan_id, logical_document_key, version, source_type,
            title, summary, tags, storage_key, storage_mime_type, storage_size_bytes,
            checksum, status
          )
          SELECT
            id, $2, $3, $4, $5,
            $6, $7, $8, $9, $10, $11,
            decode($12, 'hex'), 'PROCESSING'
          FROM products WHERE id = $13 AND provider_user_id = $1
          RETURNING id`,
          [
            actor.sub,
            input.planId ?? null,
            input.logicalDocumentKey,
            version,
            input.sourceType,
            input.title,
            input.summary ?? null,
            normalizedTags,
            storageKey,
            input.file?.mimetype ?? null,
            input.file?.size ?? null,
            checksum,
            input.productId,
          ],
        );
        if (!document.rows[0]) throw new Error('KNOWLEDGE_PRODUCT_NOT_FOUND');

        await client.query(
          `INSERT INTO knowledge_chunks (document_id, chunk_index, heading, content)
           SELECT $1, ord - 1, heading, content
           FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS c(heading, content, ord)`,
          [document.rows[0].id, structuredChunks.map((chunk) => chunk.heading ?? null),
            structuredChunks.map((chunk) => chunk.content)],
        );

        await client.query(`UPDATE knowledge_documents SET status = 'READY', updated_at = now() WHERE id = $1`, [
          document.rows[0].id,
        ]);
        const mapped = mapDocument({
          ...document.rows[0],
          title: input.title,
          summary: input.summary ?? null,
          tags: normalizedTags,
          logical_document_key: input.logicalDocumentKey,
          version,
          status: 'READY',
          is_current: false,
        });
        // The helper will attempt COMMIT once this callback returns.
        commitStarted = true;
        return mapped;
      });
    } catch (error) {
      // Once COMMIT was sent, a lost response can mean the document owns this
      // object. Preserve it when the outcome is ambiguous.
      if (storageKey && !commitStarted) await this.storage?.delete(storageKey).catch(() => undefined);
      throw error;
    }
  }

  private async checkUploadTarget(
    db: Pick<PoolClient, 'query'>,
    providerId: string,
    { productId, planId }: { productId: string; planId?: string },
    lockRows: boolean,
  ): Promise<void> {
    const lock = lockRows ? ' FOR SHARE' : '';
    const product = await db.query(`SELECT id FROM products WHERE id = $1 AND provider_user_id = $2${lock}`, [productId, providerId]);
    if (!product.rows[0]) throw new Error('KNOWLEDGE_PRODUCT_NOT_FOUND');

    if (planId) {
      const plan = await db.query(`SELECT id FROM plans WHERE id = $1 AND product_id = $2${lock}`, [planId, productId]);
      if (!plan.rows[0]) throw new Error('KNOWLEDGE_PLAN_NOT_FOUND');
    }
  }

  /** Đọc tài liệu trong phạm vi quản lý của tác nhân. */
  async list(actor: AuthPrincipal) {
    return (await this.listPage(actor, parsePagination({}))).items;
  }

  /** Trả một trang dữ liệu trong phạm vi truy cập của tác nhân. */
  async listPage(actor: AuthPrincipal, pagination: Pagination) {
    const values: unknown[] = [actor.sub, actor.role];
    let seek = '';
    if (pagination.cursor) {
      values.push(...documentCursorKey(pagination.cursor), pagination.cursor.id);
      seek = `AND (
        (p.provider_user_id, kd.logical_document_key) > ($3::uuid, $4::varchar)
        OR (p.provider_user_id = $3 AND kd.logical_document_key = $4
          AND (kd.version < $5::int OR (kd.version = $5 AND kd.id > $6::uuid)))
      )`;
    }
    values.push(pagination.limit + 1);
    // Trả một trang dữ liệu trong phạm vi truy cập của tác nhân.
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT kd.id, kd.product_id, kd.plan_id, kd.logical_document_key, kd.version,
              kd.title, kd.summary, kd.tags, kd.status, kd.is_current, kd.created_at, kd.updated_at,
              p.provider_user_id, p.name AS product_name, pl.name AS plan_name
       FROM knowledge_documents kd
       JOIN products p ON p.id = kd.product_id
       LEFT JOIN plans pl ON pl.id = kd.plan_id
       WHERE ($2 = 'SYSTEM_ADMIN'
          OR ($2 = 'PROVIDER_ADMIN' AND p.provider_user_id = $1)
          OR ($2 = 'CUSTOMER' AND kd.status = 'READY' AND kd.is_current
              AND kd.product_id IN (SELECT product_id FROM licenses WHERE customer_user_id = $1)))
       ${seek}
       ORDER BY p.provider_user_id, kd.logical_document_key, kd.version DESC, kd.id
       LIMIT $${values.length}`,
      values,
    );
    const page = paginate(result.rows, pagination.limit, (row) => ({
      k: JSON.stringify([row.provider_user_id, row.logical_document_key, row.version]),
      id: String(row.id),
    }));
    return { items: page.items.map(mapDocument), nextCursor: page.nextCursor };
  }

  /** Đọc chi tiết và các đoạn trích của tài liệu được phép xem. */
  async detail(actor: AuthPrincipal, id: string) {
    const document = await this.pool.query<Record<string, unknown>>(
      `SELECT kd.*,
              p.provider_user_id,
              p.name AS product_name,
              pl.name AS plan_name
       FROM knowledge_documents kd
       JOIN products p ON p.id = kd.product_id
       LEFT JOIN plans pl ON pl.id = kd.plan_id
       WHERE kd.id = $1 AND (
         $3 = 'SYSTEM_ADMIN'
         OR ($3 = 'PROVIDER_ADMIN' AND kd.product_id IN (SELECT id FROM products WHERE provider_user_id = $2))
         OR ($3 = 'CUSTOMER' AND kd.status = 'READY' AND kd.is_current
             AND kd.product_id IN (SELECT product_id FROM licenses WHERE customer_user_id = $2))
       )`,
      [id, actor.sub, actor.role],
    );
    if (!document.rows[0]) throw new Error('KNOWLEDGE_DOCUMENT_NOT_FOUND');
    const chunks = await this.pool.query<{ id: string; chunk_index: number; heading: string | null; content: string }>(
      'SELECT id, chunk_index, heading, content FROM knowledge_chunks WHERE document_id = $1 ORDER BY chunk_index',
      [id],
    );
    const chunkDetails = chunks.rows.map((row) => ({
      id: row.id,
      chunkIndex: row.chunk_index,
      heading: row.heading ?? undefined,
      content: row.content,
    }));
    return {
      ...mapDocument(document.rows[0]),
      chunks: chunks.rows.map((row) => row.content),
      chunkDetails,
      content: chunks.rows.map((row) => row.content).join('\n\n'),
    };
  }

  /** Công bố phiên bản tài liệu để đưa vào luồng tra cứu. */
  async publish(actor: AuthPrincipal, id: string, expectedCurrentVersion?: number) {
    // Khóa và cập nhật phiên bản trong cùng transaction để giữ nhất quán tài liệu hiện hành.
    const published = await withTransaction(this.pool, async (client) => {
      const target = await client.query<{ logical_document_key: string; product_id: string }>(
        "SELECT logical_document_key, product_id FROM knowledge_documents WHERE id=$1 AND (product_id IN (SELECT id FROM products WHERE provider_user_id=$2) OR $3='SYSTEM_ADMIN')",
        [id, actor.sub, actor.role],
      );
      if (!target.rows[0]) throw new Error('KNOWLEDGE_DOCUMENT_NOT_FOUND');
      const productId = target.rows[0].product_id;
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [
        `knowledge:${productId}:${target.rows[0].logical_document_key}`,
      ]);
      const current = await client.query<{ version: number }>(
        'SELECT version FROM knowledge_documents WHERE product_id = $1 AND logical_document_key = (SELECT logical_document_key FROM knowledge_documents WHERE id = $2 AND product_id=$1) AND is_current FOR UPDATE',
        [productId, id],
      );
      if (expectedCurrentVersion !== undefined && (current.rows[0]?.version ?? 0) !== expectedCurrentVersion)
        throw new Error('KNOWLEDGE_VERSION_CONFLICT');
      await client.query(
        `UPDATE knowledge_documents SET is_current = FALSE, updated_at = now() WHERE product_id = $1 AND logical_document_key = (SELECT logical_document_key FROM knowledge_documents WHERE id = $2 AND product_id=$1)`,
        [productId, id],
      );
      const result = await client.query<Record<string, unknown>>(
        `UPDATE knowledge_documents SET is_current = TRUE, updated_at = now() WHERE id = $1 AND product_id = $2 AND status = 'READY' RETURNING *, (SELECT provider_user_id FROM products WHERE id=knowledge_documents.product_id) AS provider_user_id`,
        [id, productId],
      );
      if (!result.rows[0]) throw new Error('KNOWLEDGE_DOCUMENT_NOT_FOUND');
      return mapDocument(result.rows[0]);
    });
    delete this.publicFacets;
    this.publicCounts.clear();
    return published;
  }

  /** Tra đoạn tri thức liên quan với phạm vi quyền của tác nhân. */
  async search(actor: AuthPrincipal, question: string): Promise<Array<{ id: string; content: string }>> {
    const result = await this.pool.query<{
      id: string;
      content: string;
      documentId: string;
      documentTitle: string;
      documentVersion: number;
      chunkIndex: number;
    }>(
      `SELECT kc.id::text AS id, kc.content, kd.id AS "documentId", kd.title AS "documentTitle", kd.version AS "documentVersion", kc.chunk_index AS "chunkIndex"
       FROM knowledge_chunks kc
       JOIN knowledge_documents kd ON kd.id = kc.document_id
       WHERE kd.status = 'READY' AND kd.is_current
         AND (
           $2 = 'SYSTEM_ADMIN' OR
           ($2 = 'PROVIDER_ADMIN' AND kd.product_id IN (SELECT id FROM products WHERE provider_user_id = $1)) OR
           ($2 = 'CUSTOMER' AND kd.product_id IN (
             SELECT product_id FROM licenses WHERE customer_user_id = $1
           ))
         )
         AND to_tsvector('simple', kc.content) @@ websearch_to_tsquery('simple', $3)
       ORDER BY ts_rank(to_tsvector('simple', kc.content), websearch_to_tsquery('simple', $3)) DESC,
                kc.created_at DESC LIMIT 5`,
      [actor.sub, actor.role, question],
    );
    return result.rows;
  }

  /** Truy xuất nguồn tri thức theo quyền và ngữ cảnh hội thoại. */
  async searchForConversation(input: { conversationId: string; customerUserId: string; question: string }) {
    const result = await this.pool.query<{
      id: string;
      content: string;
      documentId: string;
      documentTitle: string;
      documentVersion: number;
      chunkIndex: number;
    }>(
      `SELECT kc.id::text AS id, kc.content, kd.id AS "documentId", kd.title AS "documentTitle", kd.version AS "documentVersion", kc.chunk_index AS "chunkIndex"
       FROM knowledge_chunks kc
       JOIN knowledge_documents kd ON kd.id = kc.document_id
       JOIN conversations c ON c.id = $1 AND c.customer_user_id = $2
       WHERE kd.status = 'READY' AND kd.is_current
         AND kd.product_id IN (
           SELECT product_id FROM licenses WHERE customer_user_id = $2
         )
         AND (num_nonnulls(c.product_id, c.plan_id, c.order_id, c.license_id) = 0 OR
              (c.product_id IS NOT NULL AND c.product_id = kd.product_id) OR
              (c.order_id IS NOT NULL AND EXISTS (
                SELECT 1 FROM orders o WHERE o.id = c.order_id AND o.customer_user_id = $2 AND o.product_id = kd.product_id
              )) OR
              (c.plan_id IS NOT NULL AND EXISTS (
                SELECT 1 FROM plans p JOIN products product ON product.id = p.product_id
                WHERE p.id = c.plan_id AND p.product_id = kd.product_id
                  AND p.status = 'PUBLISHED' AND product.status = 'PUBLISHED'
              )) OR
              (c.license_id IS NOT NULL AND EXISTS (
                SELECT 1 FROM licenses l WHERE l.id = c.license_id AND l.customer_user_id = $2 AND l.product_id = kd.product_id
              )))
         AND to_tsvector('simple', kc.content) @@ websearch_to_tsquery('simple', $3)
       ORDER BY ts_rank(to_tsvector('simple', kc.content), websearch_to_tsquery('simple', $3)) DESC,
                kc.created_at DESC LIMIT 5`,
      [input.conversationId, input.customerUserId, input.question],
    );
    return result.rows;
  }

  // PUBLIC HELP CENTER APIS (No Auth Required)
  /** Trả danh sách dữ liệu đã công bố cho người dùng công khai. */
  async listPublic(query: { search?: string; tag?: string; productId?: string; page?: number; limit?: number }) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 10));
    const offset = (page - 1) * limit;

    const conditions = [publicDocumentScope];
    const values: unknown[] = [];
    let pIdx = 1;

    if (query.productId) {
      conditions.push(`kd.product_id = $${pIdx++}`);
      values.push(query.productId);
    }

    if (query.tag && query.tag.trim() && query.tag.trim() !== 'Tất cả') {
      conditions.push(`EXISTS (SELECT 1 FROM unnest(kd.tags) t WHERE lower(t) = lower($${pIdx++}))`);
      values.push(query.tag.trim());
    }

    if (query.search && query.search.trim()) {
      const s = `%${query.search.trim()}%`;
      conditions.push(
        `(kd.title ILIKE $${pIdx} OR p.name ILIKE $${pIdx} OR kd.summary ILIKE $${pIdx} OR EXISTS (SELECT 1 FROM unnest(kd.tags) t WHERE t ILIKE $${pIdx}))`,
      );
      values.push(s);
      pIdx++;
    }

    const whereClause = conditions.join(' AND ');

    // Trả danh sách dữ liệu đã công bố cho người dùng công khai.
    const [itemsRes, total, facets] = await Promise.all([
      this.pool.query<Record<string, unknown>>(
        `SELECT page.*, pl.name AS plan_name
         FROM (
           SELECT kd.id, kd.product_id, p.name AS product_name, kd.plan_id,
                  kd.title, kd.summary, kd.tags, kd.source_type, kd.updated_at
           FROM knowledge_documents kd
           JOIN products p ON p.id = kd.product_id
           WHERE ${whereClause}
           ORDER BY kd.updated_at DESC, kd.title, kd.id
           LIMIT $${pIdx} OFFSET $${pIdx + 1}
         ) page
         LEFT JOIN plans pl ON pl.id = page.plan_id
         ORDER BY page.updated_at DESC, page.title, page.id`,
        [...values, limit, offset],
      ),
      this.publicDocumentCount(whereClause, values),
      this.publicDocumentFacets(),
    ]);

    const items = itemsRes.rows.map((row) => ({
      id: String(row.id),
      productId: String(row.product_id),
      productName: String(row.product_name),
      planId: typeof row.plan_id === 'string' ? row.plan_id : undefined,
      planName: typeof row.plan_name === 'string' ? row.plan_name : undefined,
      title: String(row.title),
      summary: typeof row.summary === 'string' ? row.summary : undefined,
      tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
      sourceType: String(row.source_type),
      updatedAt: row.updated_at ? new Date(row.updated_at as string).toISOString() : new Date().toISOString(),
    }));

    return { items, total, page, limit, ...facets };
  }

  private publicDocumentCount(where: string, values: unknown[]): Promise<number> {
    const key = JSON.stringify([where, values]);
    const now = Date.now();
    // Dùng lại kết quả đếm trong TTL để giảm chi phí phân trang công khai.
    const cached = this.publicCounts.get(key);
    if (cached && cached.expiresAt > now) return cached.value;

    this.publicCounts.delete(key);
    if (this.publicCounts.size >= maxCachedPublicCounts) {
      this.publicCounts.delete(this.publicCounts.keys().next().value!);
    }
    const value = this.pool.query<{ count: string }>(
      `SELECT count(*) AS count
       FROM knowledge_documents kd JOIN products p ON p.id = kd.product_id
       WHERE ${where}`,
      values,
    ).then((result) => Number(result.rows[0]?.count ?? 0)).catch((error) => {
      if (this.publicCounts.get(key)?.value === value) this.publicCounts.delete(key);
      throw error;
    });
    this.publicCounts.set(key, { expiresAt: now + publicMetadataTtlMs, value });
    return value;
  }

  private publicDocumentFacets() {
    const now = Date.now();
    if (this.publicFacets && this.publicFacets.expiresAt > now) return this.publicFacets.value;

    // Lưu phiên bản tài liệu, đoạn trích và dữ liệu tra cứu kho tri thức.
    const value = this.pool.query<{ tags: string[] | null; products: { id: string; name: string }[] | null }>(
      `WITH visible AS MATERIALIZED (
         SELECT kd.tags, p.id, p.name
         FROM knowledge_documents kd JOIN products p ON p.id = kd.product_id
         WHERE ${publicDocumentScope}
       )
       SELECT
         (SELECT array_agg(DISTINCT tag ORDER BY tag)
          FROM visible CROSS JOIN LATERAL unnest(tags) AS t(tag) WHERE tag <> '') AS tags,
         (SELECT jsonb_agg(p ORDER BY p.name)
          FROM (SELECT DISTINCT id, name FROM visible) p) AS products`,
    ).then(({ rows }) => ({ availableTags: rows[0]?.tags ?? [], products: rows[0]?.products ?? [] })).catch((error) => {
      if (this.publicFacets?.value === value) delete this.publicFacets;
      throw error;
    });
    this.publicFacets = { expiresAt: now + publicMetadataTtlMs, value };
    return value;
  }

  /** Tìm chi tiết tài liệu được phép hiển thị công khai. */
  async detailPublic(id: string) {
    const docRes = await this.pool.query<Record<string, unknown>>(
      `SELECT kd.id, kd.product_id, p.name AS product_name,
              kd.plan_id, pl.name AS plan_name,
              kd.title, kd.summary, kd.tags, kd.source_type, kd.updated_at
       FROM knowledge_documents kd
       JOIN products p ON p.id = kd.product_id
       LEFT JOIN plans pl ON pl.id = kd.plan_id
       WHERE kd.id = $1 AND kd.status = 'READY' AND kd.is_current = TRUE AND p.status = 'PUBLISHED'
         AND (kd.plan_id IS NULL OR (pl.status='PUBLISHED' AND pl.product_id=kd.product_id))`,
      [id],
    );

    if (!docRes.rows[0]) throw new Error('KNOWLEDGE_DOCUMENT_NOT_FOUND');
    const row = docRes.rows[0];

    const chunksRes = await this.pool.query<{
      id: string;
      chunk_index: number;
      heading: string | null;
      content: string;
    }>(
      `SELECT id, chunk_index, heading, content
       FROM knowledge_chunks
       WHERE document_id = $1
       ORDER BY chunk_index ASC`,
      [id],
    );

    const chunks = chunksRes.rows.map((c) => ({
      id: String(c.id),
      chunkIndex: Number(c.chunk_index),
      heading: c.heading ?? undefined,
      content: String(c.content),
    }));

    const fullContent = chunks.map((c) => c.content).join('\n\n');

    // Related documents of same product or sharing tags
    // Tìm chi tiết tài liệu được phép hiển thị công khai.
    const relatedRes = await this.pool.query<Record<string, unknown>>(
      `SELECT kd.id, kd.title, kd.tags, p.name AS product_name
       FROM knowledge_documents kd
       JOIN products p ON p.id = kd.product_id
       WHERE kd.status = 'READY' AND kd.is_current = TRUE AND p.status = 'PUBLISHED'
         AND (kd.plan_id IS NULL OR EXISTS (SELECT 1 FROM plans visible_plan WHERE visible_plan.id=kd.plan_id AND visible_plan.product_id=kd.product_id AND visible_plan.status='PUBLISHED'))
         AND kd.id <> $1
         AND (kd.product_id = $2 OR kd.tags && $3::text[])
       ORDER BY (kd.product_id = $2) DESC, kd.updated_at DESC
       LIMIT 4`,
      [id, row.product_id, row.tags ?? []],
    );

    const relatedDocuments = relatedRes.rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      productName: String(r.product_name),
      tags: Array.isArray(r.tags) ? (r.tags as string[]) : [],
    }));

    return {
      id: String(row.id),
      productId: String(row.product_id),
      productName: String(row.product_name),
      planId: typeof row.plan_id === 'string' ? row.plan_id : undefined,
      planName: typeof row.plan_name === 'string' ? row.plan_name : undefined,
      title: String(row.title),
      summary: typeof row.summary === 'string' ? row.summary : undefined,
      tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
      sourceType: String(row.source_type),
      updatedAt: row.updated_at ? new Date(row.updated_at as string).toISOString() : new Date().toISOString(),
      chunks,
      content: fullContent,
      relatedDocuments,
    };
  }
}

/** Chia văn bản thành đoạn theo giới hạn byte dùng khi lập chỉ mục. */
export function chunkText(content: string, maxChunkBytes = 12_000): string[] {
  const normalized = content.replaceAll('\u0000', '').trim();
  if (!normalized) return [];

  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  for (const codePoint of normalized) {
    const codePointBytes = Buffer.byteLength(codePoint, 'utf8');
    if (current && currentBytes + codePointBytes > maxChunkBytes) {
      chunks.push(current);
      current = '';
      currentBytes = 0;
    }
    if (codePointBytes > maxChunkBytes) throw new Error('KNOWLEDGE_CHUNK_LIMIT');
    current += codePoint;
    currentBytes += codePointBytes;
  }
  if (current) chunks.push(current);
  return chunks;
}

/** Chia văn bản có cấu trúc thành đoạn giữ ngữ cảnh đề mục. */
export function chunkStructuredText(
  content: string,
  maxChunkBytes = 12_000,
): Array<{ heading?: string; content: string }> {
  const normalized = content.replaceAll('\u0000', '').trim();
  if (!normalized) return [];

  const headingRegex = /(?:^|\n)(#{1,4}\s+[^\n]+)/g;
  const sections: Array<{ heading?: string; text: string }> = [];
  let lastIndex = 0;
  let currentHeading: string | undefined = undefined;
  let match: RegExpExecArray | null;

  while ((match = headingRegex.exec(normalized)) !== null) {
    const textBefore = normalized.slice(lastIndex, match.index).trim();
    if (textBefore) {
      sections.push({ ...(currentHeading ? { heading: currentHeading } : {}), text: textBefore });
    }
    const matchedHeading = match[1];
    if (matchedHeading) {
      currentHeading = matchedHeading.replace(/^#{1,4}\s+/, '').trim();
    }
    lastIndex = match.index + match[0].length;
  }
  const textAfter = normalized.slice(lastIndex).trim();
  if (textAfter) {
    sections.push({ ...(currentHeading ? { heading: currentHeading } : {}), text: textAfter });
  }

  if (sections.length === 0) {
    sections.push({ text: normalized });
  }

  const result: Array<{ heading?: string; content: string }> = [];
  for (const section of sections) {
    const sectionBytes = Buffer.byteLength(section.text, 'utf8');
    const headingProp = section.heading ? { heading: section.heading } : {};
    if (sectionBytes <= maxChunkBytes) {
      result.push({ ...headingProp, content: section.text });
      continue;
    }

    const paragraphs = section.text.split(/\n\s*\n+/);
    let buffer = '';
    let bufferBytes = 0;
    for (const p of paragraphs) {
      const pTrimmed = p.trim();
      if (!pTrimmed) continue;
      const pBytes = Buffer.byteLength(pTrimmed, 'utf8');
      if (pBytes > maxChunkBytes) {
        if (buffer) {
          result.push({ ...headingProp, content: buffer });
          buffer = '';
          bufferBytes = 0;
        }
        const subChunks = chunkText(pTrimmed, maxChunkBytes);
        for (const sub of subChunks) {
          result.push({ ...headingProp, content: sub });
        }
      } else if (bufferBytes + pBytes + 2 > maxChunkBytes) {
        result.push({ ...headingProp, content: buffer });
        buffer = pTrimmed;
        bufferBytes = pBytes;
      } else {
        buffer = buffer ? `${buffer}\n\n${pTrimmed}` : pTrimmed;
        bufferBytes = Buffer.byteLength(buffer, 'utf8');
      }
    }
    if (buffer) {
      result.push({ ...headingProp, content: buffer });
    }
  }

  return result.length > 0 ? result : [{ content: normalized }];
}

function validFile(file: { originalname: string; mimetype: string; buffer: Buffer }): boolean {
  const extension = file.originalname.toLowerCase().split('.').pop();
  if (file.mimetype === 'application/pdf')
    return extension === 'pdf' && file.buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  return extension === 'txt' && !file.buffer.includes(0);
}

async function extractStructuredChunks(
  file: { mimetype: string; buffer: Buffer },
  maxChunkBytes: number,
): Promise<Array<{ heading?: string; content: string }>> {
  if (file.mimetype === 'text/plain') return chunkStructuredText(file.buffer.toString('utf8'), maxChunkBytes);
  const parser = new PDFParse({ data: file.buffer });
  try {
    const result = await parser.getText();
    return chunkStructuredText(result.text, maxChunkBytes);
  } finally {
    await parser.destroy();
  }
}
