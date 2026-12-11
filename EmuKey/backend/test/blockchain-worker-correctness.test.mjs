import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';
import { ReadableStream } from 'node:stream/web';
import { test } from 'node:test';
import { clearInterval, setImmediate, setInterval } from 'node:timers';
import { URL } from 'node:url';
import { createPublicClient } from 'viem';
import { ChainCommandRepository, ChainCommandClaimLostError } from '../dist/modules/blockchain/infrastructure/chain-command.repository.js';
import { ChainCommandService } from '../dist/modules/blockchain/application/chain-command.service.js';
import { BlockchainReconciliationService } from '../dist/modules/blockchain/application/blockchain-reconciliation.service.js';
import { ChainEventRepository } from '../dist/modules/blockchain/infrastructure/chain-event.repository.js';
import { ChainIndexerCheckpointRepository } from '../dist/modules/blockchain/infrastructure/chain-indexer-checkpoint.repository.js';
import { CompositeChainRpcIndexer, RpcChainIndexerService } from '../dist/modules/blockchain/application/rpc-chain-indexer.service.js';
import { ViemChainEventSource } from '../dist/modules/blockchain/infrastructure/viem-chain-event-source.js';
import { ChainCommandScheduler } from '../dist/modules/blockchain/worker/chain-command.scheduler.js';
import { ChainCommandProcessor, ChainFastProcessor, ChainReconciliationProcessor } from '../dist/modules/blockchain/worker/chain-command.processor.js';
import { chainRpcDeadline, ChainRpcError, createViemRpcTransport } from '../dist/platform/blockchain/viem-rpc-transport.js';

const owner = { network: 'sepolia', chainId: 11155111, contractAddress: '0x1' };
const { AbortController, Response } = globalThis;

const preparedCommandRow = {
  id: 'command', license_id: 'license', status: 'PENDING', command_type: 'RENEW_LICENSE',
  payload_hash: Buffer.alloc(32), nonce: '5', signed_transaction: '0x01', transaction_hash: '0x02',
  relayer_address: '0x03', locked_by: 'worker', claimed_at: '2026-12-06 03:00:00.123456+00',
};

function database(respond) {
  const calls = [];
  const query = async (sql, params) => {
    calls.push({ sql, params });
    return respond?.(sql, params) ?? { rows: [], rowCount: 0 };
  };
  return { calls, pool: { query, connect: async () => ({ query, release() {} }) } };
}

test('finality resolves the event owner and locks its license before rechecking the event', async () => {
  for (const action of ['confirm', 'markReorged']) {
    const { calls, pool } = database((sql) => {
      if (sql.startsWith('SELECT license_id FROM chain_events')) return { rows: [{ license_id: 'license' }] };
      if (sql.includes('FROM licenses') && sql.includes('FOR UPDATE')) return { rows: [{ id: 'license' }] };
    });
    const repository = new ChainEventRepository(pool);
    if (action === 'confirm') await repository.confirm('event', 5, 'block');
    else await repository.markReorged('event', 'observed-block');
    assert.match(calls[1].sql, /SELECT license_id FROM chain_events WHERE id=\$1/);
    assert.match(calls[2].sql, /FROM licenses WHERE id=\$1 FOR UPDATE/);
    assert.match(calls[3].sql, /UPDATE chain_events[\s\S]+WHERE id=\$1 AND finality_status/);
    if (action === 'markReorged') {
      assert.match(calls[3].sql, /block_hash=\$2/);
      assert.deepEqual(calls[3].params, ['event', 'observed-block']);
    }
  }
});

