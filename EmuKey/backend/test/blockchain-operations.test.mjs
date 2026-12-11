import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { PassThrough } from 'node:stream';
import { after, before, beforeEach, mock, test } from 'node:test';
import { setTimeout } from 'node:timers';
import { Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { LoggerModule } from 'nestjs-pino';
import request from 'supertest';
import { createPublicClient, keccak256 } from 'viem';

import { BlockchainReconciliationService } from '../dist/modules/blockchain/application/blockchain-reconciliation.service.js';
import { ChainCommandService } from '../dist/modules/blockchain/application/chain-command.service.js';
import { ChainIndexerService } from '../dist/modules/blockchain/application/chain-indexer.service.js';
import { RpcChainIndexerService } from '../dist/modules/blockchain/application/rpc-chain-indexer.service.js';
import { ChainCommandRepository } from '../dist/modules/blockchain/infrastructure/chain-command.repository.js';
import { ChainEventRepository } from '../dist/modules/blockchain/infrastructure/chain-event.repository.js';
import { ViemChainEventSource } from '../dist/modules/blockchain/infrastructure/viem-chain-event-source.js';
import { ViemChainRelayer } from '../dist/modules/blockchain/infrastructure/viem-chain-relayer.js';
import { BlockchainOperationsController } from '../dist/modules/blockchain/presentation/blockchain-operations.controller.js';
import { CHAIN_RECONCILIATION_JOB, ChainReconciliationProcessor } from '../dist/modules/blockchain/worker/chain-command.processor.js';
import { IdentityService } from '../dist/modules/identity-access/identity.service.js';
import { ChainRpcError, createViemRpcTransport } from '../dist/platform/blockchain/viem-rpc-transport.js';
import { ApiExceptionFilter } from '../dist/platform/http/api-exception.filter.js';
import { errorDiagnostics } from '../dist/platform/observability/error-diagnostics.js';

const base = '/api/v1/operations/blockchain';
const commandId = '9ffdefa5-99f0-4f3a-b346-8830d444f8bc';
const licenseId = '9ffdefa5-99f0-4f3a-b346-8830d444f8bd';
const commandPath = `${base}/commands/${commandId}/reconcile`;
const hash = `0x${'a'.repeat(64)}`;
const blockHash = `0x${'b'.repeat(64)}`;
const registryOwner = { network: 'sepolia', chainId: 11155111, contractAddress: `0x${'c'.repeat(40)}` };
const expiration = new Date('2027-01-01T00:00:00Z');
const updatedAt = new Date('2026-12-06T00:00:00Z');
const secret = 'test-rpc-vendor-secret';
const stream = new PassThrough();
let log = '';
let app;
let row;
let status;
let legacySchema;
let receiptError;
let scanRpc;
stream.on('data', (data) => { log += data.toString(); });

function commandView() {
  return { commandId, licenseId, publicLicenseId: 'EK-PUBLIC', status, commandType: 'ISSUE_LICENSE',
    updatedAt, lastError: `Vendor failed at https://example.test/${secret}`, attemptCount: 1, transactionHash: hash };
}

const transactionQuery = mock.fn(async (sql) => {
  if (sql.includes('WITH candidate') && legacySchema) {
    throw Object.assign(new Error('column "verified_historical_nonce" does not exist'), {
      code: '42703', detail: secret,
    });
  }
  if (sql.includes('FOR NO KEY UPDATE NOWAIT')) return { rows: row ? [row] : [] };
  return { rows: [] };
});
const query = mock.fn(async (sql) => {
  if (sql.includes('AS "leaseActive"')) return { rows: row ? [{
    id: row.id, status: row.status, transactionHash: row.transaction_hash, receiptStatus: row.receipt_status,
    hasHistoricalNonce: row.verified_historical_nonce != null, leaseActive: row.lease_active,
    network: row.network, chainId: row.chain_id, contractAddress: row.contract_address,
  }] : [] };
  if (sql.includes('ORDER BY c.updated_at')) return { rows: [commandView(), commandView()] };
  if (sql.includes('JOIN licenses l')) return { rows: [{
    ...commandView(), licenseStatus: 'ACTIVE', expiresAt: expiration, lastAppliedChainEventId: null,
  }] };
  if (sql.includes('FROM licenses WHERE id=')) return { rows: [{
    licenseId, publicLicenseId: 'EK-PUBLIC', status: 'ACTIVE', expiresAt: expiration, lastAppliedChainEventId: null,
  }] };
  if (sql.includes('ORDER BY license_command_sequence')) return { rows: [{ id: commandId }] };
  return { rows: [{}] };
});
const pool = { query, connect: async () => ({ query: transactionQuery, release() {} }) };
const receipt = mock.fn(async () => {
  if (receiptError) throw receiptError;
  return { status: 'SUCCESS', transactionHash: hash, blockHash, blockNumber: 900 };
});
const broadcast = mock.fn();
const commands = new ChainCommandService(new ChainCommandRepository(pool), { receipt, broadcast }, {});
const registry = { indexCommand: mock.fn(async () => { status = 'CONFIRMED'; }), canonicalTime: async () => updatedAt };
const indexer = { registry: async () => registry, poll: mock.fn(async () => {
  if (scanRpc) await scanRpc.contractEvents(1, 10);
  return null;
}), canonicalTime: async () => updatedAt };
const projections = {
  reconcileCanonicalProjections: mock.fn(async () => ({ commandRepairs: 0, licenseRepairs: 0, licenseFailures: 0, expiredLicenseIds: [] })),
  deriveExpiredFromCanonicalChain: mock.fn(async () => []),
};

before(async () => {
  const module = await Test.createTestingModule({
    imports: [LoggerModule.forRoot({ pinoHttp: [{ autoLogging: false }, stream] })],
    controllers: [BlockchainOperationsController],
    providers: [
      { provide: IdentityService, useValue: { authenticate: (role) => ({ role, sub: 'actor', sessionVersion: 1 }) } },
      { provide: BlockchainReconciliationService, useValue: new BlockchainReconciliationService(pool, commands, indexer, projections) },
    ],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new ApiExceptionFilter());
  await app.init();
});
after(async () => { await app?.close(); });
beforeEach(() => {
  status = 'SUBMITTED_UNKNOWN';
  legacySchema = false;
  receiptError = undefined;
  scanRpc = undefined;
  row = {
    id: commandId, license_id: licenseId, status, payload_hash: Buffer.alloc(32),
    contract_address: registryOwner.contractAddress, chain_id: registryOwner.chainId,
    network: registryOwner.network, transaction_hash: hash, receipt_status: 'PENDING',
  };
  log = '';
  for (const fn of [query, transactionQuery, receipt, broadcast, registry.indexCommand, indexer.poll,
    projections.reconcileCanonicalProjections, projections.deriveExpiredFromCanonicalChain]) {
    fn.mock.resetCalls();
  }
});

function api(method, path, role = 'SYSTEM_ADMIN') {
  return request(app.getHttpServer())[method](path).set('Authorization', `Bearer ${role}`);
}

test('reports the missing nonce migration as 503 and logs the original message and stack', async () => {
  legacySchema = true;
  const { body } = await api('post', `${base}/reconcile`).expect(503);
  assert.equal(body.error.code, 'CHAIN_DB_MIGRATION_REQUIRED');
  assert.equal(indexer.poll.mock.callCount(), 0);
  const entry = JSON.parse(log);
  assert.equal(entry.traceId, body.error.traceId);
  assert.equal(entry.sqlState, '42703');
  assert.match(entry.errorMessage, /verified_historical_nonce/);
  assert.match(entry.errorStack, /ChainCommandService.reconcileUnknown/);
  assert.ok(!log.includes(secret));
});

test('lists open commands with validated pagination and an optional license filter', async () => {
  const { body } = await api('get', `${base}/commands?page=2&pageSize=1&licenseId=${licenseId}`).expect(200);
  assert.deepEqual([body.page, body.pageSize, body.hasNextPage, body.items.length], [2, 1, true, 1]);
  assert.equal(body.items[0].lastError, 'CHAIN_COMMAND_FAILED');
  assert.deepEqual(query.mock.calls[0].arguments[1], [
    ['PENDING', 'SUBMITTED', 'SUBMITTED_UNKNOWN', 'RETRYABLE_FAILED', 'DEAD_LETTER'], 2, 1, licenseId,
  ]);
  await api('get', `${base}/commands?pageSize=101`).expect(400);
  await api('get', `${base}/commands?licenseId=invalid`).expect(400);
  await api('get', `${base}/commands?pageSize=1&pageSize=2`).expect(400);
});

test('checks only the selected command and returns the updated license and command', async () => {
  const { body } = await api('post', commandPath).expect(200);
  assert.equal(body.command.commandId, commandId);
  assert.equal(body.command.status, 'CONFIRMED');
  assert.equal(body.license.status, 'ACTIVE');
  assert.equal(body.license.licenseId, licenseId);
  assert.deepEqual(receipt.mock.calls[0].arguments, [hash]);
  assert.deepEqual(registry.indexCommand.mock.calls[0].arguments, [
    commandId, hash, { blockNumber: 900, blockHash, status: 'SUCCESS', transactionHash: hash },
  ]);
  assert.deepEqual(projections.reconcileCanonicalProjections.mock.calls[0].arguments, [1, licenseId, commandId, updatedAt]);
  const claim = transactionQuery.mock.calls.find(({ arguments: [sql] }) => sql.includes('FOR NO KEY UPDATE NOWAIT'));
  assert.deepEqual(claim.arguments[1], [commandId]);
  assert.equal(broadcast.mock.callCount(), 0);
  assert.equal(indexer.poll.mock.callCount(), 0);
});

test('reconciles submitted commands and projections for a selected license', async () => {
  const { body } = await api('post', `${base}/licenses/${licenseId}/reconcile`).expect(200);
  assert.deepEqual(body.reconciledCommandIds, [commandId]);
  assert.equal(body.license.licenseId, licenseId);
  assert.deepEqual(projections.reconcileCanonicalProjections.mock.calls[0].arguments, [1, licenseId, undefined, updatedAt]);
});

test('enforces auth, UUID validation, 404, and state and claim conflicts', async () => {
  await request(app.getHttpServer()).post(commandPath).expect(401);
  await api('post', commandPath, 'SUPPORT_STAFF').expect(403);
  await api('get', `${base}/commands`, 'CUSTOMER').expect(403);
  await api('post', `${base}/commands/invalid/reconcile`).expect(400);
  row.status = 'CONFIRMED';
  const terminal = await api('post', commandPath).expect(409);
  assert.equal(terminal.body.error.code, 'CHAIN_COMMAND_NOT_RECONCILABLE');
  row.status = 'SUBMITTED';
  row.lease_active = true;
  const busy = await api('post', commandPath).expect(409);
  assert.equal(busy.body.error.code, 'CHAIN_COMMAND_RECONCILIATION_BUSY');
  row = undefined;
  const missing = await api('post', commandPath).expect(404);
  assert.equal(missing.body.error.code, 'CHAIN_COMMAND_NOT_FOUND');
  assert.equal(receipt.mock.callCount(), 0);
});

test('returns a retryable HTTP status for receipt RPC outages without leaking the URL', async () => {
  receiptError = new ChainRpcError('CHAIN_RPC_RECEIPT_FAILED', new Error(`https://example.test/${secret}`));
  const { body } = await api('post', commandPath).expect(503);
  assert.equal(body.error.code, 'CHAIN_RPC_UNAVAILABLE');
  assert.match(log, /CHAIN_RPC_RECEIPT_FAILED/);
  assert.ok(!log.includes(secret));
  assert.equal(registry.indexCommand.mock.callCount(), 0);
  assert.equal(transactionQuery.mock.callCount(), 0);
});

async function rpcServer(t, respond) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { id, method, params } = JSON.parse(Buffer.concat(chunks));
    calls.push({ method, params });
    const { status = 200, disconnect, ...payload } = respond(method);
    if (disconnect) return res.destroy();
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id, ...payload }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}/${secret}`, calls };
}

test('fails over on capacity, rate limits, network failures and upstream HTTP errors', async (t) => {
  const warn = t.mock.method(Logger.prototype, 'warn', () => {});
  for (const response of [
    { error: { code: -32003, message: 'Monthly capacity limit exceeded' } },
    { error: { code: -32005, message: 'Limit exceeded' } },
    { status: 429, error: { code: -32000, message: 'Too many requests' } },
    { status: 503, error: { code: -32000, message: 'Upstream unavailable' } },
    { disconnect: true },
  ]) {
    const primary = await rpcServer(t, () => response);
    const standby = await rpcServer(t, () => ({ result: '0x10' }));
    const client = createPublicClient({ transport: createViemRpcTransport(primary.url, standby.url) });
    assert.equal(await client.getBlockNumber(), 16n);
    assert.equal(primary.calls.length, 1);
    assert.equal(standby.calls.length, 1);
  }
  assert.equal(warn.mock.callCount(), 1);
  assert.ok(!String(warn.mock.calls[0].arguments[0]).includes(secret));
});

test('throws deterministic call and raw transaction errors immediately', async (t) => {
  const primary = await rpcServer(t, (method) => ({ error: method === 'eth_call'
    ? { code: -32000, message: 'execution reverted: pruned history unavailable' }
    : { code: -32602, message: 'invalid params' } }));
  const standby = await rpcServer(t, () => ({ result: '0x' }));
  const client = createPublicClient({ transport: createViemRpcTransport(primary.url, standby.url) });
  await assert.rejects(client.request({ method: 'eth_call', params: [{}] }), /execution reverted/);
  await assert.rejects(client.sendRawTransaction({ serializedTransaction: '0x12' }), /invalid params/i);
  assert.equal(primary.calls.length, 2);
  assert.equal(standby.calls.length, 0);
});

const prunedHistory = { error: { code: 4444, message: 'pruned history unavailable' } };
const headLag = { error: { code: -32602, message: 'block range extends beyond current head block: requested 12280968, head 12280967' } };

test('retries head lag on the same provider for block reads', async (t) => {
  await Promise.all([
    ['eth_getLogs', [{ fromBlock: '0x10', toBlock: '0x20' }], headLag.error.message],
    ['eth_getBlockByNumber', ['0x20', false], 'requested block 32, head 31'],
    ['eth_getBlockByHash', [blockHash, false], 'unknown block'],
    ['eth_getTransactionReceipt', [hash], 'block not found'],
    ['eth_call', [{}, '0x20'], 'header not found'],
  ].map(async ([method, params, message]) => {
    let attempts = 0;
    const primary = await rpcServer(t, () => attempts++ === 0 ? { error: { code: -32602, message } } : { result: [] });
    const standby = await rpcServer(t, () => ({ result: [] }));
    const client = createPublicClient({ transport: createViemRpcTransport(primary.url, standby.url) });
    assert.deepEqual(await client.request({ method, params }), []);
    assert.equal(primary.calls.length, 2);
    assert.equal(standby.calls.length, 0);
  }));
});

test('fails over after three lag attempts per provider and throttles persistent lag warnings by RPC code', async (t) => {
  const order = [];
  const primary = await rpcServer(t, () => { order.push('primary'); return headLag; });
  const standby = await rpcServer(t, () => { order.push('fallback'); return headLag; });
  t.mock.method(Logger.prototype, 'warn', () => {});
  const source = new ViemChainEventSource({ ...registryOwner, rpcUrl: primary.url, fallbackRpcUrl: standby.url });
  const failure = await source.contractEvents(1, 10).catch((error) => error);
  assert.equal(failure.code, 'CHAIN_RPC_UNAVAILABLE');
  assert.deepEqual(failure.failure, { reason: 'lag', rpcCode: -32602, httpStatus: 200 });
  assert.deepEqual(order, ['primary', 'primary', 'primary', 'fallback', 'fallback', 'fallback']);

  let rpcError = failure;
  const processor = new ChainReconciliationProcessor({
    runAutomatic: async () => { throw rpcError; },
  });
  const warn = mock.fn();
  const error = mock.fn();
  t.mock.method(processor.logger, 'warn', warn);
  t.mock.method(processor.logger, 'error', error);
  let time = 100_000;
  t.mock.method(Date, 'now', () => time);
  const poll = () => processor.process({ id: 'poller', name: CHAIN_RECONCILIATION_JOB });

  await assert.rejects(poll(), { code: 'CHAIN_RPC_UNAVAILABLE' });
  rpcError = new ChainRpcError('CHAIN_RPC_BLOCK_TIMESTAMP_FAILED', failure);
  await assert.rejects(poll(), { code: 'CHAIN_RPC_UNAVAILABLE' });
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(warn.mock.calls[0].arguments[0].reason, 'lag');
  time += 60_000;
  await assert.rejects(poll(), { code: 'CHAIN_RPC_UNAVAILABLE' });
  time += 300_000;
  await assert.rejects(poll(), { code: 'CHAIN_RPC_UNAVAILABLE' });
  assert.equal(warn.mock.callCount(), 3);
  assert.equal(error.mock.callCount(), 0);
});

test('keeps genuine invalid params and lag-like errors outside block reads deterministic', async (t) => {
  const primary = await rpcServer(t, (method) => method === 'eth_getLogs'
    ? { error: { code: -32602, message: 'invalid params' } }
    : headLag);
  const standby = await rpcServer(t, () => ({ result: [] }));
  const source = new ViemChainEventSource({ ...registryOwner, rpcUrl: primary.url, fallbackRpcUrl: standby.url });
  const client = createPublicClient({ transport: createViemRpcTransport(primary.url, standby.url) });
  for (const read of [
    () => source.contractEvents(1, 10),
    () => client.request({ method: 'eth_call', params: [{}, 'latest'] }),
    () => client.sendRawTransaction({ serializedTransaction: '0x12' }),
  ]) {
    await assert.rejects(read(), (error) => {
      const rpc = error instanceof ChainRpcError ? error : new ChainRpcError('CHAIN_RPC_TEST_FAILED', error);
      assert.deepEqual(rpc.failure, { reason: 'deterministic', rpcCode: -32602 });
      assert.equal(rpc.code, undefined);
      return true;
    });
  }
  assert.equal(primary.calls.length, 3);
  assert.equal(standby.calls.length, 0);
});

test('retries pruned history at the same provider and returns the second result', async (t) => {
  let attempts = 0;
  const primary = await rpcServer(t, () => attempts++ === 0 ? prunedHistory : { result: [] });
  const standby = await rpcServer(t, () => ({ result: [] }));
  const client = createPublicClient({ transport: createViemRpcTransport(primary.url, standby.url) });
  assert.deepEqual(await client.request({ method: 'eth_getLogs', params: [{}] }), []);
  assert.equal(primary.calls.length, 2);
  assert.equal(standby.calls.length, 0);
});

test('retries persistent history failures at both providers and reports an identifiable 503', async (t) => {
  const order = [];
  const primary = await rpcServer(t, () => { order.push('primary'); return prunedHistory; });
  const standby = await rpcServer(t, () => {
    order.push('fallback');
    return { error: { code: -32000, message: 'missing trie node' } };
  });
  const source = new ViemChainEventSource({ ...registryOwner, rpcUrl: primary.url, fallbackRpcUrl: standby.url });
  const contractEvents = mock.fn((from, to) => source.contractEvents(from, to));
  const claimRange = mock.fn(async () => ({ fromBlock: 1, toBlock: 10 }));
  const release = mock.fn();
  const completeRange = mock.fn();
  const index = new RpcChainIndexerService({ claimRange, completeRange, release, eventIdentities: async () => [] }, {}, {
    contractEvents, latestBlock: async () => 1000, blockHash: async () => blockHash,
  }, { ...registryOwner, deploymentBlock: 1, requiredConfirmations: 2, batchSize: 10, maxBatchSize: 30 });
  await assert.rejects(index.poll('worker'), { code: 'CHAIN_RPC_HISTORY_UNAVAILABLE' });
  assert.deepEqual(order, [
    'primary', 'primary', 'primary', 'primary', 'fallback', 'fallback', 'fallback', 'fallback',
  ]);
  assert.equal(release.mock.callCount(), 1);
  assert.equal(completeRange.mock.callCount(), 0);
  contractEvents.mock.mockImplementation(async () => []);
  assert.equal(await index.poll('worker'), 0);
  assert.deepEqual(claimRange.mock.calls.map(({ arguments: args }) => args[4]), [10, 10]);

  const quota = await rpcServer(t, () => ({ status: 429 }));
  scanRpc = new ViemChainEventSource({ ...registryOwner, rpcUrl: quota.url, fallbackRpcUrl: standby.url });
  const { body } = await api('post', `${base}/reconcile`).expect(503);
  assert.equal(body.error.code, 'CHAIN_RPC_UNAVAILABLE');
  assert.equal(quota.calls.length, 1);
  assert.equal(standby.calls.length, 8);
});

test('honors cancellation during history retry backoff and keeps raw submission single-attempt for history failures', async (t) => {
  const controller = new globalThis.AbortController();
  const primary = await rpcServer(t, (method) => {
    if (method === 'eth_getLogs') setTimeout(() => controller.abort(), 50);
    return prunedHistory;
  });
  const standby = await rpcServer(t, () => ({ result: [] }));
  const client = createPublicClient({ transport: createViemRpcTransport(primary.url, standby.url) });
  await assert.rejects(client.request({ method: 'eth_getLogs', params: [{}] }, { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(client.sendRawTransaction({ serializedTransaction: '0x12' }), /pruned history unavailable/);
  assert.equal(primary.calls.length, 2);
  assert.equal(standby.calls.length, 0);
});

test('coalesces consecutive reconciliation RPC warnings and keeps full diagnostics for other failures', async (t) => {
  const primary = await rpcServer(t, () => prunedHistory);
  const source = new ViemChainEventSource({ ...registryOwner, rpcUrl: primary.url });
  const failure = await source.contractEvents(1, 10).catch((error) => error);
  const runAutomatic = mock.fn(async () => { throw failure; });
  const processor = new ChainReconciliationProcessor({ runAutomatic });
  const warn = t.mock.method(Logger.prototype, 'warn', () => {});
  const error = t.mock.method(Logger.prototype, 'error', () => {});
  const now = t.mock.method(Date, 'now', () => 100_000);
  const job = { id: 'poller', name: CHAIN_RECONCILIATION_JOB };

  await assert.rejects(processor.process(job), { code: 'CHAIN_RPC_HISTORY_UNAVAILABLE' });
  await assert.rejects(processor.process(job), { code: 'CHAIN_RPC_HISTORY_UNAVAILABLE' });
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(error.mock.callCount(), 0);
  now.mock.mockImplementation(() => 160_000);
  await assert.rejects(processor.process(job), { code: 'CHAIN_RPC_HISTORY_UNAVAILABLE' });
  assert.equal(warn.mock.callCount(), 2);
  assert.equal(warn.mock.calls[1].arguments[0].repeatCount, 2);

  runAutomatic.mock.mockImplementation(async () => { throw new Error('CHAIN_EVENT_INCOMPLETE'); });
  await assert.rejects(processor.process(job), /CHAIN_EVENT_INCOMPLETE/);
  assert.equal(error.mock.callCount(), 1);
  assert.match(error.mock.calls[0].arguments[0].errorStack, /CHAIN_EVENT_INCOMPLETE/);
});

test('carries fallback HTTP status and RPC code through decoded event and timestamp wrappers', async (t) => {
  const quota = await rpcServer(t, () => ({ status: 429 }));
  const fallback = await rpcServer(t, () => ({ status: 503, error: { code: -32603, message: `Upstream error ${secret}` } }));
  const source = new ViemChainEventSource({ ...registryOwner, rpcUrl: quota.url, fallbackRpcUrl: fallback.url });
  for (const [operation, read] of [
    ['CHAIN_RPC_GET_EVENTS_FAILED', () => source.contractEvents(1, 10)],
    ['CHAIN_RPC_BLOCK_TIMESTAMP_FAILED', () => source.blockTimestamp(10)],
  ]) {
    await assert.rejects(read(), (error) => {
      assert.equal(error.operation, operation);
      assert.deepEqual(error.failure, { reason: 'transient', httpStatus: 503, rpcCode: -32603 });
      return true;
    });
  }
});

test('throttles per operation across poll successes and escalates once per RPC outage', async (t) => {
  const sensitive = `https://example.test/${secret}`;
  const failedLogs = new ChainRpcError('CHAIN_RPC_GET_EVENTS_FAILED', new Error('fetch failed', {
    cause: Object.assign(new Error(sensitive), { code: 'ECONNRESET' }),
  }));
  const failedTime = new ChainRpcError('CHAIN_RPC_BLOCK_TIMESTAMP_FAILED', new Error(`timed out ${sensitive}`));
  let failure = new Error('OUTER_WRAPPER', { cause: failedLogs });
  let time = 100_000;
  const processor = new ChainReconciliationProcessor({
    runAutomatic: async () => { if (failure) throw failure; },
  });
  t.mock.method(Date, 'now', () => time);
  const warn = t.mock.method(Logger.prototype, 'warn', () => {});
  const error = t.mock.method(Logger.prototype, 'error', () => {});
  const poll = () => processor.process({ id: 'poller', name: CHAIN_RECONCILIATION_JOB });

  await assert.rejects(poll());
  failure = null;
  time += 1_000;
  await poll();
  failure = failedLogs;
  await assert.rejects(poll());
  failure = failedTime;
  await assert.rejects(poll());
  failure = failedLogs;
  await assert.rejects(poll());
  assert.deepEqual(warn.mock.calls.map(({ arguments: [entry] }) => [entry.operation, entry.reason]), [
    ['CHAIN_RPC_GET_EVENTS_FAILED', 'transient'], ['CHAIN_RPC_BLOCK_TIMESTAMP_FAILED', 'timeout'],
  ]);
  assert.equal(error.mock.callCount(), 0);
  time += 60_000;
  await assert.rejects(poll());
  assert.equal(warn.mock.calls[2].arguments[0].repeatCount, 3);
  time += 240_000;
  await assert.rejects(poll());
  failure = failedTime;
  time += 60_000;
  await assert.rejects(poll());
  assert.equal(error.mock.callCount(), 1);
  assert.equal(error.mock.calls[0].arguments[0].cause.reason, 'transient');

  failure = new ChainRpcError('CHAIN_RPC_GET_EVENTS_FAILED', Object.assign(new Error(`invalid params ${sensitive}`), { code: -32602 }));
  await assert.rejects(poll());
  await assert.rejects(poll());
  assert.equal(error.mock.callCount(), 3);
  assert.equal(error.mock.calls[2].arguments[0].cause.rpcCode, -32602);
  const token = 'UPPERCASE_PROVIDER_TOKEN';
  failure = new ChainRpcError('CHAIN_RPC_GET_EVENTS_FAILED', new Error(token));
  await assert.rejects(poll());
  assert.ok(!JSON.stringify(error.mock.calls[3].arguments[0]).includes(token));
  for (const { arguments: [entry] } of [...warn.mock.calls, ...error.mock.calls]) {
    assert.ok(!JSON.stringify(entry).includes(sensitive));
    assert.ok(!JSON.stringify(entry).includes(secret));
  }
});

