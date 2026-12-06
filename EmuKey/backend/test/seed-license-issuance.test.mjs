import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeFunctionData } from 'viem';
import { licenseRegistryAbi } from '../dist/modules/blockchain/infrastructure/license-registry-contract.js';
import { entitlementsHash, providerNamespaceDigest } from '../dist/platform/crypto/license-crypto.js';
import { planSeedLicense, prepareSeedIssue } from '../dist/platform/database/seed-license-issuance.js';

const now = new Date('2026-12-06T10:00:00Z');
const chain = { network: 'sepolia', chainId: 11155111, contractAddress: `0x${'1'.repeat(40)}`,
  namespaceContractAddress: `0x${'2'.repeat(40)}` };
const fixture = {
  commandId: '14b9a790-7f7b-2815-0ae5-86d11efca2e2',
  licenseId: '9ffdefa5-99f0-4f3a-b346-8830d444f8bc',
  activationCommitment: `0x${'a'.repeat(64)}`, planCommitment: `0x${'b'.repeat(64)}`,
  expiresAt: new Date('2027-10-21T11:35:45.947Z'), keyVersion: 1, maxActiveDevices: 4,
  planId: '9ffdefa5-99f0-4f3a-b346-8830d444f8bd', planVersion: 1,
  productId: '9ffdefa5-99f0-4f3a-b346-8830d444f8be',
  providerAddress: `0x${'3'.repeat(40)}`, providerNamespace: 'demo-provider',
  status: 'PENDING_ONCHAIN', trust: 'PENDING_FINALITY', fulfillmentMode: 'LEGACY_DEVICE',
  fixtureOrder: true, commandMatchesLicense: true, commandIsLegacyFixture: true,
  commandIsRealIssue: false, eventIsLegacyFixture: true, confirmed: false,
  hasOtherEvents: false, hasOtherCommands: false,
};

test('plans only unexpired fixtures for real issuance and keeps the original expiry', () => {
  assert.equal(planSeedLicense(fixture, now), 'QUEUE_ISSUE');
  assert.equal(planSeedLicense({ ...fixture, expiresAt: new Date('2026-11-21T11:35:45.947Z') }, now), 'ABANDON_EXPIRED');
  assert.equal(planSeedLicense({ ...fixture, expiresAt: new Date(now.getTime() + 300) }, now), 'ABANDON_EXPIRED');

  const { input, data, to } = prepareSeedIssue(fixture, chain);
  const decoded = decodeFunctionData({ abi: licenseRegistryAbi, data });
  assert.equal(to, chain.contractAddress);
  assert.equal(decoded.functionName, 'issueLicense');
  assert.equal(decoded.args[8], 1n);
  assert.equal(decoded.args[10], BigInt(Math.floor(fixture.expiresAt.getTime() / 1000)));
  assert.equal(input.payloadHash, entitlementsHash(input.payload));
});

test('uses the namespace registry for namespace-only provider snapshots', () => {
  const { input, data, to } = prepareSeedIssue({ ...fixture, providerAddress: null }, chain);
  assert.equal(to, chain.namespaceContractAddress);
  assert.equal(input.payload.providerNamespace, providerNamespaceDigest(fixture.providerNamespace));
  assert.equal(decodeFunctionData({ abi: licenseRegistryAbi, data }).functionName, 'issueLicenseForProvider');
});

test('skips confirmed and already-filed commands and fails closed on unexpected state', () => {
  assert.equal(planSeedLicense({ ...fixture, confirmed: true, hasOtherEvents: true }, now), 'SKIP_CONFIRMED');
  assert.equal(planSeedLicense({ ...fixture, commandIsRealIssue: true, commandIsLegacyFixture: false,
    eventIsLegacyFixture: false }, now), 'SKIP_ALREADY_PREPARED');
  for (const change of [{ hasOtherEvents: true }, { hasOtherCommands: true },
    { commandIsLegacyFixture: false }, { eventIsLegacyFixture: false }, { fixtureOrder: false }]) {
    assert.throws(() => planSeedLicense({ ...fixture, ...change }, now), /SEED_ISSUE_UNEXPECTED_STATE/);
  }
});
