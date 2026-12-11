// Triển khai signer blockchain dùng khóa riêng cấu hình cục bộ.
import { privateKeyToAccount } from 'viem/accounts';
import type { Address, Hex } from 'viem';

import type { ChainDigestSigner } from './viem-chain-relayer.js';

/** Đóng gói việc ký digest qua tài khoản được tạo từ khóa riêng. */
export class LocalPrivateKeyChainSigner implements ChainDigestSigner {
  private readonly account;

  constructor(privateKey: string) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
      throw new Error('EVM_RELAYER_PRIVATE_KEY must contain a 32-byte hex key');
    }
    this.account = privateKeyToAccount(privateKey as Hex);
  }

  publicAddress(): Promise<Address> {
    return Promise.resolve(this.account.address);
  }

  /** Ký digest transaction bằng tài khoản relayer đã cấu hình. */
  sign(digest: Hex): Promise<Hex> {
    return this.account.sign({ hash: digest });
  }
}