test('reports quota from every RPC as 503 and a mixed outage as unavailable', async (t) => {
  const quota = await rpcServer(t, () => ({ error: { code: -32005, message: `Quota exceeded ${secret}` } }));
  const alsoQuota = await rpcServer(t, () => ({ status: 429 }));
  const broken = await rpcServer(t, () => ({ status: 503 }));
  for (const [primary, standby, code] of [
    [quota, alsoQuota, 'CHAIN_RPC_QUOTA_EXCEEDED'],
    [quota, broken, 'CHAIN_RPC_UNAVAILABLE'],
    [broken, quota, 'CHAIN_RPC_UNAVAILABLE'],
  ]) {
    scanRpc = new ViemChainEventSource({ ...registryOwner, rpcUrl: primary.url, fallbackRpcUrl: standby.url });
    const { body } = await api('post', `${base}/reconcile`).expect(503);
    assert.equal(body.error.code, code);
    assert.ok(!JSON.stringify(body).includes(secret));
    assert.ok(!log.includes(secret));
  }
});

test('resends identical signed bytes and resolves duplicate or low nonce responses by hash', async (t) => {
  const primary = await rpcServer(t, () => ({ disconnect: true }));
  const standby = await rpcServer(t, () => ({ error: { code: -32000, message: 'already known' } }));
  const options = { ...registryOwner, rpcUrl: primary.url, fallbackRpcUrl: standby.url, signer: {} };
  const rawTransaction = '0x1234';
  const transaction = { rawTransaction, transactionHash: keccak256(rawTransaction) };
  await new ViemChainRelayer(options).broadcast(transaction);
  assert.deepEqual(primary.calls, standby.calls);
  assert.deepEqual(primary.calls, [{ method: 'eth_sendRawTransaction', params: ['0x1234'] }]);

  const rpc = {
    sendRawTransaction: async () => { throw new Error('nonce too low'); },
    getTransaction: mock.fn(async () => ({ hash: transaction.transactionHash })),
  };
  const relayer = new ViemChainRelayer({ ...options, rpc });
  await relayer.broadcast(transaction);
  assert.deepEqual(rpc.getTransaction.mock.calls[0].arguments, [{ hash: transaction.transactionHash }]);
  rpc.getTransaction.mock.mockImplementation(async () => ({ hash: blockHash }));
  await assert.rejects(relayer.broadcast(transaction), { message: 'CHAIN_SUBMISSION_UNKNOWN' });
});

