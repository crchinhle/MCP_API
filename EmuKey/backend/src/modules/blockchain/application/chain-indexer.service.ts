// Kiểm tra và chuyển event blockchain vào kho projection.
import type {
  ChainEventRepository,
  ObservedChainEvent,
} from '../infrastructure/chain-event.repository.js';

/** Điều phối các bước ghi nhận, xác nhận và đánh dấu reorg. */
export class ChainIndexerService {
  constructor(
    private readonly repository: ChainEventRepository,
    private readonly requiredConfirmations: number,
  ) {}

  /** Ghi event đã quan sát theo thông tin registry và log. */
  async ingest(event: ObservedChainEvent) {
    const result = await this.repository.ingest(event);
    if (event.confirmationCount >= this.requiredConfirmations) {
      await this.confirm(result.id, event.confirmationCount, event.blockHash);
    }
    return result;
  }

  /** Xác nhận event khi đáp ứng điều kiện về số block xác nhận. */
  async confirm(
    eventId: string,
    confirmations: number,
    canonicalBlockHash: string,
  ) {
    if (confirmations < this.requiredConfirmations) {
      throw new Error('INSUFFICIENT_CONFIRMATIONS');
    }
    const confirmed = await this.repository.confirm(
      eventId,
      confirmations,
      canonicalBlockHash,
    );
    if (!confirmed) {
      // The row may already have been replaced by a concurrent canonical scan.
      throw new Error('NON_CANONICAL_BLOCK');
    }
  }

  /** Vô hiệu hóa event có nguồn block không còn phù hợp. */
  markReorged(eventId: string, observedBlockHash: string) {
    return this.repository.markReorged(eventId, observedBlockHash);
  }
}
