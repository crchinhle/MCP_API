// Tiếp nhận dữ liệu license và phục vụ luồng kích hoạt, kiểm tra thiết bị của demo.
import { Buffer } from 'node:buffer';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { URLSearchParams } from 'node:url';
import { renderActivationPage } from './activation-page.mjs';

const MAX_BODY_BYTES = 128 * 1024;
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const validVersion = (value) => Number.isSafeInteger(value) && value > 0;
const validInstallation = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validKey = (value) => typeof value === 'string' && value.length <= 256 && Boolean(value.trim());
const normalizeDeviceName = (value) =>
  typeof value === 'string' ? value.replace(/\p{Cc}/gu, '').trim().slice(0, 80) || null : null;
// Khóa theo cặp nhà cung cấp và license để các cập nhật đồng thời được xử lý tuần tự trong transaction.
const sameLicenseLock = (client, providerId, licenseId) =>
  client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${providerId}:${licenseId}`]);

/** Suy ra trạng thái truy cập từ snapshot license và thời điểm kiểm tra. */
function licenseStatus(snapshot, now) {
  if (!snapshot) return 'INVALID';
  if (snapshot.status === 'REVOKED' || snapshot.status === 'SUSPENDED') return snapshot.status;
  if (snapshot.status === 'EXPIRED' || Date.parse(snapshot.expiresAt) <= now) return 'EXPIRED';
  return snapshot.usable === true && snapshot.status === 'ACTIVE' && Date.parse(snapshot.expiresAt) > now
    ? 'ACTIVE' : 'NOT_READY';
}

/** Thực hiện thao tác receiver trong transaction và rollback khi có lỗi. */
async function transaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Tạo receiver xử lý bàn giao license, kích hoạt và kiểm tra thiết bị. */
export async function createProviderLicenseReceiver({
  pool, credentials, port = 0, host = '127.0.0.1', allowVerification = false, products = [], visibleProductIds = [],
  afterCommit = (_request, sendReceipt) => sendReceipt(),
}) {
  const tokenHashes = new Map(Object.entries(credentials).map(([id, token]) => [id, hash(`Bearer ${token}`)]));
  const demoProducts = new Map(products.map(product => [product.id, product]));
  const visible = new Set(visibleProductIds);
  const publicProducts = products.filter(product => visible.has(product.id)).map(({id, name, plans = []}) => ({
    id, name, plans: plans.map(({id, name}) => ({id, name})),
  }));
  if (!tokenHashes.size) throw new Error('At least one demo provider is required');
  await pool.query(`CREATE TABLE IF NOT EXISTS provider_licenses (
    provider_id UUID NOT NULL, license_id UUID NOT NULL, product_id UUID NOT NULL,
    key_hash TEXT NOT NULL, revision BIGINT NOT NULL, snapshot JSONB NOT NULL,
    PRIMARY KEY (provider_id, license_id));
    CREATE TABLE IF NOT EXISTS provider_receipts (
      provider_id UUID NOT NULL, delivery_id UUID NOT NULL, payload_hash TEXT NOT NULL,
      receipt JSONB NOT NULL, PRIMARY KEY (provider_id, delivery_id));
    CREATE INDEX IF NOT EXISTS provider_licenses_lookup
      ON provider_licenses (product_id, key_hash, provider_id);
    CREATE TABLE IF NOT EXISTS provider_key_activations (
      provider_id UUID NOT NULL, license_id UUID NOT NULL, key_version BIGINT NOT NULL,
      tracking_complete BOOLEAN NOT NULL, first_activated_at TIMESTAMPTZ,
      PRIMARY KEY (provider_id, license_id, key_version));
    CREATE TABLE IF NOT EXISTS provider_devices (
      id UUID PRIMARY KEY, provider_id UUID NOT NULL, license_id UUID NOT NULL, key_version BIGINT NOT NULL,
      installation_hash TEXT NOT NULL, registered_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      FOREIGN KEY (provider_id, license_id, key_version)
        REFERENCES provider_key_activations(provider_id, license_id, key_version),
      UNIQUE (provider_id, license_id, key_version, installation_hash));
    ALTER TABLE provider_devices
      ADD COLUMN IF NOT EXISTS device_name VARCHAR(80),
      ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
    INSERT INTO provider_key_activations (provider_id, license_id, key_version, tracking_complete)
    SELECT provider_id, license_id, (snapshot->>'keyVersion')::bigint, false
    FROM provider_licenses WHERE snapshot->>'keyVersion' ~ '^[1-9][0-9]{0,15}$'
    ON CONFLICT DO NOTHING`);

  /** Tra cứu license theo digest, sản phẩm và nhà cung cấp rồi kiểm tra thời hạn. */
  async function verifyKey(licenseKey, productId) {
    if (!validKey(licenseKey) ||
        typeof productId !== 'string' || !uuid.test(productId)) return {valid: false};
    const product = demoProducts.get(productId);
    if (demoProducts.size && !product) return {valid: false};
    const result = await pool.query(
      `SELECT snapshot FROM provider_licenses
       WHERE key_hash=$1 AND product_id=$2 AND ($3::uuid IS NULL OR provider_id=$3)`,
      [hash(licenseKey.trim()), productId, product?.providerId ?? null],
    );
    const license = result.rows[0]?.snapshot;
    return licenseStatus(license, Date.now()) === 'ACTIVE'
      ? {valid: true, expiresAt: license.expiresAt, rights: license.plan.entitlements}
      : {valid: false};
  }

  function activeResult(snapshot, product, activation, deviceId, activeDevices) {
    return {
      status: 'ACTIVE', productName: product.name, planName: snapshot.plan.name,
      activeDevices, maxDevices: snapshot.plan.maxDevices, periodStart: snapshot.periodStart,
      expiresAt: snapshot.expiresAt, firstActivatedAt: activation.first_activated_at,
      trackingComplete: activation.tracking_complete, deviceId,
    };
  }

  function markDeviceSeen(database, deviceId, deviceName) {
    return database.query(
      `UPDATE provider_devices SET last_seen_at=clock_timestamp(),
         device_name=COALESCE($2,device_name) WHERE id=$1`,
      [deviceId, normalizeDeviceName(deviceName)],
    );
  }

  /** Kiểm tra license và ghi nhận thiết bị trong giới hạn của gói. */
  async function activateDevice({productId, licenseKey, installationSecret, deviceName, planId}) {
    const product = demoProducts.get(productId);
    if (!product || !validKey(licenseKey) || !validInstallation(installationSecret)) return {status: 'INVALID'};
    // Tra cứu bằng digest của key đã chuẩn hóa để truy vấn không cần giá trị key gốc.
    const keyHash = hash(licenseKey.trim());
    const candidate = (await pool.query(
      'SELECT license_id FROM provider_licenses WHERE provider_id=$1 AND product_id=$2 AND key_hash=$3 LIMIT 2',
      [product.providerId, productId, keyHash],
    )).rows;
    if (candidate.length !== 1) return {status: 'INVALID'};
    const licenseId = candidate[0].license_id;
    return transaction(pool, async client => {
      await sameLicenseLock(client, product.providerId, licenseId);
      const row = (await client.query(
        'SELECT snapshot, clock_timestamp() AS now FROM provider_licenses WHERE provider_id=$1 AND license_id=$2 AND product_id=$3 AND key_hash=$4',
        [product.providerId, licenseId, productId, keyHash],
      )).rows[0];
      const snapshot = row?.snapshot;
      if (snapshot && planId !== undefined && planId !== snapshot.plan.id) {
        return {status: 'PLAN_MISMATCH', planName: snapshot.plan.name ?? null};
      }
      const status = licenseStatus(snapshot, row?.now.getTime());
      if (status !== 'ACTIVE') return {status};
      if (!validVersion(snapshot.keyVersion) || !validVersion(snapshot.plan.maxDevices)) return {status: 'NOT_READY'};
      const scope = [product.providerId, licenseId, snapshot.keyVersion];
      const deviceArgs = [...scope, hash(installationSecret)];
      const existing = (await client.query(
        'SELECT id FROM provider_devices WHERE provider_id=$1 AND license_id=$2 AND key_version=$3 AND installation_hash=$4',
        deviceArgs,
      )).rows[0];
      const {rows: [usage]} = await client.query(
        'SELECT count(*) AS total FROM provider_devices WHERE provider_id=$1 AND license_id=$2 AND key_version=$3', scope,
      );
      const activeDevices = Number(usage.total);
      let deviceId = existing?.id;
      if (!deviceId) {
        if (activeDevices >= snapshot.plan.maxDevices) return {status: 'DEVICE_LIMIT'};
        deviceId = randomUUID();
        await client.query(
          `INSERT INTO provider_devices (provider_id, license_id, key_version, installation_hash, id, device_name, last_seen_at)
           VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp())`,
          [...deviceArgs, deviceId, normalizeDeviceName(deviceName)],
        );
      } else {
        await markDeviceSeen(client, deviceId, deviceName);
      }
      const {rows: [activation]} = await client.query(
        `UPDATE provider_key_activations SET first_activated_at=COALESCE(first_activated_at,clock_timestamp())
         WHERE provider_id=$1 AND license_id=$2 AND key_version=$3 RETURNING first_activated_at, tracking_complete`, scope,
      );
      return activeResult(snapshot, product, activation, deviceId, activeDevices + (existing ? 0 : 1));
    });
  }

  /** Kiểm tra quyền hiện tại của thiết bị và cập nhật lần truy cập. */
  async function deviceAccess({productId, deviceId, installationSecret, deviceName}) {
    const product = demoProducts.get(productId);
    if (!product || !uuid.test(deviceId) || !validInstallation(installationSecret)) return {status: 'DEVICE_REMOVED'};
    const {rows: [row]} = await pool.query(
      `SELECT l.snapshot, a.first_activated_at, a.tracking_complete, clock_timestamp() AS now,
         (SELECT count(*) FROM provider_devices peer
          WHERE (peer.provider_id, peer.license_id, peer.key_version)=(d.provider_id, d.license_id, d.key_version)) AS active_devices
       FROM provider_devices d JOIN provider_licenses l USING (provider_id, license_id)
       JOIN provider_key_activations a ON (a.provider_id, a.license_id, a.key_version)=(d.provider_id,d.license_id,d.key_version)
       WHERE d.id=$1 AND d.installation_hash=$2 AND d.provider_id=$3 AND l.product_id=$4
       AND l.snapshot->>'keyVersion'=d.key_version::text`,
      [deviceId, hash(installationSecret), product.providerId, productId],
    );
    if (!row) return {status: 'DEVICE_REMOVED'};
    const status = licenseStatus(row.snapshot, row.now.getTime());
    if (status !== 'ACTIVE') return {status};
    const seen = await markDeviceSeen(pool, deviceId, deviceName);
    return seen.rowCount ? activeResult(row.snapshot, product, row, deviceId, Number(row.active_devices)) : {status: 'DEVICE_REMOVED'};
  }

  /** Đọc trạng thái kích hoạt và danh sách thiết bị khi được yêu cầu. */
  async function activationStatus(providerId, items, includeDevices) {
    const {rows} = await pool.query(
      `SELECT a.license_id, a.key_version, a.first_activated_at, a.tracking_complete, l.revision,
        (SELECT count(*) FROM provider_devices d WHERE
          (d.provider_id,d.license_id,d.key_version)=(a.provider_id,a.license_id,a.key_version)) AS active_devices,
        CASE WHEN $3 THEN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',d.id,'registeredAt',d.registered_at,
          'deviceName',d.device_name,'lastSeenAt',d.last_seen_at)
          ORDER BY d.registered_at, d.id), '[]') FROM provider_devices d WHERE
          (d.provider_id,d.license_id,d.key_version)=(a.provider_id,a.license_id,a.key_version)) END AS devices
       FROM jsonb_to_recordset($2::jsonb) AS wanted("licenseId" uuid, "keyVersion" bigint)
       JOIN provider_key_activations a ON a.provider_id=$1 AND a.license_id=wanted."licenseId" AND a.key_version=wanted."keyVersion"
       JOIN provider_licenses l ON (l.provider_id,l.license_id)=(a.provider_id,a.license_id)
         AND l.snapshot->>'keyVersion'=a.key_version::text`,
      [providerId, JSON.stringify(items), includeDevices],
    );
    return {items: rows.map(row => ({
      licenseId: row.license_id, keyVersion: Number(row.key_version), revision: Number(row.revision),
      firstActivatedAt: row.first_activated_at, trackingComplete: row.tracking_complete,
      activeDevices: row.tracking_complete || row.first_activated_at ? Number(row.active_devices) : null,
      ...(includeDevices ? {devices: row.devices} : {}),
    }))};
  }

  /** Gỡ thiết bị được chỉ định khỏi license của nhà cung cấp. */
  async function removeDevice(providerId, {licenseId, keyVersion, deviceId}) {
    return transaction(pool, async client => {
      await sameLicenseLock(client, providerId, licenseId);
      const current = await client.query(
        "SELECT 1 FROM provider_licenses WHERE provider_id=$1 AND license_id=$2 AND snapshot->>'keyVersion'=$3",
        [providerId, licenseId, String(keyVersion)],
      );
      if (!current.rowCount) return false;
      await client.query(
        'DELETE FROM provider_devices WHERE provider_id=$1 AND license_id=$2 AND key_version=$3 AND id=$4',
        [providerId, licenseId, keyVersion, deviceId],
      );
      return true;
    });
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
    if (request.method === 'GET' && request.url === '/products') {
      reply(200, {products: publicProducts});
      return;
    }
    const verify = (allowVerification || demoProducts.size > 0) && request.url === '/verify';
    const deviceActivation = request.url === '/activations';
    const access = request.url === '/device-access';
    const readStatus = request.url === '/activation-status';
    const remove = request.url === '/remove-device';
    if (request.method !== 'POST' || ![activate, verify, deviceActivation, access, readStatus, remove, request.url === '/receive'].some(Boolean)) {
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
        if (size > (activate || verify || deviceActivation || access || remove ? 4096 : readStatus ? 16_384 : MAX_BODY_BYTES)) {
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
      if (deviceActivation || access) {
        reply(200, await (deviceActivation ? activateDevice(body) : deviceAccess(body)));
        return;
      }

      if (readStatus || remove) {
        const provided = Buffer.from(hash(request.headers.authorization ?? ''), 'hex');
        const providerId = [...tokenHashes].find(([, expected]) =>
          timingSafeEqual(provided, Buffer.from(expected, 'hex')))?.[0];
        if (!providerId) {
          reply(401, {code: 'UNAUTHORIZED'});
          return;
        }
        const validItem = item => item && typeof item.licenseId === 'string' && uuid.test(item.licenseId) && validVersion(item.keyVersion);
        if (readStatus && Array.isArray(body.items) && body.items.length <= 100 &&
            body.items.every(validItem) && (!body.includeDevices || body.items.length === 1)) {
          reply(200, await activationStatus(providerId, body.items, body.includeDevices === true));
          return;
        }
        if (remove && validItem(body) && typeof body.deviceId === 'string' && uuid.test(body.deviceId)) {
          const removed = await removeDevice(providerId, body);
          reply(removed ? 200 : 404, {removed});
          return;
        }
        reply(422, {code: 'INVALID_REQUEST'});
        return;
      }

      const expected = tokenHashes.get(body.providerId);
      const provided = hash(request.headers.authorization ?? '');
      // | !timingSafeEqual|So sánh digest với thời gian cố định để giảm rò rỉ qua thời gian phản hồi.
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
        reply(200, {schemaVersion: 1, type: 'CONNECTION_TEST_ACK', providerId: body.providerId, nonce: body.nonce,
          capabilities: ['activation-management-v1']});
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
        await sameLicenseLock(client, body.providerId, body.licenseId);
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
          if (validVersion(keyVersion)) {
            await client.query(
              `INSERT INTO provider_key_activations (provider_id, license_id, key_version, tracking_complete)
               VALUES ($1,$2,$3,true) ON CONFLICT DO NOTHING`,
              [providerId, licenseId, keyVersion],
            );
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