test('grows catch-up batches, shrinks on lower range hints and preserves overlap', async () => {
  let nextBlock = 103;
  const claimRange = mock.fn(async (_owner, _worker, deployment, head, size, overlap) => {
    const fromBlock = Math.max(deployment, nextBlock - overlap);
    return { fromBlock, toBlock: Math.min(head, fromBlock + size - 1) };
  });
  const completeRange = mock.fn(async (_owner, _worker, { toBlock }) => { nextBlock = toBlock + 1; });
  let providerLimit = 40;
  const contractEvents = mock.fn(async (from, to) => {
    if (to - from + 1 > providerLimit) throw new ChainRpcError('CHAIN_RPC_GET_EVENTS_FAILED',
      new Error(`eth_getLogs supports up to a ${providerLimit} block range`));
    return [];
  });
  const release = mock.fn();
  const index = new RpcChainIndexerService({ claimRange, completeRange, release, eventIdentities: async () => [] }, {}, {
    contractEvents, latestBlock: async () => 1000, blockHash: async () => blockHash,
  }, { ...registryOwner, deploymentBlock: 100, requiredConfirmations: 2, batchSize: 10, maxBatchSize: 30 });
  for (let batch = 0; batch < 3; batch++) await index.poll('worker');
  providerLimit = 8;
  await index.poll('worker');
  providerLimit = 5;
  await index.poll('worker');
  await index.poll('worker');
  assert.deepEqual(claimRange.mock.calls.map(({ arguments: args }) => args.slice(4)),
    [[10, 3], [20, 3], [30, 3], [30, 3], [8, 3], [5, 3]]);
  assert.deepEqual(contractEvents.mock.calls.slice(3, 8).map(({ arguments: args }) => args),
    [[151, 180], [151, 158], [159, 166], [167, 174], [175, 180]]);
  assert.equal(completeRange.mock.callCount(), 6);
  assert.equal(release.mock.callCount(), 0);
});

