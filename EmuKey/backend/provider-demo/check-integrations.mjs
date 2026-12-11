// Kiểm tra và cấu hình tích hợp của nhà cung cấp dùng cho demo.
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

const legacyEndpoint = 'http://127.0.0.1:4123/receive';
const isDemoIntegration = (row, endpoint) => !row || [legacyEndpoint, endpoint].includes(row.endpoint_url);

/** Chuẩn bị cấu hình cho các nhà cung cấp được chọn và kiểm tra tích hợp hiện có. */
export async function prepareDemoSettings(pool, repository, integrations, endpoint, providerIds) {
  if (!providerIds.length || new Set(providerIds).size !== providerIds.length ||
      providerIds.some(id => !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(id))) {
    throw new Error('Expected distinct demo provider IDs from the VPS allowlist');
  }
  const {rows} = await pool.query(
    `SELECT p.id, p.provider_user_id AS "providerId", p.name, p.status='PUBLISHED' AS published,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id', pl.id, 'name', pl.name) ORDER BY pl.name, pl.id)
         FROM plans pl WHERE pl.product_id=p.id AND pl.status='PUBLISHED'), '[]'::jsonb) AS plans
     FROM products p JOIN users u ON u.id=p.provider_user_id
     WHERE p.provider_user_id=ANY($1::uuid[]) AND u.role='PROVIDER_ADMIN' AND u.status='ACTIVE'
     ORDER BY p.name, p.id`, [providerIds],
  );
  const credentials = {};
  for (const providerId of providerIds) {
    if (!rows.some(product => product.providerId === providerId)) {
      throw new Error(`Demo provider is inactive or has no products: ${providerId}`);
    }
    const row = await repository.find(providerId);
    if (!isDemoIntegration(row, endpoint)) continue;
    credentials[providerId] = row?.endpoint_url === endpoint
      ? integrations.connection(row)
      : randomBytes(32).toString('hex');
  }
  const eligible = rows.filter(product => Object.hasOwn(credentials, product.providerId));
  const products = eligible.map(({id, providerId, name, plans}) => ({id, providerId, name, plans}));
  if (!products.length) throw new Error('No demo integrations eligible for provisioning');
  const candidates = providerIds.map(id => eligible.filter(product =>
    product.providerId === id && product.published && product.plans.length > 0));
  const visibleProductIds = (candidates.find(group => group.length >= 2) ?? []).slice(0, 3).map(product => product.id);
  return {credentials, products, visibleProductIds};
}

/** Ghi endpoint demo cùng thông tin xác thực tương ứng cho từng nhà cung cấp. */
export async function configureDemoIntegrations(repository, integrations, endpoint, credentials) {
  const candidates = [];
  for (const [providerId, token] of Object.entries(credentials)) {
    const row = await repository.find(providerId);
    if (!isDemoIntegration(row, endpoint)) continue;
    if (row?.endpoint_url === endpoint && integrations.connection(row) !== token) {
      throw new Error(`Demo credentials changed during provisioning: ${providerId}`);
    }
    // Check the whole receiver before changing a saved integration.
    await integrations.probeEndpoint(providerId, endpoint, token);
    candidates.push({providerId, token, row});
  }
  for (const {providerId, token, row} of candidates) {
    if (row?.endpoint_url === endpoint && row.status === 'ENABLED' &&
        row.verified_config_version === row.config_version) continue;
    let version = row?.config_version ?? 0;
    if (row?.endpoint_url !== endpoint) {
      const saved = await integrations.save(providerId, {
        endpointUrl: endpoint, token, authorized: true, configVersion: version,
      });
      version = saved.configVersion;
    }
    await integrations.test(providerId, version);
    await integrations.state(providerId, version, true);
  }
  return candidates.map(({providerId}) => providerId);
}

/** Mở kết nối và thực hiện thao tác kiểm tra hoặc cấu hình theo tham số CLI. */
async function run(endpoint, action, providerList) {
  const {LicenseSecretCodec} = await import('../dist/modules/licensing/infrastructure/license-secret-codec.js');
  const {HttpProviderLicenseGateway} = await import('../dist/modules/licensing/infrastructure/http-provider-license.gateway.js');
  const {ProviderIntegrationService} = await import('../dist/modules/licensing/application/provider-integration.service.js');
  const {ProviderIntegrationRepository} = await import('../dist/modules/licensing/infrastructure/provider-integration.repository.js');
  const {ProviderTransportError} = await import('../dist/modules/licensing/application/ports/provider-license-gateway.port.js');
  const gateway = new HttpProviderLicenseGateway();
  gateway.validateEndpoint(endpoint);
  const pool = new Pool({connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3_000, statement_timeout: 5_000});
  try {
    const repository = new ProviderIntegrationRepository(pool);
    const integrations = new ProviderIntegrationService(
      repository, new LicenseSecretCodec(process.env.ACTIVATION_ENVELOPE_KEY), gateway,
    );
    if (action === 'prepare') {
      const ids = (providerList ?? '').split(/\s+/).filter(Boolean);
      const settings = await prepareDemoSettings(pool, repository, integrations, endpoint, ids);
      console.log(`PROVIDER_DEMO_CATALOG_BASE64=${Buffer.from(JSON.stringify(settings)).toString('base64')}`);
      return;
    }
    if (action === 'apply') {
      const {credentials} = JSON.parse(Buffer.from(process.env.PROVIDER_DEMO_CATALOG_BASE64 ?? '', 'base64').toString('utf8'));
      if (!Object.keys(credentials).length) throw new Error('No configured demo provider credentials');
      const configured = await configureDemoIntegrations(repository, integrations, endpoint, credentials);
      if (!configured.length) throw new Error('No demo integrations eligible for provisioning');
      for (const id of configured) console.log(`Provider demo connection verified: ${id}`);
      return;
    }
    if (action) throw new Error('Unknown demo integration command');
    const {rows} = await pool.query(
      `SELECT * FROM provider_integrations WHERE endpoint_url=$1
       AND status='ENABLED' AND verified_config_version=config_version ORDER BY provider_user_id`, [endpoint],
    );
    if (!rows.length) throw new Error('No enabled demo provider integrations');
    for (const row of rows) {
      try {
        await integrations.probe(row);
        console.log(`Provider demo connection verified: ${row.provider_user_id}`);
      } catch (error) {
        const code = error instanceof ProviderTransportError ? error.code : 'PROVIDER_DELIVERY_INTERNAL_ERROR';
        console.error(`Provider demo connection failed: ${row.provider_user_id} ${code}`);
        process.exitCode = 1;
      }
    }
  } catch (error) {
    if (error instanceof ProviderTransportError) {
      console.error(`Provider demo connection failed: ${error.code}`);
    }
    throw error;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(...process.argv.slice(2)).catch(error => {
    const code = error?.response?.code;
    console.error(`Provider demo setup failed${code ? `: ${code}` : '. Check the provider allowlist, database and receiver.'}`);
    process.exitCode = 1;
  });
}
