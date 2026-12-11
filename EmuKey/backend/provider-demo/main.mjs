// Khởi động dịch vụ demo nhận và kiểm tra bản quyền của nhà cung cấp.
import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
import { Pool } from 'pg';
import { createProviderLicenseReceiver } from './receiver.mjs';

/** Khởi động receiver và quản lý tài nguyên của dịch vụ demo. */
async function start() {
  const connectionString = process.env.PROVIDER_DEMO_DATABASE_URL;
  const database = new URL(connectionString ?? '');
  const managed = process.env.PROVIDER_DEMO_CATALOG_BASE64;
  const {credentials, products, visibleProductIds = []} = managed
    ? JSON.parse(Buffer.from(managed, 'base64').toString('utf8'))
    : {
      credentials: JSON.parse(process.env.PROVIDER_DEMO_CREDENTIALS ?? '{}'),
      products: JSON.parse(process.env.PROVIDER_DEMO_PRODUCTS ?? '[]'),
      visibleProductIds: JSON.parse(process.env.PROVIDER_DEMO_VISIBLE_PRODUCT_IDS ?? '[]'),
    };
  const entries = credentials && typeof credentials === 'object' && !Array.isArray(credentials)
    ? Object.entries(credentials) : [];
  if (!['postgres:', 'postgresql:'].includes(database.protocol) ||
      database.pathname !== '/emukey_provider_demo' ||
      !entries.length || entries.some(([id, token]) =>
        !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ||
        typeof token !== 'string' || !/^[\x21-\x7e]{24,512}$/.test(token)) ||
      new Set(entries.map(([, token]) => token)).size !== entries.length ||
      !Array.isArray(products) || !products.length || products.some(product =>
        !product || typeof product.id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(product.id) ||
        !Object.hasOwn(credentials, product.providerId) ||
        typeof product.name !== 'string' || !product.name.trim() || product.name.length > 255 ||
        (product.plans !== undefined && (!Array.isArray(product.plans) || product.plans.some(plan =>
          !plan || typeof plan.id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(plan.id) ||
          typeof plan.name !== 'string' || !plan.name.trim())))) ||
      new Set(products.map(product => product.id)).size !== products.length ||
      !Array.isArray(visibleProductIds) || visibleProductIds.length > 3 ||
      new Set(visibleProductIds).size !== visibleProductIds.length ||
      visibleProductIds.some(id => !products.some(product => product.id === id))) {
    throw new Error('Invalid receiver configuration');
  }
  const pool = new Pool({connectionString, connectionTimeoutMillis: 3_000, statement_timeout: 5_000, max: 5});
  pool.on('error', () => process.stderr.write('Provider demo database connection lost\n'));
  try {
    const receiver = await createProviderLicenseReceiver({pool, credentials, products, visibleProductIds, host: '0.0.0.0', port: 4123});
    process.stdout.write('Provider demo receiver listening on port 4123\n');
    const stop = async () => {
      await receiver.close();
      await pool.end();
    };
    process.once('SIGTERM', () => void stop());
    process.once('SIGINT', () => void stop());
  } catch (error) {
    await pool.end();
    throw error;
  }
}

start().catch(() => {
  process.stderr.write('Provider demo receiver could not start. Check its database and provider credentials.\n');
  process.exitCode = 1;
});