test('adds the two-block buffer only to checkpoint ranges and old observations', async () => {
  let head = 100;
  const timestamp = mock.fn(async () => updatedAt);
  const contractEvents = mock.fn(async () => []);
  const receiptBlockEvents = mock.fn(async () => []);
  const blockHashAt = mock.fn(async () => blockHash);
  const claimRange = mock.fn(async (_owner, _worker, _deployment, toBlock) => ({ fromBlock: 92, toBlock }));
  const release = mock.fn();
  const completeRange = mock.fn();
  const index = new RpcChainIndexerService({
    claimRange, completeRange, release, eventIdentities: async () => [],
    pendingReceiptBlocks: async (_owner, _deployment, finalized, after) =>
      [93, 96].filter((block) => block <= finalized && block > after)
        .map((blockNumber) => ({ blockNumber, blockHash, targets: [{ commandId, transactionHash: hash }] })),
    commandEventBlocks: async () => [94, 97],
  }, {}, {
    latestBlock: async () => head, contractEvents, receiptBlockEvents, blockHash: blockHashAt, blockTimestamp: timestamp,
  }, { ...registryOwner, deploymentBlock: 90, requiredConfirmations: 4, batchSize: 50 });

  assert.equal(await index.poll('worker'), 0);
  assert.equal(claimRange.mock.calls[0].arguments[3], 95);
  assert.deepEqual(completeRange.mock.calls[0].arguments[2], { fromBlock: 92, toBlock: 95 });
  assert.deepEqual(blockHashAt.mock.calls[0].arguments, [95]);
  const receipt = { blockNumber: 96, blockHash, status: 'SUCCESS', transactionHash: hash };
  await index.indexCommand(commandId, hash, receipt);
  head++;
  await index.indexCommand(commandId, hash, receipt);
  assert.deepEqual(contractEvents.mock.calls.map(({ arguments: args }) => args),
    [[92, 95], [94, 94], [94, 94]]);
  assert.deepEqual(receiptBlockEvents.mock.calls.map(({ arguments: args }) => args),
    [[93, blockHash], [96, blockHash], [96, blockHash], [96, blockHash]]);
  assert.equal(await index.canonicalTime(), updatedAt);
  assert.deepEqual(timestamp.mock.calls[0].arguments, [98]);

  claimRange.mock.mockImplementation(async () => ({ fromBlock: 97, toBlock: 96 }));
  assert.equal(await index.poll('worker'), null);
  assert.equal(release.mock.callCount(), 1);
  assert.equal(completeRange.mock.callCount(), 1);
  assert.equal(blockHashAt.mock.callCount(), 1);
});

