import {
  decodeFunctionData,
  HttpRequestError,
  keccak256,
  parseTransaction,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import type { ChainCommandInput } from '../../../../EmuKey/backend/src/modules/blockchain/application/ports/chain-relayer.port.js';
import { licenseRegistryAbi } from '../../../../EmuKey/backend/src/modules/blockchain/infrastructure/license-registry-contract.js';
import {
  ViemChainRelayer,
  encodeChainCommand,
  type ViemRelayerRpc,
} from '../../../../EmuKey/backend/src/modules/blockchain/infrastructure/viem-chain-relayer.js';

const input: ChainCommandInput = {
  chainId: 11_155_111,
  commandId: '00000000-0000-4000-8000-000000000901',
  commandType: 'ISSUE_LICENSE',
  contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
  network: 'sepolia',
  payload: {
    activationCommitment: `0x${'11'.repeat(32)}`,
    expiresAt: '2028-01-01T00:00:00.000Z',
    keyVersion: 1,
    licenseId: '00000000-0000-4000-8000-000000000401',
    maxActiveDevices: 3,
    planCommitment: `0x${'22'.repeat(32)}`,
    planId: '00000000-0000-4000-8000-000000000301',
    planVersion: 1,
    productId: '00000000-0000-4000-8000-000000000201',
    providerAddress: '0x0000000000000000000000000000000000000002',
  },
  payloadHash: `0x${'33'.repeat(32)}`,
};

describe('ViemChainRelayer', () => {
  it('proves a historical nonce only from a matching mined transaction and successful receipt', async () => {
    const hash = `0x${'11'.repeat(32)}`;
    const blockHash = `0x${'22'.repeat(32)}`;
    const from = '0x0000000000000000000000000000000000001337';
    const transaction = { hash, from, blockHash, blockNumber: 100n, chainId: input.chainId, nonce: 50 };
    const receipt = { transactionHash: hash, status: 'success', blockHash, blockNumber: 100n };
    const rpc = {
      getTransaction: vi.fn().mockResolvedValue(transaction),
      getTransactionReceipt: vi.fn().mockResolvedValue(receipt),
    };
    const relayer = new ViemChainRelayer({
      chainId: input.chainId, network: input.network, rpcUrl: 'http://127.0.0.1:8545',
      rpc: rpc as unknown as ViemRelayerRpc, signer: { publicAddress: vi.fn(), sign: vi.fn() },
    });
    await expect(relayer.confirmedTransactionNonce(hash, from)).resolves.toBe(50);
    await expect(relayer.confirmedTransactionNonce(hash, input.contractAddress)).resolves.toBeNull();
    rpc.getTransactionReceipt.mockResolvedValueOnce({ ...receipt, blockNumber: 101n });
    await expect(relayer.confirmedTransactionNonce(hash, from)).resolves.toBeNull();
    rpc.getTransactionReceipt.mockRejectedValueOnce(new Error('not found'));
    await expect(relayer.confirmedTransactionNonce(hash, from)).resolves.toBeNull();
    rpc.getTransactionReceipt.mockRejectedValueOnce(new HttpRequestError({ status: 503, url: 'http://rpc.test' }));
    await expect(relayer.confirmedTransactionNonce(hash, from)).rejects.toMatchObject({ code: 'CHAIN_RPC_UNAVAILABLE' });
  });

  it('reserves a nonce for namespace issuance only on the separately configured registry', async () => {
    const account = privateKeyToAccount(`0x${'42'.repeat(32)}`);
    const rpc = { getChainId: vi.fn().mockResolvedValue(input.chainId), getTransactionCount: vi.fn().mockResolvedValue(1) } as unknown as ViemRelayerRpc;
    const signer = { publicAddress: () => Promise.resolve(account.address), sign: (digest: Hex) => account.sign({ hash: digest }) };
    const command = { ...input, payload: { providerNamespace: `0x${'44'.repeat(32)}`, protocolVersion: 3 } };
    const options = { chainId: input.chainId, network: input.network, rpc, rpcUrl: 'http://127.0.0.1:8545', signer };
    await expect(new ViemChainRelayer(options).getSubmissionContext(command)).rejects.toThrow('PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED');
    await expect(new ViemChainRelayer({ ...options, namespaceContractAddress: `0x${'65'.repeat(20)}` }).getSubmissionContext(command)).rejects.toThrow('PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED');
    expect(rpc.getTransactionCount).not.toHaveBeenCalled();
    await expect(new ViemChainRelayer({ ...options, namespaceContractAddress: input.contractAddress }).getSubmissionContext(command)).resolves.toMatchObject({ pendingNonce: 1 });
  });
  it('keeps an already-paid namespace ISSUE on its durable origin after registry rotation', async () => {
    const account = privateKeyToAccount(`0x${'42'.repeat(32)}`);
    const rpc = { getChainId: vi.fn().mockResolvedValue(input.chainId), getTransactionCount: vi.fn().mockResolvedValue(1) } as unknown as ViemRelayerRpc;
    const signer = { publicAddress: () => Promise.resolve(account.address), sign: (digest: Hex) => account.sign({ hash: digest }) };
    const command = { ...input, payload: { providerNamespace: `0x${'44'.repeat(32)}`, protocolVersion: 3 } };
    const options = { chainId: input.chainId, network: input.network, rpc, rpcUrl: 'http://127.0.0.1:8545', signer, namespaceContractAddress: `0x${'65'.repeat(20)}`, namespaceRegistryAddresses: vi.fn().mockResolvedValue([input.contractAddress.toLowerCase()]) };
    await expect(new ViemChainRelayer(options).getSubmissionContext(command)).resolves.toMatchObject({ pendingNonce: 1 });
    await expect(new ViemChainRelayer({ ...options, namespaceContractAddress: undefined }).getSubmissionContext(command)).resolves.toMatchObject({ pendingNonce: 1 });
    await expect(new ViemChainRelayer({ ...options, namespaceRegistryAddresses: async () => [] }).getSubmissionContext(command)).rejects.toThrow('PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED');
  });
  it('encodes namespace issuance without an address and rejects ambiguous identities', () => {
    const { providerAddress: _address, ...payload } = input.payload;
    const providerNamespace = `0x${'44'.repeat(32)}`;
    const encoded = encodeChainCommand({ ...input, payload: { ...payload, providerNamespace, protocolVersion: 3 } });
    const decoded = decodeFunctionData({ abi: licenseRegistryAbi, data: encoded });
    expect(decoded.functionName).toBe('issueLicenseForProvider');
    expect(decoded.args?.[2]).toBe(providerNamespace);
    expect(() => encodeChainCommand({ ...input, payload: { ...input.payload, providerNamespace, protocolVersion: 3 } })).toThrow('CHAIN_PAYLOAD_PROVIDER_IDENTITY_AMBIGUOUS');
    expect(() => encodeChainCommand({ ...input, payload: { ...payload, providerNamespace: `0x${'00'.repeat(32)}`, protocolVersion: 3 } })).toThrow('CHAIN_PAYLOAD_PROVIDERNAMESPACE_INVALID');
  });
  it('encodes an empty aggregate after the last device is revoked', () => {
    const encoded = encodeChainCommand({ ...input, commandType: 'SYNC_DEVICE_COUNT',
      payload: { licenseId: input.payload.licenseId, activeDeviceCount: 0, deviceStateVersion: 2 },
    });
    const decoded = decodeFunctionData({ abi: licenseRegistryAbi, data: encoded });
    expect(decoded.functionName).toBe('syncActiveDeviceCount');
    expect(decoded.args?.[2]).toBe(0n);
    expect(() => encodeChainCommand({ ...input, commandType: 'SYNC_DEVICE_COUNT',
      payload: { licenseId: input.payload.licenseId, activeDeviceCount: -1, deviceStateVersion: 2 },
    })).toThrow('CHAIN_PAYLOAD_ACTIVEDEVICECOUNT_INVALID');
  });
  it('encodes persisted catalog UUIDs without changing product or plan identity', () => {
    const encoded = encodeChainCommand({ ...input, payload: { ...input.payload,
      productId: 'e02c3bd8-b66e-a31b-83bf-ecaf10af8c83', planId: 'feeb4f2c-3ea5-9838-0b4a-185d6e3dab6f',
    } });
    const decoded = decodeFunctionData({ abi: licenseRegistryAbi, data: encoded });
    expect(decoded.functionName).toBe('issueLicense');
    expect(decoded.args?.[3]).toBe('0xe02c3bd8b66ea31b83bfecaf10af8c83');
    expect(decoded.args?.[4]).toBe('0xfeeb4f2c3ea598380b4a185d6e3dab6f');
  });
  it('encodes, signs and broadcasts the exact persisted EIP-1559 transaction', async () => {
    const account = privateKeyToAccount(`0x${'42'.repeat(32)}`);
    let serializedTransaction: Hex | undefined;
    const sendRawTransaction: ViemRelayerRpc['sendRawTransaction'] = ({
      serializedTransaction: raw,
    }) => {
      serializedTransaction = raw;
      return Promise.resolve(keccak256(raw));
    };
    const rpc: ViemRelayerRpc = {
      getChainId: vi.fn().mockResolvedValue(11_155_111),
      estimateFeesPerGas: vi.fn().mockResolvedValue({
        maxFeePerGas: 3_000_000_000n,
        maxPriorityFeePerGas: 1_000_000_000n,
      }),
      estimateGas: vi.fn().mockResolvedValue(100_000n),
      getTransactionCount: vi.fn().mockResolvedValue(9),
      getTransactionReceipt: vi.fn().mockRejectedValue(
        Object.assign(new Error('transaction could not be found'), {
          name: 'TransactionReceiptNotFoundError',
        }),
      ),
      sendRawTransaction: vi.fn(sendRawTransaction),
    };
    const signer = {
      publicAddress: () => Promise.resolve(account.address),
      sign: (digest: Hex) => account.sign({ hash: digest }),
    };
    const relayer = new ViemChainRelayer({
      chainId: 11_155_111,
      network: 'sepolia',
      rpc,
      rpcUrl: 'http://127.0.0.1:8545',
      signer,
    });

    await expect(relayer.getSubmissionContext(input)).resolves.toEqual({
      pendingNonce: 9,
      relayerAddress: account.address.toLowerCase(),
    });
    await relayer.getSubmissionContext(input);
    expect(rpc.getChainId).toHaveBeenCalledOnce();
    expect(rpc.getTransactionCount).toHaveBeenCalledTimes(2);
    const estimate = await relayer.estimate(input);
    expect(rpc.estimateFeesPerGas).toHaveBeenCalledOnce();
    expect(rpc.estimateGas).toHaveBeenCalledOnce();
    const transaction = await relayer.prepare(estimate, 9);
    expect(rpc.estimateFeesPerGas).toHaveBeenCalledOnce();
    expect(rpc.estimateGas).toHaveBeenCalledOnce();
    expect(rpc.getTransactionCount).toHaveBeenCalledTimes(2);
    await relayer.broadcast(transaction);

    expect(serializedTransaction).toBe(transaction.rawTransaction);
    expect(transaction.transactionHash).toBe(
      keccak256(transaction.rawTransaction as Hex),
    );
    const parsed = parseTransaction(transaction.rawTransaction as Hex);
    expect(parsed).toMatchObject({
      chainId: 11_155_111, gas: 120_000n, nonce: 9,
      maxFeePerGas: 3_200_000_000n, maxPriorityFeePerGas: 1_200_000_000n,
    });
    const decoded = decodeFunctionData({
      abi: licenseRegistryAbi,
      data: parsed.data!,
    });
    expect(decoded.functionName).toBe('issueLicense');
    await expect(
      relayer.receipt(transaction.transactionHash),
    ).resolves.toBeNull();
  });

  it('classifies an uncertain RPC broadcast so reconciliation can reuse the raw transaction', async () => {
    const account = privateKeyToAccount(`0x${'42'.repeat(32)}`);
    const rpc = {
      getChainId: vi.fn().mockResolvedValue(11_155_111),
      estimateFeesPerGas: vi.fn().mockResolvedValue({
        maxFeePerGas: 3n,
        maxPriorityFeePerGas: 1n,
      }),
      estimateGas: vi.fn().mockResolvedValue(100_000n),
      getTransactionCount: vi.fn().mockResolvedValue(0),
      getTransactionReceipt: vi.fn(),
      sendRawTransaction: vi.fn().mockRejectedValue(new Error('socket closed')),
    } satisfies ViemRelayerRpc;
    const relayer = new ViemChainRelayer({
      chainId: 11_155_111,
      network: 'sepolia',
      rpc,
      rpcUrl: 'http://127.0.0.1:8545',
      signer: {
        publicAddress: () => Promise.resolve(account.address),
        sign: (digest) => account.sign({ hash: digest }),
      },
    });
    const transaction = await relayer.prepare(await relayer.estimate(input), 0);

    await expect(relayer.broadcast(transaction)).rejects.toMatchObject({
      message: 'CHAIN_SUBMISSION_UNKNOWN',
      transactionHash: transaction.transactionHash,
    });
  });

  it('refuses to reserve a nonce when the RPC is connected to another chain', async () => {
    const account = privateKeyToAccount(`0x${'42'.repeat(32)}`);
    const rpc = {
      getChainId: vi.fn().mockResolvedValueOnce(1).mockResolvedValue(11_155_111),
      estimateFeesPerGas: vi.fn(),
      estimateGas: vi.fn(),
      getTransactionCount: vi.fn(),
      getTransactionReceipt: vi.fn(),
      sendRawTransaction: vi.fn(),
    } satisfies ViemRelayerRpc;
    const relayer = new ViemChainRelayer({
      chainId: 11_155_111,
      network: 'sepolia',
      rpc,
      rpcUrl: 'http://127.0.0.1:8545',
      signer: {
        publicAddress: () => Promise.resolve(account.address),
        sign: (digest) => account.sign({ hash: digest }),
      },
    });

    await expect(relayer.getSubmissionContext(input)).rejects.toThrow(
      'CHAIN_RPC_CHAIN_ID_MISMATCH',
    );
    expect(rpc.getTransactionCount).not.toHaveBeenCalled();
    await relayer.getSubmissionContext(input);
    await relayer.getSubmissionContext(input);
    expect(rpc.getChainId).toHaveBeenCalledTimes(2);
  });
});
