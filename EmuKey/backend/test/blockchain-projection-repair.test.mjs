import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { Logger } from '@nestjs/common';
import { BlockchainReconciliationService } from '../dist/modules/blockchain/application/blockchain-reconciliation.service.js';
import { ChainEventRepository } from '../dist/modules/blockchain/infrastructure/chain-event.repository.js';

const expiredId = '5375ecb2-1e02-4624-a827-8f46c7a9366b';
const otherId = '6cf561ba-3aea-40e4-b3aa-14ec2c767995';
const canonicalTime = new Date('2026-12-06T03:00:00.000Z');
const savepoint = 'repair_license_projection';

function repositoryWithCandidates(ids, update, { checkConstraints = () => {}, remaining = [] } = {}) {
  let listed = false;
  let licenseId;
  const query = mock.fn(async (sql, args) => {
    if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }] };
    if (sql.startsWith('SELECT id FROM licenses')) return { rows: ids.map((id) => ({ id })) };
    if (sql.includes(' AS projection_drift')) {
      assert.match(sql, /WHERE license.id=ANY\(\$1::uuid\[\]\)/);
      return { rows: ids.map((id) => ({ id, projection_drift: true, command_drift: false })) };
    }
    if (sql.startsWith('SELECT license.id FROM licenses') && sql.includes('ORDER BY license.updated_at')) {
      assert.deepEqual(args.slice(0, 2), [null, canonicalTime]);
      assert.match(sql, /command\.confirmation_chain_event_id=event\.id/);
      const rows = (listed ? remaining : ids).map((id) => ({ id }));
      listed = true;
      return { rows };
    }
    if (sql.startsWith('WITH repair AS')) {
      [licenseId] = args;
      assert.equal(args[1], canonicalTime);
      return { rows: [update(sql, licenseId)] };
    }
    if (sql.startsWith('SET CONSTRAINTS') && sql.endsWith('IMMEDIATE')) checkConstraints(licenseId);
    return { rows: [], rowCount: 0 };
  });
  const publish = mock.fn();
  const repository = new ChainEventRepository({ connect: async () => ({ query, release() {} }) }, undefined, { publish });
  return { repository, query, publish };
}

test('reconciles an overdue ACTIVE license without resetting trusted key or bumping entitlements', async () => {
  const { repository, publish } = repositoryWithCandidates([expiredId], (sql) => {
    assert.match(sql, /COALESCE\(payload->>'expiresAt',command_payload->>'expiresAt'\)/);
    assert.match(sql, /date_trunc\('second', COALESCE\(canonical\.expires_at,license\.expires_at\)\) <= \$2/);
    assert.match(sql, /canonical\.activation_commitment=license\.activation_commitment/);
    assert.match(sql, /canonical\.activation_key_version=license\.activation_key_version/);
    assert.match(sql, /THEN 'TRUSTED' ELSE license\.activation_key_trust_status END AS trust/);
    const assignments = sql.split('UPDATE licenses license SET')[1];
    assert.match(assignments, /status_reason=CASE WHEN repair\.status='EXPIRED' THEN 'ONCHAIN_EXPIRY'/);
    assert.match(sql, /license\.status='ACTIVE' AND expected\.status='EXPIRED' AND/);
    assert.match(assignments, /CASE WHEN repair\.expiry_only THEN 0 ELSE 1 END/);
    assert.doesNotMatch(assignments, /(?:activation_commitment|activation_key_version|pending_activation\w*)\s*=/);
    assert.doesNotMatch(assignments, /'PENDING_FINALITY'/);
    return { expired: true, expiryOnly: true };
  });
  assert.equal(publish.mock.callCount(), 0);
  assert.deepEqual(await repository.reconcileCanonicalProjections(100, undefined, undefined, canonicalTime), {
    commandRepairs: 0, licenseIds: [expiredId], licenseRepairs: 1, licenseFailures: 0,
    expiredLicenseIds: [expiredId], remainingMismatches: 0,
  });
});

test('rolls back a failed license savepoint and continues without reading global health', async (t) => {
  const warn = t.mock.method(Logger.prototype, 'warn', () => {});
  const { repository, query } = repositoryWithCandidates([expiredId, otherId], (sql) => {
    assert.match(sql, /last_applied_chain_event_id=repair\.event_id, suspended_at=repair\.suspended_at, revoked_at=repair\.revoked_at/);
    assert.match(sql, /activation_key_trust_status=repair\.trust/);
    return { expired: false, expiryOnly: false };
  }, {
    remaining: [expiredId],
    checkConstraints: (id) => {
      if (id === expiredId) throw Object.assign(new Error('License projection must point to its latest confirmed canonical event'), { code: 'P0001' });
    },
  });
  const healthQuery = mock.fn(async () => ({ rows: [{}] }));
  const clock = mock.fn(async () => canonicalTime);
  const expire = t.mock.method(repository, 'deriveExpiredFromCanonicalChain', async () => []);
  const service = new BlockchainReconciliationService({ query: healthQuery }, {
    reconcileUnknown: async () => null, reconcileReceipt: async () => null,
  }, { poll: async () => null, canonicalTime: clock }, repository);
  const result = await service.runAutomatic('worker');
  assert.equal(clock.mock.callCount(), 1);
  assert.deepEqual(expire.mock.calls[0].arguments, [canonicalTime, undefined, 100]);
  assert.equal(healthQuery.mock.callCount(), 0);
  assert.deepEqual(result.projection, { commandRepairs: 0, licenseIds: [otherId], licenseRepairs: 1,
    licenseFailures: 1, remainingMismatches: 1 });
  const statements = query.mock.calls.map(({ arguments: [sql] }) => sql);
  assert.deepEqual(statements.filter((sql) => sql.includes('SAVEPOINT')), [
    `SAVEPOINT ${savepoint}`, `ROLLBACK TO SAVEPOINT ${savepoint}`, `RELEASE SAVEPOINT ${savepoint}`,
    `SAVEPOINT ${savepoint}`, `RELEASE SAVEPOINT ${savepoint}`,
  ]);
  assert.equal(statements.at(-1), 'COMMIT');
  assert.equal(warn.mock.calls[0].arguments[0].failureCode, 'LICENSE_CANONICAL_PROJECTION_MISMATCH');
  assert.equal(warn.mock.calls[1].arguments[0].licenseFailures, 1);
});