test('does not ingest logs for another command in the same receipt block', async () => {
  const uuidHex = (id) => `0x${id.replaceAll('-', '')}`;
  const target = { args: { commandId: uuidHex(commandId), licenseId: uuidHex(licenseId), status: 2 },
    eventName: 'LicenseStatusChanged', transactionHash: hash, blockHash, blockNumber: 900n, logIndex: 0 };
  const unrelated = { ...target, args: { ...target.args, commandId: uuidHex(licenseId) }, logIndex: 1 };
  const ingest = mock.fn();
  const eventIdentities = mock.fn(async () => []);
  const index = new RpcChainIndexerService({
    commandEventBlocks: async () => [], eventIdentities,
    commandContext: async () => ({ commandId, licenseId, providerUserId: 'provider' }),
  }, { ingest }, {
    latestBlock: async () => 910, receiptBlockEvents: async () => [target, unrelated],
  }, { ...registryOwner, deploymentBlock: 800, requiredConfirmations: 2, batchSize: 500 });
  await index.indexCommand(commandId, hash, { blockNumber: 900, blockHash, status: 'SUCCESS', transactionHash: hash });
  assert.equal(eventIdentities.mock.calls[0].arguments[3], commandId);
  assert.equal(ingest.mock.callCount(), 1);
  assert.equal(ingest.mock.calls[0].arguments[0].chainCommandId, commandId);
  assert.equal(ingest.mock.calls[0].arguments[0].confirmationCount, 11);
});

