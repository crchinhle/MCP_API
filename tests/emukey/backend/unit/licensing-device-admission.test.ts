import { LicensingRepository } from '../../../../EmuKey/backend/src/modules/licensing/infrastructure/licensing.repository.js';

const chain = { chainId: 11_155_111, contractAddress: '0x1234', network: 'sepolia' };
const commitment = `0x${'11'.repeat(32)}` as const;
const verifiedKey = { commitment, keyVersion: 1 };

function fixture(deviceStatus?: 'ACTIVE' | 'REVOKED') {
  const query = vi.fn(async (sql: string, values?: unknown[]) => {
    if (sql.includes('FROM licenses')) {
      return { rows: [{
        activation_commitment: Buffer.from(commitment.slice(2), 'hex'),
        activation_key_version: 1,
        customer_user_id: 'customer',
        expires_at: new Date(Date.now() + 60_000),
        id: 'license',
        max_active_devices: 3,
        provider_user_id: 'provider',
        status: 'ACTIVE',
      }] };
    }
    if (sql.includes('count(*)::text')) return { rows: [{ count: '1' }] };
    if (sql.includes('FROM license_devices') && sql.includes('FOR UPDATE')) {
      return { rows: deviceStatus ? [{ id: 'device', status: deviceStatus, binding_generation: 1 }] : [] };
    }
    if (sql.includes('RETURNING device_state_version')) return { rows: [{ device_state_version: '5' }] };
    if (sql.includes('FROM chain_commands latest')) {
      return { rows: [{
        basis_chain_event_id: 'event', id: 'previous-command', license_command_sequence: '3',
        network: chain.network, chain_id: chain.chainId, contract_address: chain.contractAddress,
      }] };
    }
    if (sql.includes('INSERT INTO chain_commands')) {
      return { rows: [{ id: values?.[0], license_id: 'license', status: 'PENDING' }] };
    }
    return { rows: [] };
  });
  const client = { query, release: vi.fn() };
  const repository = new LicensingRepository({ connect: async () => client } as never);
  return { query, repository };
}

describe('transactional licensing device admission', () => {
  it.each([
    { ...verifiedKey, commitment: `0x${'22'.repeat(32)}` as const },
    { ...verifiedKey, keyVersion: 2 },
  ])('rejects a mismatched verified key before device lookup or reuse', async (key) => {
    const { query, repository } = fixture('ACTIVE');

    await expect(repository.createDeviceCommand(
      null, 'license', 'ref', '0x1234', 'device', 1, chain, key,
    )).rejects.toThrow('INVALID_KEY_VERSION');
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      'BEGIN', expect.stringContaining('FOR UPDATE'), 'ROLLBACK',
    ]);
  });

  it.each([
    { status: undefined, bindingGeneration: 1, count: 2 },
    { status: 'REVOKED', bindingGeneration: 2, count: 2 },
    { status: 'ACTIVE', bindingGeneration: 1, count: 1 },
  ] as const)('writes the post-mutation device count for prior status $status with one count', async ({
    status, bindingGeneration, count,
  }) => {
    const { query, repository } = fixture(status);
    if (status === 'ACTIVE') {
      await repository.createDeviceRevokeCommand('customer', 'license', 'ref', 'device', bindingGeneration, chain);
    } else {
      await repository.createDeviceCommand(
        null, 'license', 'ref', '0x1234', 'device', bindingGeneration, chain, verifiedKey,
      );
    }

    expect(query.mock.calls.filter(([sql]) => sql.includes('count(*)'))).toHaveLength(1);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('active_device_count=$2'), ['license', count]);
    const command = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO chain_commands'));
    expect(JSON.parse(String(command?.[1]?.[11]))).toMatchObject({ activeDeviceCount: count, deviceStateVersion: 5 });
  });
});