test('receipt and dispatch SQL match the partial indexes and claim order', async () => {
  const { calls, pool } = database();
  const repo = new ChainCommandRepository(pool);
  await repo.claimNext('worker');
  await repo.claimUnknown('worker');
  await repo.claimSubmitted('worker');
  await repo.claimSubmitted('worker', true);
  await repo.claimUnknown('worker', true);
  const [forward, unknown, submitted, fresh, freshUnknown] = calls.filter(({ sql }) => sql.includes('WITH candidate'));
  assert.match(forward.sql, /ORDER BY created_at,\s*id/);
  for (const [query, status] of [[unknown, 'SUBMITTED_UNKNOWN'], [submitted, 'SUBMITTED']]) {
    assert.ok(query.sql.includes(`status = '${status}'`));
    assert.match(query.sql, /receipt_checked_at <= now\(\) - \$2 \* interval '1 millisecond'/);
    assert.doesNotMatch(query.sql, /submitted_at >=/);
    assert.deepEqual(query.params, ['worker', 15000]);
    assert.match(query.sql, /ORDER BY updated_at,\s*id/);
  }
  assert.match(fresh.sql, /status = 'SUBMITTED'/);
  assert.match(fresh.sql, /submitted_at >= now\(\) - \$3 \* interval '1 millisecond'/);
  assert.match(fresh.sql, /verified_historical_nonce IS NULL[\s\S]+receipt_status IS DISTINCT FROM 'SUCCESS'/);
  assert.match(fresh.sql, /FOR UPDATE SKIP LOCKED/);
  assert.deepEqual(fresh.params, ['worker', 2500, 120000]);
  assert.deepEqual(freshUnknown.params, ['worker', 2500, 120000]);
  assert.equal(freshUnknown.sql.match(/status = 'SUBMITTED_UNKNOWN'/g)?.length, 2);
  assert.equal(freshUnknown.sql.match(/submitted_at >= now\(\) - \$3/g)?.length, 2);
});

test('does not reserve using stale historical evidence after the blocker is reorged', async () => {
  const { calls, pool } = database((sql) => {
    if (sql.startsWith('SELECT network, chain_id')) {
      return { rows: [{ network: owner.network, chain_id: owner.chainId, nonce: null, relayer_address: null }] };
    }
  });
  const repo = new ChainCommandRepository(pool);
  await assert.rejects(repo.reserveNonce('command', '0x2', 68, { transactionHash: '0x3', nonce: 50 }),
    { message: 'CHAIN_NONCE_RESERVATION_UNVERIFIED' });
  assert.ok(calls.some(({ sql }) => sql.includes("status='CONFIRMED'") && sql.includes('FOR UPDATE')));
  assert.ok(calls.every(({ sql }) => !sql.includes('WITH occupied')));
});

test('reads stored receipt hashes and command targets for each bounded block', async () => {
  const targets = [{ commandId: 'command', transactionHash: 'transaction' }];
  const { calls, pool } = database(() => ({ rows: [{ receipt_block_number: '100', receipt_block_hash: 'block', targets }] }));
  const repo = new ChainIndexerCheckpointRepository(pool);
  assert.deepEqual(await repo.pendingReceiptBlocks(owner, 10, 110, 9, 4), [{ blockNumber: 100, blockHash: 'block', targets }]);
  const [{ sql, params }] = calls;
  assert.deepEqual(params, [owner.network, owner.chainId, owner.contractAddress, 10, 110, 9, 4]);
  assert.match(sql, /ORDER BY receipt_block_number LIMIT \$7/);
  assert.match(sql, /GROUP BY receipt_block_number, receipt_block_hash/);
});

test('probes either kind of fast work in one query and rechecks orphaned stored receipts without changing evidence', async () => {
  const { calls, pool } = database(() => ({ rows: [{ pending: true }] }));
  assert.equal(await new ChainCommandRepository(pool).hasFastReceiptWork(), true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, [120000]);
  assert.match(calls[0].sql, /SELECT EXISTS/);
  assert.match(calls[0].sql, /submitted_at >= now\(\)/);
  assert.match(calls[0].sql, /receipt_status='SUCCESS'/);
  assert.match(calls[0].sql, /status IN \('SUBMITTED', 'SUBMITTED_UNKNOWN'\) AND verified_historical_nonce IS NULL/);
  await new ChainIndexerCheckpointRepository(pool).recheckReceiptBlock(owner, 100, 'old-block');
  assert.match(calls[1].sql, /receipt_block_number=\$4 AND receipt_block_hash=\$5/);
  assert.match(calls[1].sql, /FOR UPDATE SKIP LOCKED/);
  assert.match(calls[1].sql, /SET status='SUBMITTED_UNKNOWN'/);
  assert.doesNotMatch(calls[1].sql.split('UPDATE chain_commands')[1], /receipt_(status|block|checked)/);
  assert.deepEqual(calls[1].params, [...Object.values(owner), 100, 'old-block']);
});

