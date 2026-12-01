import { Buffer } from 'node:buffer';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { URLSearchParams } from 'node:url';
import { renderActivationPage } from './activation-page.mjs';

const MAX_BODY_BYTES = 128 * 1024;
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const hash = (value) => createHash('sha256').update(value).digest('hex');

export async function createProviderLicenseReceiver({
  pool, credentials, port = 0, host = '127.0.0.1', allowVerification = false, products = [],
  afterCommit = (_request, sendReceipt) => sendReceipt(),
}) {
  const tokenHashes = new Map(Object.entries(credentials).map(([id, token]) => [id, hash(`Bearer ${token}`)]));
  const demoProducts = new Map(products.map(product => [product.id, product]));
  if (!tokenHashes.size) throw new Error('At least one demo provider is required');
  await pool.query(`CREATE TABLE IF NOT EXISTS provider_licenses (
    provider_id UUID NOT NULL, license_id UUID NOT NULL, product_id UUID NOT NULL,
    key_hash TEXT NOT NULL, revision BIGINT NOT NULL, snapshot JSONB NOT NULL,
    PRIMARY KEY (provider_id, license_id));
    CREATE TABLE IF NOT EXISTS provider_receipts (
      provider_id UUID NOT NULL, delivery_id UUID NOT NULL, payload_hash TEXT NOT NULL,
      receipt JSONB NOT NULL, PRIMARY KEY (provider_id, delivery_id));
    CREATE INDEX IF NOT EXISTS provider_licenses_lookup
      ON provider_licenses (product_id, key_hash, provider_id)`);

  async function verifyKey(licenseKey, productId) {
    if (typeof licenseKey !== 'string' || !licenseKey.trim() || licenseKey.length > 256 ||
        typeof productId !== 'string' || !uuid.test(productId)) return {valid: false};
    const product = demoProducts.get(productId);
    if (demoProducts.size && !product) return {valid: false};
    const result = await pool.query(
      `SELECT snapshot FROM provider_licenses
       WHERE key_hash=$1 AND product_id=$2 AND ($3::uuid IS NULL OR provider_id=$3)`,
      [hash(licenseKey.trim()), productId, product?.providerId ?? null],
    );
    const license = result.rows[0]?.snapshot;
    return license?.usable === true && license.status === 'ACTIVE' && Date.parse(license.expiresAt) > Date.now()
      ? {valid: true, expiresAt: license.expiresAt, rights: license.plan.entitlements}
      : {valid: false};
  }

  const server = createServer(async (request, response) => {
    const reply = (status, value) => {
      response.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      response.end(JSON.stringify(value));
    };
    const activate = demoProducts.size > 0 && request.url === '/activate';
    const page = (status, result) => {
      response.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(renderActivationPage(products, result));
    };
    if (activate && request.method === 'GET') {
      page(200);
      return;
    }
    if (request.method === 'GET' && request.url === '/health') {
      try {
        await pool.query('SELECT 1');
        reply(200, {status: 'ok'});
      } catch {
        reply(503, {status: 'unavailable'});
      }
      return;
    }
    const verify = (allowVerification || demoProducts.size > 0) && request.url === '/verify';
    if (request.method !== 'POST' || (!activate && !verify && request.url !== '/receive')) {
      reply(404, {code: 'NOT_FOUND'});
      return;
    }
    if (activate && request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
      page(415, {valid: false, message: 'Vui lòng gửi mã từ biểu mẫu kiểm tra bản quyền.'});
      return;
    }

    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > (activate || verify ? 4096 : MAX_BODY_BYTES)) {
          reply(413, {code: 'BODY_TOO_LARGE'});
          return;
        }
        chunks.push(chunk);
      }
      let body;
      const payload = Buffer.concat(chunks).toString('utf8');
      if (activate) {
        const input = new URLSearchParams(payload);
        const productId = input.get('productId');
        const result = await verifyKey(input.get('licenseKey'), productId);
        page(200, {...result, productId, productName: demoProducts.get(productId)?.name,
          message: 'Mã chưa được tiếp nhận cho phần mềm này hoặc đã hết hiệu lực.'});
        return;
      }
      try {
        body = JSON.parse(payload);
      } catch {
        reply(400, {code: 'INVALID_JSON'});
        return;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        reply(400, {code: 'INVALID_REQUEST'});
        return;
      }
      if (verify) {
        reply(200, await verifyKey(body.licenseKey, body.productId));
        return;
      }

      const expected = tokenHashes.get(body.providerId);
      const provided = hash(request.headers.authorization ?? '');
      if (!expected || !timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expected, 'hex'))) {
        reply(401, {code: 'UNAUTHORIZED'});
        return;
      }
      if (body.schemaVersion !== 1) {
        reply(422, {code: 'INVALID_VERSION'});
        return;
      }
      if (body.type === 'CONNECTION_TEST' && uuid.test(body.nonce) && request.headers['idempotency-key'] === body.nonce) {
        await pool.query('SELECT 1');
        reply(200, {schemaVersion: 1, type: 'CONNECTION_TEST_ACK', providerId: body.providerId, nonce: body.nonce});
        return;
      }
      if (!uuid.test(body.licenseId) || !uuid.test(body.productId) || !uuid.test(body.deliveryId) ||
          !Number.isSafeInteger(body.revision) || body.revision < 1 || typeof body.licenseKey !== 'string' || !body.licenseKey ||
          request.headers['idempotency-key'] !== body.deliveryId || !body.plan || !Number.isFinite(Date.parse(body.expiresAt))) {
        reply(422, {code: 'INVALID_SNAPSHOT'});
        return;
      }
      if (demoProducts.size && demoProducts.get(body.productId)?.providerId !== body.providerId) {
        reply(422, {code: 'PROVIDER_PRODUCT_MISMATCH'});
        return;
      }

      const client = await pool.connect();
      let receipt;
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${body.providerId}:${body.licenseId}`]);
        const digest = hash(JSON.stringify(body));
        const existing = (await client.query(
          'SELECT payload_hash,receipt FROM provider_receipts WHERE provider_id=$1 AND delivery_id=$2',
          [body.providerId, body.deliveryId],
        )).rows[0];
        if (existing && existing.payload_hash !== digest) {
          await client.query('ROLLBACK');
          reply(409, {code: 'DELIVERY_CONFLICT'});
          return;
        }
        if (existing) {
          receipt = existing.receipt;
        } else {
          const {licenseKey, licenseId, publicLicenseId, providerId, productId, revision, keyVersion,
            eventType, status, usable, plan, periodStart, expiresAt} = body;
          const snapshot = {licenseId, publicLicenseId, providerId, productId, revision, keyVersion,
            eventType, status, usable, plan, periodStart, expiresAt};
          const result = await client.query(
            `INSERT INTO provider_licenses (provider_id,license_id,product_id,key_hash,revision,snapshot) VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (provider_id,license_id) DO UPDATE SET key_hash=excluded.key_hash,revision=excluded.revision,snapshot=excluded.snapshot
             WHERE provider_licenses.revision < excluded.revision AND provider_licenses.product_id=excluded.product_id`,
            [body.providerId, body.licenseId, body.productId, hash(licenseKey), body.revision, JSON.stringify(snapshot)],
          );
          if (!result.rowCount) {
            await client.query('ROLLBACK');
            reply(409, {code: 'STALE_REVISION'});
            return;
          }
          receipt = {deliveryId: body.deliveryId, licenseId: body.licenseId, revision: body.revision, receiptId: randomUUID(), result: 'ACCEPTED'};
          await client.query('INSERT INTO provider_receipts (provider_id,delivery_id,payload_hash,receipt) VALUES ($1,$2,$3,$4)',
            [body.providerId, body.deliveryId, digest, JSON.stringify(receipt)]);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      afterCommit(request, (value = receipt) => reply(200, value));
    } catch {
      if (activate) page(503, {valid: false, message: 'Hệ thống kiểm tra bản quyền đang gián đoạn. Vui lòng thử lại.'});
      else reply(503, {code: 'RECEIVER_UNAVAILABLE'});
    }
  });
  server.requestTimeout = 15_000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  return {
    origin: `http://${host}:${server.address().port}`,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}