test('logs PostgreSQL identifiers without exposing the error detail, query or credentials', () => {
  const error = Object.assign(new Error(`new row violates a check: ${secret}`), {
    code: '23514', constraint: 'ck_chain_events_values', table: 'chain_events',
    column: 'block_hash', detail: `Failing row contains (${secret})`, query: secret,
  });
  const diagnostics = errorDiagnostics(new Error('CHAIN_INGEST_FAILED', { cause: error }));
  assert.equal(diagnostics.sqlState, '23514');
  assert.equal(diagnostics.constraint, 'ck_chain_events_values');
  assert.equal(diagnostics.table, 'chain_events');
  assert.equal(diagnostics.column, 'block_hash');
  assert.ok(!JSON.stringify(diagnostics).includes(secret));
  error.column = `https://rpc.example/${secret}`;
  assert.equal(errorDiagnostics(error).column, undefined);
});

test('retains safe P0001 project codes and maps projection trigger errors', () => {
  for (const [message, expected] of [
    ['CHAIN_PROJECTION_REJECTED', 'CHAIN_PROJECTION_REJECTED'],
    ['License expiry changes only once with exact renewal apply or rollback', 'LICENSE_EXPIRY_RENEWAL_EVIDENCE_REQUIRED'],
    ['Invalid activation key trust transition: TRUSTED -> PENDING_FINALITY', 'LICENSE_KEY_TRUST_TRANSITION_INVALID'],
  ]) {
    const result = errorDiagnostics(Object.assign(new Error(message), { code: 'P0001', detail: secret }));
    assert.equal(result.failureCode, expected);
    assert.equal(result.errorMessage, expected);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  const unknown = errorDiagnostics(Object.assign(new Error(`trigger included https://rpc.example/${secret}`), { code: 'P0001' }));
  assert.equal(unknown.errorMessage, 'PostgreSQL error (P0001)');
  assert.ok(!JSON.stringify(unknown).includes(secret));
});

test('replays a receipt-indexed rotation without the old command payload fields', async () => {
  const uuidHex = (id) => `0x${id.replaceAll('-', '')}`;
  const eventId = '9ffdefa5-99f0-4f3a-b346-8830d444f8be';
  const providerUserId = '9ffdefa5-99f0-4f3a-b346-8830d444f8bf';
  const blockNumber = 12109661;
  const logIndex = 137;
  const activationCommitment = `0x${'c'.repeat(64)}`;
  const log = {
    args: { commandId: uuidHex(commandId), licenseId: uuidHex(licenseId),
      activationCommitment, activationKeyVersion: 2n },
    eventName: 'ActivationKeyRotated', transactionHash: hash, blockHash,
    blockNumber: BigInt(blockNumber), logIndex,
  };
  // The receipt path has already committed this row. Its legacy command has
  // no previousActivationCommitment or previousKeyVersion in its payload.
  const observed = { id: eventId, blockHash, logIndex, transactionHash: hash,
    previous_activation_commitment: Buffer.alloc(32, 0xdd), previous_activation_key_version: 1 };
  const eventQuery = mock.fn(async (sql, params) => {
    if (sql.includes('INSERT INTO chain_events')) {
      assert.deepEqual(params.slice(1, 14), [commandId, 'KEY_ROTATED', providerUserId, licenseId, null,
        registryOwner.network, registryOwner.chainId, registryOwner.contractAddress,
        hash, logIndex, blockNumber, blockHash, 4]);
      const decoded = JSON.parse(params[14]);
      assert.deepEqual(decoded, { activationCommitment, keyVersion: 2 });
      assert.match(sql, /observed\.chain_command_id = command\.id/);
      assert.match(sql, /observed\.transaction_hash = \$10\s+AND observed\.log_index = \$11/);
      // The check runs even though ON CONFLICT will do nothing for this row.
      const previousCommitment = /COALESCE\(observed\.previous_activation_commitment,/.test(sql)
        ? observed.previous_activation_commitment : null;
      const previousVersion = /COALESCE\(observed\.previous_activation_key_version,/.test(sql)
        ? observed.previous_activation_key_version : null;
      if (previousCommitment?.length !== 32 || previousVersion + 1 !== decoded.keyVersion) {
        throw Object.assign(new Error('PostgreSQL check violation'), {
          code: '23514', constraint: 'ck_chain_events_activation_shape',
        });
      }
      assert.match(sql, /WHERE chain_events\.finality_status='REORGED'/);
      return { rows: [] };
    }
    if (sql.includes('SELECT id FROM chain_events')) {
      return { rows: [{ id: eventId }] };
    }
    if (sql.startsWith('SELECT license_id FROM chain_events')) return { rows: [{ license_id: licenseId }] };
    if (sql.startsWith('SELECT id FROM licenses')) return { rows: [{ id: licenseId }] };
    if (sql.includes("WHERE id=$1 AND finality_status='CONFIRMED'")) {
      assert.deepEqual(params, [eventId, 4, blockHash]);
      return { rows: [{ id: eventId }] };
    }
    return { rows: [] };
  });
  const events = new ChainEventRepository({ connect: async () => ({ query: eventQuery, release() {} }) });
  const range = { fromBlock: blockNumber - 2, toBlock: blockNumber };
  const completeRange = mock.fn();
  const release = mock.fn();
  const index = new RpcChainIndexerService({
    claimRange: async () => range, completeRange, release,
    eventIdentities: async () => [observed],
    commandContext: async () => ({ commandId, licenseId, providerUserId }),
  }, new ChainIndexerService(events, 2), {
    latestBlock: async () => blockNumber + 3, contractEvents: async () => [log], blockHash: async () => blockHash,
  }, { ...registryOwner, deploymentBlock: blockNumber - 100, requiredConfirmations: 2, batchSize: 500 });
  assert.equal(await index.poll('test-worker'), 1);
  assert.equal(eventQuery.mock.calls.some(({ arguments: [sql] }) => sql.includes('UPDATE licenses')), false);
  assert.equal(eventQuery.mock.calls.some(({ arguments: [sql] }) => sql.includes('UPDATE chain_commands')), false);
  assert.equal(release.mock.callCount(), 0);
  assert.deepEqual(completeRange.mock.calls[0].arguments.slice(1), ['test-worker', range, blockHash]);
});
