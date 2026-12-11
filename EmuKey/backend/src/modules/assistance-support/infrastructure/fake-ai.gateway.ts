// Tạo câu trả lời AI giả lập dựa trên nguồn được truyền vào.
import type {
  AiGatewayPort,
  GroundedAnswer,
  GroundedQuestion,
} from '../application/ports/ai-gateway.port.js';

/** Tạo câu trả lời AI giả lập dựa trên nguồn được truyền vào. */
export class FakeAiGateway implements AiGatewayPort {
  /** Tạo phản hồi giả lập từ nguồn được cung cấp. */
  answerGrounded(input: GroundedQuestion): Promise<GroundedAnswer> {
    if (input.sources.length === 0) {
      return Promise.resolve({
        answer: 'Không đủ nguồn để trả lời.',
        citedSourceIds: [],
        grounded: false,
      });
    }
    return Promise.resolve({
      answer: `Câu trả lời giả lập cho: ${input.question}`,
      citedSourceIds: input.sources.map((source) => source.id),
      grounded: true,
      evidence: input.sources.map(source => ({ sourceId: source.id, quote: source.content.slice(0, 4000) })),
    });
  }
}