test('bounds receipt blocks and avoids optional predicates on event identities', async () => {
  const { calls, pool } = database();
  const repo = new ChainIndexerCheckpointRepository(pool);
  await repo.pendingReceiptBlocks(owner, 10, 30, 22, 4);
  await repo.eventIdentities(owner, 10, 30);
  await repo.eventIdentities(owner, 10, 30, 'command');
  assert.match(calls[0].sql, /receipt_block_number BETWEEN \$4 AND \$5/);
  assert.match(calls[0].sql, /receipt_block_number > \$6/);
  assert.deepEqual(calls[0].params.slice(3), [10, 30, 22, 4]);
  for (const { sql } of calls.slice(1)) {
    assert.match(sql, /contract_address=lower\(\$3\)/);
    assert.match(sql, /finality_status IN \('PENDING','CONFIRMED'\)/);
  }
  assert.equal(calls[1].params.length, 5);
  assert.match(calls[2].sql, /AND chain_command_id=\$6/);
});

test('coalesces registry refreshes and refreshes immediately on an unknown origin', async () => {
  let discoveries = 0;
  const indexer = { poll: async () => null };
  const retired = { ...owner, contractAddress: '0x2' };
  const composite = new CompositeChainRpcIndexer([{ owner, indexer }], {
    knownRegistries: async () => ++discoveries === 1 ? [] : [retired],
    createIndexer: () => indexer,
  });
  await Promise.all([composite.poll('a'), composite.poll('b')]);
  await composite.poll('a');
  assert.equal(discoveries, 1);
  assert.equal(await composite.registry(retired), indexer);
  assert.equal(discoveries, 2);
});

test('registers separate queues, removes the legacy scheduler and restores pollers on Redis ready', async () => {
  const redis = new EventEmitter();
  const registrations = [];
  const queue = (queueName) => ({
    setGlobalConcurrency: async (count) => { registrations.push([queueName, 'concurrency', count]); },
    removeJobScheduler: async (id) => { registrations.push([queueName, 'remove', id]); },
    upsertJobScheduler: async (id, { every }, { name }) => { registrations.push([queueName, id, every, name]); },
  });
  let discoveries = 0;
  const scheduler = new ChainCommandScheduler(queue('dispatch'), queue('reconciliation'), queue('fast'), redis, {
    initialize: async () => { discoveries++; },
  });
  await scheduler.onModuleInit();
  assert.deepEqual(registrations, [
    ['dispatch', 'concurrency', 1],
    ['reconciliation', 'concurrency', 1],
    ['fast', 'concurrency', 1],
    ['dispatch', 'remove', 'durable-chain-reconciliation-poller'],
    ['reconciliation', 'remove', 'durable-chain-receipt-poller'],
    ['reconciliation', 'remove', 'durable-chain-receipt-indexer'],
    ['dispatch', 'durable-chain-command-poller', 1000, 'poll-postgres'],
    ['reconciliation', 'durable-chain-reconciliation-poller', 10000, 'reconcile-postgres'],
    ['fast', 'durable-chain-fast-poller', 1000, 'reconcile-receipts'],
  ]);
  redis.emit('ready');
  await new Promise(setImmediate);
  assert.deepEqual(registrations.slice(9), registrations.slice(0, 9));
  assert.equal(discoveries, 1);
  scheduler.onModuleDestroy();
  assert.equal(redis.listenerCount('ready'), 0);
});

test('rotation locks the license before rejecting a lost worker claim', async () => {
  const { calls, pool } = database();
  const claim = { workerId: 'worker', claimedAt: '2026-12-06 03:00:00.123456+00', status: 'PENDING' };
  await assert.rejects(new ChainCommandRepository(pool).rotatePendingActivation(
    { commandId: 'command', licenseId: 'license', claim }, '0x11', 1, {}, '0x22',
  ), ChainCommandClaimLostError);
  assert.match(calls[1].sql, /FROM licenses WHERE id=\$1 FOR UPDATE/);
  assert.match(calls[2].sql, /locked_by=\$3 AND locked_at=\$4::timestamptz AND status=\$5/);
  assert.equal(calls[2].params[3], claim.claimedAt);
  assert.equal(calls.some(({ sql }) => sql.startsWith('UPDATE licenses')), false);
});

