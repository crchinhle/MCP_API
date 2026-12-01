import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createProviderLicenseReceiver } from '../../../EmuKey/backend/provider-demo/receiver.mjs';

export async function createProviderLicenseServer({ pool, token, providerId, port = 0 }) {
  if (!token || !providerId) throw new Error('Provider test identity and token are required');
  let fault = null;
  const receiver = await createProviderLicenseReceiver({
    pool, credentials: { [providerId]: token }, port, allowVerification: true,
    afterCommit(request, sendReceipt) {
      if (fault === 'DROP_AFTER_COMMIT') request.socket.destroy();
      else if (fault === 'MALFORMED_RECEIPT') sendReceipt({ok: true});
      else if (fault !== 'HOLD_AFTER_COMMIT') sendReceipt();
    },
  });
  return {...receiver, setFault: value => { fault = value; }};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (process.env.NODE_ENV==='production') throw new Error('Test receiver cannot run in production');
  const require=createRequire(new URL('../../../EmuKey/backend/package.json',import.meta.url));
  const {Pool}=require('pg');
  if (!process.env.PROVIDER_DATABASE_URL) throw new Error('Use a separate PROVIDER_DATABASE_URL test database');
  const pool=new Pool({connectionString:process.env.PROVIDER_DATABASE_URL});
  const fixture=await createProviderLicenseServer({pool,token:process.env.PROVIDER_RECEIVER_TOKEN,providerId:process.env.PROVIDER_RECEIVER_ID,port:Number(process.env.PROVIDER_RECEIVER_PORT ?? 4123)});
  process.stdout.write(`Provider fixture listening at ${fixture.origin}\n`);
  const stop=async()=>{await fixture.close();await pool.end();};
  process.once('SIGTERM',()=>void stop());process.once('SIGINT',()=>void stop());
}
