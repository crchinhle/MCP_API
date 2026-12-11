// Cung cấp ABI registry cho các adapter đọc log và mã hóa lời gọi hợp đồng.
import type { Abi } from 'viem';

import abi from './generated/license-registry.abi.json' with { type: 'json' };

export const licenseRegistryAbi = abi as Abi;