test('nonce reservation locks the license and checks the claim before touching a historical blocker', async () => {
  const { calls, pool } = database();
  const claim = { workerId: 'worker', claimedAt: '2026-12-06 03:00:00.123456+00', status: 'PENDING' };
  await assert.rejects(new ChainCommandRepository(pool).reserveNonce('command', 'relayer', 5, undefined, claim),
    ChainCommandClaimLostError);
  assert.match(calls[2].sql, /FOR UPDATE OF license/);
  assert.match(calls[3].sql, /WHERE id = \$1 AND status='PENDING'[\s\S]+locked_by=\$2 AND locked_at=\$3/);
  assert.deepEqual(calls[3].params, ['command', claim.workerId, claim.claimedAt, claim.status]);
  assert.equal(calls.some(({ sql }) => sql.includes("status='CONFIRMED'")), false);
});

test('automatic projection audit wraps the ID cursor and restricts evidence to locked IDs', async () => {
  const { calls, pool } = database((sql, args) => {
    if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }] };
    if (sql === 'SELECT id FROM licenses ORDER BY id LIMIT $1') return { rows: [{ id: 'a' }] };
    if (sql.includes('WHERE id=ANY')) return { rows: args[0].map((id) => ({ id })) };
  });
  const repo = new ChainEventRepository(pool);
  for (let i = 0; i < 3; i++) await repo.reconcileCanonicalProjections(1, undefined, undefined, undefined, true);
  assert.deepEqual(calls.filter(({ sql }) => sql.includes('LIMIT $1')).map(({ params }) => params), [[1], [1, 'a'], [1]]);
  assert.ok(calls.filter(({ sql }) => sql.includes('projection_drift')).every(({ sql }) =>
    sql.includes('WHERE license.id=ANY($1::uuid[])') && sql.includes('event.confirmed_chain_command_id=command.id')));
  assert.match(calls.find(({ sql }) => sql.includes('WHERE id=ANY')).sql, /ORDER BY id FOR UPDATE SKIP LOCKED/);

  const time = new Date('2026-12-06T03:00:00.100Z');
  await repo.deriveExpiredFromCanonicalChain(time, undefined, 5);
  const expiry = calls.find(({ sql }) => sql.includes('license.expires_at::text'));
  assert.match(expiry.sql, /license.expires_at < date_trunc\('second', \$2::timestamptz\) \+ interval '1 second'/);
  assert.match(expiry.sql, /ORDER BY license.expires_at, license.id LIMIT \$3 FOR UPDATE OF license SKIP LOCKED/);
  assert.deepEqual(expiry.params, [null, time, 5, null, null]);
});

test('a stale worker sharing the same worker ID cannot clear the replacement claim', async () => {
  const claimedAt = '2026-12-06 03:00:00.123456+00';
  const replacement = '2026-12-06 03:02:00.123457+00';
  const row = {
    id: 'command', status: 'SUBMITTED_UNKNOWN', payload_hash: Buffer.alloc(32),
    signed_transaction: '0x01', transaction_hash: '0x02', relayer_address: '0x03', nonce: '5',
    claimed_at: claimedAt, locked_by: 'worker',
  };
  const { calls, pool } = database((sql, params) => {
    if (sql.startsWith('WITH candidate')) return { rows: [row], rowCount: 1 };
    if (sql.startsWith('UPDATE chain_commands')) {
      assert.match(sql, /locked_by=\$3 AND locked_at=\$4::timestamptz AND status=\$5/);
      return { rows: [], rowCount: Number(params[3] === replacement) };
    }
  });
  const service = new ChainCommandService(new ChainCommandRepository(pool), {
    receipt: async () => { throw new Error('RPC unavailable'); },
  }, {});
  assert.equal(await service.reconcileUnknown('worker'), row.id);
  assert.deepEqual(calls.at(-1).params, [row.id, row.status, 'worker', claimedAt, row.status]);
  assert.match(calls.at(-1).sql, /receipt_checked_at = CASE WHEN receipt_status='SUCCESS' THEN receipt_checked_at ELSE now\(\) END/);
});

