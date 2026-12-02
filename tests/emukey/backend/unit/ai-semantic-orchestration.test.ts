import { AiAdvisorService } from '../../../../EmuKey/backend/src/modules/assistance-support/application/ai-advisor.service.js';
import type { QuestionUnderstanding } from '../../../../EmuKey/backend/src/modules/assistance-support/application/ports/ai-gateway.port.js';

const understanding: QuestionUnderstanding = { intent: 'PRODUCT_QA', searchQuery: 'ClinicDesk phần mềm quản lý phòng khám', productReference: 'ClinicDesk', reference: { mode: 'NONE', index: null }, requirements: { maxPriceVnd: null, minDevices: null, durationMonths: null }, requestedFields: ['OVERVIEW'], clarification: null };
const source = { id: 'catalog:p1', kind: 'CATALOG' as const, productId: 'product1', productCode: 'DEMO_CLINICDESK_BUSINESS', productName: 'ClinicDesk Business', planId: 'p1', planName: 'Doanh nghiệp', priceVnd: 300000, maxActiveDevices: 10, durationMonths: 12, entitlements: { reports: true }, content: JSON.stringify({ description: 'Quản lý phòng khám và lịch hẹn.', providerName: 'Công ty A' }) };
function setup(overrides: Partial<QuestionUnderstanding> = {}) {
  const gateway = { understandQuestion: vi.fn().mockResolvedValue({ ...understanding, ...overrides }), selectCatalog: vi.fn().mockResolvedValue({ sourceIds: [source.id], ambiguous: false, clarification: null }), answerGrounded: vi.fn().mockResolvedValue({ grounded: false, answer: '', citedSourceIds: [], evidence: [] }) };
  const catalog = { search: vi.fn().mockResolvedValue([source]) };
  const knowledge = { search: vi.fn().mockResolvedValue([]) };
  return { gateway, catalog, knowledge, ai: new AiAdvisorService(gateway, catalog, knowledge) };
}
describe('Semantic question understanding drives production orchestration', () => {
  it.each(['clinic desk bn tien v', 'cái app đặt lịch cho bác sĩ ấy', 'cho xem sản phẩn ClinikDesk', 'Tell me about the clinic app'])('understands diverse phrasing without matching a hard-coded regex: %s', async question => {
    const { ai, gateway, catalog } = setup();
    const result = await ai.answer({ question });
    expect(gateway.understandQuestion).toHaveBeenCalledWith(expect.objectContaining({ question }));
    expect(catalog.search).toHaveBeenCalledWith(expect.objectContaining({ question: understanding.searchQuery, interpreted: true }));
    expect(result).toMatchObject({ grounded: true, outcome: 'ANSWERED' });
    expect(result.answer).toContain('Quản lý phòng khám');
  });
  it('requires a verified selection and never accepts model-invented source IDs', async () => {
    const { ai, gateway } = setup(); gateway.selectCatalog.mockResolvedValue({ sourceIds: ['invented'], ambiguous: false, clarification: null });
    expect(await ai.answer({ question: 'ClinicDesk' })).toMatchObject({ grounded: false, outcome: 'NO_SOURCES' });
  });
  it('asks a clarification when the model finds multiple possible products', async () => {
    const { ai, gateway } = setup(); gateway.selectCatalog.mockResolvedValue({ sourceIds: [], ambiguous: true, clarification: 'Bạn muốn phần mềm phòng khám hay quản lý lớp học?' });
    expect(await ai.answer({ question: 'app đó' })).toMatchObject({ outcome: 'CLARIFICATION' });
  });
  it('keeps requirements strict even if model selection includes an over-budget plan', async () => {
    const { ai } = setup({ intent: 'PRODUCT_RECOMMENDATION', requirements: { maxPriceVnd: 100000, minDevices: null, durationMonths: null } });
    expect(await ai.answer({ question: 'tầm một trăm nghìn đổ lại' })).toMatchObject({ outcome: 'NO_SOURCES', recommendations: [] });
  });
  it('allows an explicit new budget instead of retaining an obsolete lower budget from history', async () => {
    const { ai, catalog } = setup({ intent: 'PRODUCT_RECOMMENDATION', requirements: { maxPriceVnd: 1000000, minDevices: null, durationMonths: null } });
    await ai.answer({ question: 'Tăng ngân sách lên một triệu', history: [{ role: 'user', content: 'Ngân sách 200.000 đồng' }] });
    expect(catalog.search).toHaveBeenCalledWith(expect.objectContaining({ maxPriceVnd: 1000000 }));
  });
  it('returns an actual provider failure when question understanding is unavailable', async () => {
    const { ai, gateway, catalog } = setup(); gateway.understandQuestion.mockRejectedValue(new Error('timeout'));
    expect(await ai.answer({ question: 'ClinicDesk' })).toMatchObject({ outcome: 'PROVIDER_UNAVAILABLE' });
    expect(catalog.search).not.toHaveBeenCalled();
  });
  it('answers requested provider and prices using backend facts rather than model text', async () => {
    const { ai } = setup({ requestedFields: ['PROVIDER', 'PRICE', 'PLANS'] });
    const actual = await ai.answer({ question: 'bên nào bán cái phòng khám, nhiêu tiền?' });
    expect(actual.answer).toContain('Công ty A'); expect(actual.answer).toContain('300.000');
  });
  it('does not answer compatibility by listing irrelevant prices', async () => {
    const { ai } = setup({ requestedFields: ['COMPATIBILITY'] });
    expect(await ai.answer({ question: 'chạy được trên mac không?' })).toMatchObject({ outcome: 'NO_SOURCES', grounded: false });
  });
  it.each([
    ['Hướng dẫn tôi sử dụng góiemukey desktop', 'Hướng dẫn tải sử dụng EmuKey Desktop'],
    ['Hướng dẫn tôi sử dụng gói EmuKey Desktop', 'Hướng dẫn tải sử dụng EmuKey Desktop'],
    ['Mình mới mua gói EmuKey Desktop, bắt đầu thế nào?', 'Cách bắt đầu cài đặt kích hoạt sử dụng EmuKey Desktop'],
  ])('cites the published Help setup steps for %s', async (question, searchQuery) => {
    const { ai, gateway, catalog, knowledge } = setup({
      intent: 'USAGE_GUIDANCE',
      searchQuery,
      productReference: 'EmuKey Desktop',
    });
    const content = 'Tải bộ cài đặt chính thức từ trang sản phẩm, tiến hành thiết lập theo trình hướng dẫn và áp dụng License Key được cấp sau khi thanh toán.';
    const guide = {
      id: 'setup-chunk',
      documentId: 'desktop-guide',
      documentTitle: 'Hướng dẫn cài đặt và sử dụng EmuKey Desktop',
      documentVersion: 1,
      chunkIndex: 1,
      content,
    };
    catalog.search.mockResolvedValue([]);
    knowledge.search.mockResolvedValue([guide]);
    gateway.answerGrounded.mockImplementation(async ({ sources }) => ({
      answer: '',
      grounded: true,
      citedSourceIds: [guide.id],
      evidence: [{ sourceId: guide.id, quote: sources[0].content }],
    }));
    const result = await ai.answer({ question });
    expect(result).toMatchObject({
      outcome: 'ANSWERED',
      grounded: true,
      answer: [
        '1. Tải bộ cài đặt chính thức từ trang sản phẩm.',
        '2. Tiến hành thiết lập theo trình hướng dẫn.',
        '3. Áp dụng License Key được cấp sau khi thanh toán.',
      ].join('\n'),
      citationDetails: [{ documentId: guide.documentId, excerpt: content }],
    });
    expect(await ai.isCurrent(result, question)).toBe(true);
  });
  it.each([
    'Cách sao lưu EmuKey Desktop?',
    'Cách xử lý lỗi E991 trong EmuKey Desktop?',
  ])('keeps explicit requirements when the retrieval query omits them: %s', async (question) => {
    const { ai, gateway, catalog, knowledge } = setup({
      intent: 'USAGE_GUIDANCE',
      searchQuery: 'Hướng dẫn sử dụng EmuKey Desktop',
      productReference: 'EmuKey Desktop',
    });
    const guide = {
      id: 'setup-chunk',
      documentId: 'desktop-guide',
      documentTitle: 'Hướng dẫn cài đặt EmuKey Desktop',
      documentVersion: 1,
      chunkIndex: 0,
      content: 'Tải bộ cài đặt EmuKey Desktop từ trang sản phẩm và chạy trình hướng dẫn.',
    };
    catalog.search.mockResolvedValue([]);
    knowledge.search.mockResolvedValue([guide]);
    gateway.answerGrounded.mockResolvedValue({
      answer: '',
      grounded: true,
      citedSourceIds: [guide.id],
      evidence: [{ sourceId: guide.id, quote: guide.content }],
    });
    expect(await ai.answer({ question })).toMatchObject({ outcome: 'NO_SOURCES', grounded: false });
  });
});
