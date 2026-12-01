import { Pool } from 'pg';
import { LicenseSecretCodec } from '../dist/modules/licensing/infrastructure/license-secret-codec.js';
import { HttpProviderLicenseGateway } from '../dist/modules/licensing/infrastructure/http-provider-license.gateway.js';
import { ProviderIntegrationService } from '../dist/modules/licensing/application/provider-integration.service.js';
import { ProviderIntegrationRepository } from '../dist/modules/licensing/infrastructure/provider-integration.repository.js';
import { ProviderTransportError } from '../dist/modules/licensing/application/ports/provider-license-gateway.port.js';

async function check() {
  const endpoint = process.argv[2];
  const gateway = new HttpProviderLicenseGateway();
  gateway.validateEndpoint(endpoint);
  const pool = new Pool({connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3_000, statement_timeout: 5_000});
  try {
    const integrations = new ProviderIntegrationService(
      new ProviderIntegrationRepository(pool), new LicenseSecretCodec(process.env.ACTIVATION_ENVELOPE_KEY), gateway,
    );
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
  } finally {
    await pool.end();
  }
}

check().catch(() => {
  console.error('Provider demo release check could not run. Check database access and enabled integrations.');
  process.exitCode = 1;
});