test('operator receipt lookup completes before the short claim and discards a changed target', async () => {
  const target = { status: 'SUBMITTED', transactionHash: '0x02', receiptStatus: null, hasHistoricalNonce: false };
  let rpcCompleted = false;
  const service = new ChainCommandService({
    readReceiptTarget: async () => target,
    withReconciliationClaim: async (_id, work) => {
      assert.equal(rpcCompleted, true);
      return work({ ...target, status: 'SUBMITTED_UNKNOWN' }, {});
    },
    markReceipt: () => assert.fail('Stale receipt must not be applied'),
  }, {
    receipt: async () => {
      rpcCompleted = true;
      return { status: 'SUCCESS', transactionHash: target.transactionHash };
    },
  }, {});
  await assert.rejects(service.reconcileCommandReceipt('command', async () => ({})), (error) =>
    error.getResponse().code === 'CHAIN_COMMAND_RECONCILIATION_BUSY');
});

test('receipt block cursors visit later blocks and wrap independently across queues', async () => {
  const filters = [];
  const scanned = [];
  const indexer = new RpcChainIndexerService({
    pendingReceiptBlocks: async (_owner, floor, head, after, limit) => {
      filters.push([floor, head, after, limit]);
      return [10, 22].filter((block) => block > after).slice(0, 1)
        .map((blockNumber) => ({ blockNumber, blockHash: '0x01', targets: [] }));
    },
    claimRange: async () => null,
    eventIdentities: async () => [],
  }, {}, {
    latestBlock: async () => 35,
    receiptBlockEvents: async (block) => { scanned.push(block); return []; },
  }, { ...owner, deploymentBlock: 10, requiredConfirmations: 4, batchSize: 10 });
  await indexer.poll('worker');
  await indexer.pollReceiptBlocks(35);
  await indexer.poll('worker');
  await indexer.pollReceiptBlocks(35);
  await indexer.pollReceiptBlocks(35);
  assert.deepEqual(filters, [[10, 32, 9, 100], [10, 32, 9, 4], [10, 32, 10, 100],
    [10, 32, 10, 4], [10, 32, 22, 4], [10, 32, 9, 4]]);
  assert.deepEqual(scanned, [10, 10, 22, 22, 10]);
});

test('key reorg replay fetches only fields consumed by projection updates', async () => {
  const { calls, pool } = database((sql) => {
    if (sql.startsWith('SELECT license_id')) return { rows: [{ license_id: 'license' }] };
    if (sql.startsWith('SELECT id FROM licenses')) return { rows: [{ id: 'license' }] };
    if (sql.startsWith('UPDATE chain_events')) {
      return { rows: [{ license_id: 'license', chain_command_id: 'command', event_type: 'KEY_ROTATED' }] };
    }
  });
  await new ChainEventRepository(pool).markReorged('event');
  assert.match(calls.find(({ sql }) => sql.includes('ORDER BY block_number, log_index, id')).sql,
    /^SELECT id, license_id, event_type, payload, finalized_at, observed_at\s+FROM chain_events/);
});

test('dispatch drains through an empty claim and ignores a queued legacy job', async () => {
  const processed = [];
  const processor = new ChainCommandProcessor({
    processNext: async (worker) => { processed.push(worker); return processed.length <= 2 ? 'command' : null; },
  });
  await processor.process({ id: 'job', name: 'poll-postgres' });
  await processor.process({ id: 'job', name: 'reconcile-postgres' });
  assert.deepEqual(processed, Array(3).fill('bullmq:dispatch:job'));
});

test('dispatch stops starting commands at the count or time budget', async (t) => {
  let claims = 0;
  let elapsed = 0;
  t.mock.method(globalThis.performance, 'now', () => elapsed);
  const processor = new ChainCommandProcessor({ processNext: async () => ++claims });
  const job = { id: 'job', name: 'poll-postgres' };
  await processor.process(job);
  assert.equal(claims, 20);

  const slow = new ChainCommandProcessor({ processNext: async () => { elapsed += 5000; return ++claims; } });
  await slow.process(job);
  assert.equal(claims, 21);
});

