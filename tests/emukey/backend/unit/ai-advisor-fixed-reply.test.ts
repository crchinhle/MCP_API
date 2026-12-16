import { beforeEach, describe, expect, it, vi } from 'vitest';
const lookup = vi.hoisted(() => ({ findFixedReply: vi.fn() }));
vi.mock('../../../../EmuKey/backend/src/modules/assistance-support/application/fixed-reply.js', () => lookup);
import { AiAdvisorService } from '../../../../EmuKey/backend/src/modules/assistance-support/application/ai-advisor.service.js';

describe('advisor fixed reply', () => {
  beforeEach(() => lookup.findFixedReply.mockReset());
  it('returns the fixed reply without model or retrieval calls', async () => {
    lookup.findFixedReply.mockResolvedValue('fixed reply');
    const gateway = { understandQuestion: vi.fn(), answerGrounded: vi.fn() };
    const catalog = { search: vi.fn() };
    const knowledge = { search: vi.fn() };
    const result = await new AiAdvisorService(gateway, catalog, knowledge).answer({ question: 'input' });
    expect(result).toMatchObject({ answer: 'fixed reply', outcome: 'ANSWERED', grounded: false });
    expect(gateway.understandQuestion).not.toHaveBeenCalled();
    expect(gateway.answerGrounded).not.toHaveBeenCalled();
    expect(catalog.search).not.toHaveBeenCalled();
    expect(knowledge.search).not.toHaveBeenCalled();
  });
  it('continues normal understanding when not matched', async () => {
    lookup.findFixedReply.mockResolvedValue(undefined);
    const gateway = { understandQuestion: vi.fn().mockResolvedValue({ intent: 'OUT_OF_SCOPE', clarification: null }) };
    await new AiAdvisorService(gateway, { search: vi.fn() }, { search: vi.fn() }).answer({ question: 'hello' });
    expect(gateway.understandQuestion).toHaveBeenCalled();
  });
});