test('the reconciliation worker routes the full and fast jobs separately', async () => {
  const processed = [];
  const fullRun = Promise.withResolvers();
  const reconciliation = {
    runAutomatic: async (id) => { processed.push(id); await fullRun.promise; },
    runFast: async (id) => { processed.push(id); },
  };
  const processor = new ChainReconciliationProcessor(reconciliation);
  const fast = new ChainFastProcessor(reconciliation);
  const full = processor.process({ id: 'full', name: 'reconcile-postgres' });
  await processor.process({ id: 'receipt', name: 'check-fresh-receipts' });
  await processor.process({ id: 'receipt-index', name: 'index-receipt-blocks' });
  await fast.process({ id: 'fast', name: 'reconcile-receipts' });
  assert.deepEqual(processed, ['bullmq:reconcile:full', 'bullmq:fast:fast']);
  fullRun.resolve();
  await full;
});

test('a reorg that clears the dispatch claim after preparation prevents sending', async () => {
  const row = { ...preparedCommandRow, signed_transaction: null, transaction_hash: null };
  const { calls, pool } = database((sql) => {
    if (sql.startsWith('WITH candidate')) return { rows: [row], rowCount: 1 };
    if (sql.includes('SET signed_transaction')) return { rows: [preparedCommandRow], rowCount: 1 };
    // The reorg has invalidated the command by the time dispatch tries to start sending.
  });
  let broadcasts = 0;
  const service = new ChainCommandService(new ChainCommandRepository(pool), {
    estimate: async () => ({ relayerAddress: '0x03' }),
    prepare: async () => ({ rawTransaction: '0x01', transactionHash: '0x02', relayerAddress: '0x03', nonce: 5 }),
    broadcast: async () => { broadcasts++; },
  }, {});
  await service.processNext('worker');
  assert.equal(broadcasts, 0);
  const preparation = calls.findIndex(({ sql }) => sql.includes('SET signed_transaction'));
  assert.match(calls[preparation + 2].sql, /FOR UPDATE OF license/);
  assert.match(calls[preparation + 3].sql, /locked_by=.*locked_at=.*status=/s);
});

test('a reorg keeps submitted descendants available for reconciliation by hash', async () => {
  const { calls, pool } = database((sql) => {
    if (sql.startsWith('SELECT license_id')) return { rows: [{ license_id: 'license' }] };
    if (sql.startsWith('SELECT id FROM licenses')) return { rows: [{ id: 'license' }] };
    if (sql.startsWith('UPDATE chain_events')) {
      return { rows: [{ license_id: 'license', chain_command_id: 'command', event_type: 'LICENSE_ISSUED' }] };
    }
  });
  await new ChainEventRepository(pool).markReorged('event');
  const descendant = calls.find(({ sql }) => sql.includes('UPDATE chain_commands descendant'));
  assert.match(descendant.sql, /WHEN descendant.status IN \('SUBMITTED','SUBMITTED_UNKNOWN'\) THEN 'SUBMITTED_UNKNOWN'/);
  assert.match(descendant.sql, /ELSE 'DEAD_LETTER'/);
});

test('dispatch commits possible submission before sending and holds the reorg lock during RPC', async () => {
  const { calls, pool } = database((sql) => {
    if (sql.startsWith('WITH candidate')) return { rows: [preparedCommandRow], rowCount: 1 };
    if (sql.includes('AS basis_valid')) return { rows: [{ basis_valid: true }], rowCount: 1 };
    if (sql.startsWith('UPDATE chain_commands')) return { rows: [], rowCount: 1 };
  });
  let sent = false;
  const service = new ChainCommandService(new ChainCommandRepository(pool), {
    broadcast: async () => {
      const started = calls.findIndex(({ sql }) => sql.includes("SET status='SUBMITTED'"));
      assert.ok(started > 0);
      assert.equal(calls[started + 1].sql, 'COMMIT');
      assert.match(calls.at(-2).sql, /FOR UPDATE OF license/);
      assert.match(calls.at(-1).sql, /FOR UPDATE OF command/);
      assert.equal(calls.at(-1).params.at(-1), 'SUBMITTED');
      sent = true;
    },
  }, {});
  await service.processNext('worker');
  assert.equal(sent, true);
});

test('reorged successes are claimed, checked by hash, and rescanned or replayed', async () => {
  const row = { ...preparedCommandRow, status: 'SUBMITTED_UNKNOWN', receipt_status: 'SUCCESS' };
  let basisValid = true;
  const { calls, pool } = database((sql) => {
    if (sql.includes("receipt_status = 'SUCCESS'") && sql.startsWith('WITH candidate')) return { rows: [row], rowCount: 1 };
    if (sql.includes('AS basis_valid')) return { rows: [{ basis_valid: basisValid }], rowCount: 1 };
    if (sql.startsWith('UPDATE chain_commands')) return { rows: [], rowCount: 1 };
  });
  const broadcast = [];
  const rescanned = [];
  let receipt = { status: 'SUCCESS', transactionHash: row.transaction_hash, blockNumber: 98, blockHash: '0x98' };
  const service = new ChainCommandService(new ChainCommandRepository(pool), {
    receipt: async (hash) => { assert.equal(hash, row.transaction_hash); return receipt; },
    broadcast: async (transaction) => { broadcast.push(transaction.rawTransaction); },
  }, {});
  const rescan = async (command, freshReceipt) => { rescanned.push([command.commandId, freshReceipt.blockNumber]); };
  assert.equal(await service.reconcileUnknown('worker', rescan), row.id);
  assert.deepEqual(rescanned, [[row.id, 98]]);
  assert.deepEqual(broadcast, []);
  receipt = null;
  assert.equal(await service.reconcileUnknown('worker', rescan), row.id);
  assert.deepEqual(broadcast, [row.signed_transaction]);
  basisValid = false;
  assert.equal(await service.reconcileUnknown('worker', rescan), row.id);
  assert.deepEqual(broadcast, [row.signed_transaction]);
  assert.ok(calls.every(({ sql }) => !sql.includes('receipt_status = $2')));
});

test('a timed-out dense scan saves completed subranges and retries with smaller requests before receipt scans', async () => {
  let nextBlock = 10;
  const completed = [];
  const attempted = [];
  const timeout = new AbortController();
  const indexer = new RpcChainIndexerService({
    claimRange: async (_owner, _worker, deployment, head, size, overlap) => {
      const fromBlock = Math.max(deployment, nextBlock - overlap);
      return { fromBlock, toBlock: Math.min(head, fromBlock + size - 1) };
    },
    pendingReceiptBlocks: async () => {
      assert.ok(completed.length > 0, 'checkpoint work runs before receipt blocks');
      return [];
    },
    completeRange: async (_owner, _worker, range) => {
      nextBlock = Math.max(nextBlock, range.toBlock + 1);
      completed.push(range.toBlock);
    },
    release: async () => {},
    eventIdentities: async () => [],
  }, {}, {
    latestBlock: async () => 200,
    blockHash: async () => '0x01',
    contractEvents: async (from, to) => {
      attempted.push([from, to]);
      if (attempted.length === 2) timeout.abort(new Error('budget exhausted'));
      return [];
    },
  }, { ...owner, deploymentBlock: 10, requiredConfirmations: 4, batchSize: 100 });
  await assert.rejects(chainRpcDeadline.run(timeout.signal, () => indexer.poll('worker')), /budget exhausted/);
  assert.equal(completed.length, 1);
  await chainRpcDeadline.run(new AbortController().signal, () => indexer.poll('worker'));
  assert.equal(attempted[2][0], completed[0] + 1);
  assert.ok(attempted[2][1] - attempted[2][0] < attempted[1][1] - attempted[1][0]);
  assert.ok(nextBlock > completed[0] + 1);
});

test('automatic reconciliation stops at its budget', async () => {

  const deadline = new AbortController();
  const fail = () => assert.fail('Deadline expired before this stage');
  const service = new BlockchainReconciliationService({ query: fail }, {
    reconcileUnknown: async () => { deadline.abort(new Error('budget exhausted')); return 'command'; },
    reconcileReceipt: fail,
  }, { canonicalTime: fail, poll: fail }, {});
  await assert.rejects(service.runAutomatic('worker', deadline.signal), /budget exhausted/);
});

test('RPC attempt timeout aborts an unfinished response body and permits fallback', async (t) => {
  const attempted = [];
  let aborted = false;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    attempted.push(new URL(url).hostname);
    if (new URL(url).hostname === 'fallback.test') {
      return Response.json({ jsonrpc: '2.0', id: 1, result: '0x2a' });
    }
    return new Response(new ReadableStream({
      start(controller) {
        init.signal.addEventListener('abort', () => {
          aborted = true;
          controller.error(init.signal.reason);
        }, { once: true });
      },
    }), { headers: { 'Content-Type': 'application/json' } });
  });
  // AbortSignal.timeout uses an unref'ed timer. Keep the mocked I/O alive like a real socket.
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  const client = createPublicClient({
    transport: createViemRpcTransport('https://primary.test', 'https://fallback.test', { attemptTimeoutMs: 100, requestBudgetMs: 500 }),
  });
  assert.equal(await client.getBlockNumber(), 42n);
  assert.equal(aborted, true);
  assert.deepEqual(attempted, ['primary.test', 'fallback.test']);
});

test('one RPC budget covers both providers and prevents fallback after expiry', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, init) =>
    new Promise((_resolve, reject) => {
      if (init.signal.aborted) reject(init.signal.reason);
      else init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    }));
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  const client = createPublicClient({
    transport: createViemRpcTransport('https://primary.test', 'https://fallback.test', { attemptTimeoutMs: 200, requestBudgetMs: 70 }),
  });
  await assert.rejects(client.getBlockNumber(), (error) => new ChainRpcError('TEST', error).failure.reason === 'timeout');
  assert.equal(fetch.mock.callCount(), 1);
});

test('block hash and timestamp share one in-flight read across registry sources', async (t) => {
  const blockHash = `0x${'a'.repeat(64)}`;
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    jsonrpc: '2.0', id: 1, result: { hash: blockHash, timestamp: '0x2a', number: '0x10', transactions: [] },
  }));
  const source = new ViemChainEventSource({ ...owner, rpcUrl: 'https://primary.test' });
  const other = new ViemChainEventSource({ ...owner, contractAddress: '0x2', rpcUrl: 'https://primary.test' });
  const [hash, timestamp] = await Promise.all([source.blockHash(16), other.blockTimestamp(16)]);
  assert.equal(hash, blockHash);
  assert.equal(timestamp.toISOString(), '1970-01-01T00:00:42.000Z');
  assert.equal(fetch.mock.callCount(), 1);
  await source.blockMetadata(16);
  assert.equal(fetch.mock.callCount(), 2);
});

test('receipt log reads use the exact hash and require a matching canonical block', async (t) => {
  const blockHash = `0x${'a'.repeat(64)}`;
  let canonicalHash = blockHash;
  let unknownHash = true;
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { method, id, params } = JSON.parse(init.body);
    const response = { jsonrpc: '2.0', id };
    if (method === 'eth_getLogs') {
      assert.equal(params[0].blockHash, blockHash);
      assert.equal(params[0].fromBlock, undefined);
      assert.equal(params[0].toBlock, undefined);
      return Response.json({ ...response, ...(unknownHash ? { error: { code: -32000, message: 'unknown block' } } : { result: [] }) });
    }
    assert.equal(method, 'eth_getBlockByNumber');
    assert.equal(params[0], '0x10');
    return Response.json({ ...response, result: { hash: canonicalHash, timestamp: '0x2a', number: '0x10', transactions: [] } });
  });
  const source = new ViemChainEventSource({ ...owner, contractAddress: `0x${'1'.repeat(40)}`, rpcUrl: 'https://primary.test' });
  await assert.rejects(source.receiptBlockEvents(16, blockHash), { message: 'CHAIN_RPC_GET_EVENTS_FAILED' });
  unknownHash = false;
  assert.deepEqual(await source.receiptBlockEvents(16, blockHash), []);
  canonicalHash = `0x${'b'.repeat(64)}`;
  assert.equal(await source.receiptBlockEvents(16, blockHash), null);
  assert.equal(fetch.mock.callCount(), 6);
});
