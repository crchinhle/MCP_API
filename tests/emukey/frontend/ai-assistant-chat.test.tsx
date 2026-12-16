import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthProvider,
  type AuthUser,
} from "../../../EmuKey/frontend/src/application/auth/authContext";
import { AiAssistantLauncher } from "../../../EmuKey/frontend/src/presentation/components/AiAssistantLauncher";

const sessionId = "11111111-1111-4111-8111-111111111111";
const customer = {
  id: "buyer",
  role: "CUSTOMER",
  email: "buyer@example.test",
  displayName: "Buyer",
  status: "ACTIVE",
};
const answer = (outcome = "ANSWERED") => ({
  answer: "Câu trả lời có căn cứ",
  outcome,
  intent: "PRODUCT_QA",
  grounded: true,
  citedSourceIds: [],
  citationDetails: [],
  catalogSources: [],
  recommendations: [],
  sessionId,
});
let calls: { path: string; body: Record<string, unknown> }[];
let respond: (
  path: string,
  body: Record<string, unknown>,
) => Response | Promise<Response>;
function mount(user: AuthUser | null = null) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <AuthProvider skipBootstrap initialUser={user}>
        <MemoryRouter>
          <AiAssistantLauncher />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Mở trợ lý AI" }));
  return { ...view, client };
}
function send(text = "Tư vấn sản phẩm") {
  fireEvent.change(
    screen.getByRole("textbox", { name: "Câu hỏi cho trợ lý AI" }),
    { target: { value: text } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
}
beforeEach(() => {
  sessionStorage.clear();
  calls = [];
  respond = () => Response.json(answer());
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(String(url), "http://localhost").pathname.replace(
        "/api/v1",
        "",
      );
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.push({ path, body });
      return respond(path, body);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AI assistant chat", () => {
  it.each([null, customer])(
    "retries an in-progress AI request with the same intent for %j",
    async (user) => {
      let attempts = 0;
      respond = (path) => {
        if (path.endsWith("/messages")) return Response.json([]);
        if (path.endsWith("/ask") || path.endsWith("/ai-ask")) {
          attempts++;
          return attempts === 1
            ? Response.json(
                { error: { code: "AI_REQUEST_IN_PROGRESS" } },
                { status: 409 },
              )
            : Response.json(answer());
        }
        return Response.json({ id: sessionId, status: "AI_ACTIVE" });
      };
      mount(user);
      send("Câu hỏi đang xử lý");
      await screen.findByRole("alert");
      await waitFor(() =>
        expect(
          (screen.getByRole("textbox") as HTMLTextAreaElement).disabled,
        ).toBe(false),
      );
      fireEvent.click(screen.getByRole("button", { name: "Thử gửi lại" }));
      await screen.findByText("Câu trả lời có căn cứ");
      const asks = calls.filter(
        (call) => call.path.endsWith("/ask") || call.path.endsWith("/ai-ask"),
      );
      expect(asks).toHaveLength(2);
      expect(asks[1].body.clientMessageId).toBe(asks[0].body.clientMessageId);
      expect(screen.getAllByText("Câu hỏi đang xử lý")).toHaveLength(1);
    },
  );

  it.each([
    "CONVERSATION_STATE_INVALID",
    "CONVERSATION_CLOSED",
    "CONVERSATION_ACCESS_DENIED",
    "CONVERSATION_NOT_FOUND",
  ])("blocks a terminal conversation conflict %s", async (code) => {
    respond = () => Response.json({ error: { code } }, { status: 409 });
    mount();
    send();
    await screen.findByRole("alert");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "Thử gửi lại" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Bắt đầu hội thoại mới" }),
    ).toBeTruthy();
  });

  it("invalidates a stale source replay without blocking new questions or reusing its intent", async () => {
    respond = () => Response.json({}, { status: 503 });
    mount();
    send("Câu hỏi có nguồn thay đổi");
    await screen.findByRole("alert");
    respond = () =>
      Response.json({ error: { code: "AI_SOURCES_CHANGED" } }, { status: 409 });
    fireEvent.click(screen.getByRole("button", { name: "Thử gửi lại" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Nguồn tham khảo đã thay đổi",
      ),
    );
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(
      false,
    );
    expect(screen.queryByRole("button", { name: "Thử gửi lại" })).toBeNull();
    respond = () => Response.json(answer());
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    await screen.findByText("Câu trả lời có căn cứ");
    expect(calls[1].body.clientMessageId).toBe(calls[0].body.clientMessageId);
    expect(calls[2].body.clientMessageId).not.toBe(
      calls[1].body.clientMessageId,
    );
    expect(calls[2].body.question).toBe("Câu hỏi có nguồn thay đổi");
  });

  it("keeps an unrecognized 409 retryable instead of treating it as a closed conversation", async () => {
    respond = () =>
      Response.json({ error: { code: "OTHER_AI_CONFLICT" } }, { status: 409 });
    mount();
    send();
    await screen.findByRole("alert");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(
      false,
    );
    respond = () => Response.json(answer());
    fireEvent.click(screen.getByRole("button", { name: "Thử gửi lại" }));
    await screen.findByText("Câu trả lời có căn cứ");
    expect(calls[1].body.clientMessageId).toBe(calls[0].body.clientMessageId);
  });

  it("retries public provider-unavailable responses without duplicating a turn or retaining failed answers", async () => {
    respond = () =>
      Response.json({
        ...answer("PROVIDER_UNAVAILABLE"),
        answer: "AI tạm thời gián đoạn",
      });
    mount();
    send("Câu hỏi cần thử lại");
    await screen.findByText("AI tạm thời gián đoạn");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
      "Câu hỏi cần thử lại",
    );
    fireEvent.click(screen.getByRole("button", { name: "Thử gửi lại" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    await waitFor(() =>
      expect(
        (screen.getByRole("textbox") as HTMLTextAreaElement).disabled,
      ).toBe(false),
    );
    expect(screen.getAllByText("AI tạm thời gián đoạn")).toHaveLength(1);
    expect(
      screen.getAllByText("Câu hỏi cần thử lại", { selector: "p" }),
    ).toHaveLength(1);
    respond = () => Response.json(answer());
    fireEvent.click(screen.getByRole("button", { name: "Thử gửi lại" }));
    await screen.findByText("Câu trả lời có căn cứ");
    expect(calls).toHaveLength(3);
    expect(calls[1].body.sessionId).toBe(sessionId);
    expect(calls[1].body.clientMessageId).toBe(calls[0].body.clientMessageId);
    expect(calls[2].body.clientMessageId).toBe(calls[0].body.clientMessageId);
    expect(
      screen.getAllByText("Câu hỏi cần thử lại", { selector: "p" }),
    ).toHaveLength(1);
    expect(screen.getAllByText("Câu trả lời có căn cứ")).toHaveLength(1);
    expect(screen.queryByText("AI tạm thời gián đoạn")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    const saved = JSON.parse(
      sessionStorage.getItem("emukey-ai-guest-session:guest")!,
    );
    expect(saved.messages).toHaveLength(2);
  });

  it("removes an unavailable reply invalidated by changed sources and submits a fresh intent in the same session", async () => {
    respond = () =>
      Response.json({
        ...answer("PROVIDER_UNAVAILABLE"),
        answer: "Phản hồi không còn hợp lệ",
      });
    mount();
    send("Kiểm tra nguồn mới");
    await screen.findByText("Phản hồi không còn hợp lệ");
    respond = () =>
      Response.json({ error: { code: "AI_SOURCES_CHANGED" } }, { status: 409 });
    fireEvent.click(screen.getByRole("button", { name: "Thử gửi lại" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Nguồn tham khảo đã thay đổi",
      ),
    );
    expect(screen.queryByText("Phản hồi không còn hợp lệ")).toBeNull();
    expect(
      screen.queryByRole("link", { name: "Liên hệ nhân viên hỗ trợ" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Thử gửi lại" })).toBeNull();
    const saved = JSON.parse(
      sessionStorage.getItem("emukey-ai-guest-session:guest")!,
    );
    expect(saved.sessionId).toBe(sessionId);
    expect(
      saved.messages.every(
        (message: { senderType: string }) => message.senderType !== "AI",
      ),
    ).toBe(true);
    respond = () => Response.json(answer());
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    await screen.findByText("Câu trả lời có căn cứ");
    expect(calls[1].body.clientMessageId).toBe(calls[0].body.clientMessageId);
    expect(calls[2].body.clientMessageId).not.toBe(
      calls[1].body.clientMessageId,
    );
    expect(calls[2].body.sessionId).toBe(sessionId);
  });

  it("lets guests chat, remembers only the server session, restores history and starts fresh", async () => {
    const view = mount();
    send();
    expect(await screen.findByText("Câu trả lời có căn cứ")).toBeTruthy();
    expect(calls[0].path).toBe("/public/assistant/ask");
    expect(calls[0].body.sessionId).toBeUndefined();
    send("Gói đó hỗ trợ mấy máy?");
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].body.sessionId).toBe(sessionId);
    await waitFor(() =>
      expect(screen.getAllByText("Câu trả lời có căn cứ")).toHaveLength(2),
    );
    view.unmount();
    mount();
    expect(screen.getByText("Gói đó hỗ trợ mấy máy?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hội thoại mới" }));
    send("Một yêu cầu khác");
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2].body.sessionId).toBeUndefined();
  });

  it("reuses the failed intent UUID on retry, blocks duplicate submits, and changes UUID after success", async () => {
    let release: (value: Response) => void = () => undefined;
    respond = () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      });
    mount();
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "Tư vấn sản phẩm" },
    });
    const form = screen
      .getByRole("button", { name: "Gửi câu hỏi" })
      .closest("form")!;
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    release(Response.json({ error: { code: "UNAVAILABLE" } }, { status: 503 }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    respond = () => Response.json(answer());
    fireEvent.click(screen.getByRole("button", { name: "Thử gửi lại" }));
    expect(await screen.findByText("Câu trả lời có căn cứ")).toBeTruthy();
    expect(calls[1].body.clientMessageId).toBe(calls[0].body.clientMessageId);
    send();
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2].body.clientMessageId).not.toBe(
      calls[1].body.clientMessageId,
    );
  });

  it("keeps Shift+Enter and IME Enter as input and supports closing by Escape", async () => {
    mount();
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Hỏi" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(calls).toHaveLength(0);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("Câu trả lời có căn cứ")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Mở trợ lý AI" }),
    );
  });

  it.each([
    "ANSWERED",
    "CLARIFICATION",
    "OUT_OF_SCOPE",
    "SUPPORT_REQUIRED",
    "NO_SOURCES",
    "PROVIDER_UNAVAILABLE",
  ])("shows guest support only for eligible outcome %s", async (outcome) => {
    respond = () => Response.json(answer(outcome));
    mount();
    send();
    await screen.findByText("Câu trả lời có căn cứ");
    const link = screen.queryByRole("link", {
      name: "Liên hệ nhân viên hỗ trợ",
    });
    expect(Boolean(link)).toBe(
      ["SUPPORT_REQUIRED", "NO_SOURCES", "PROVIDER_UNAVAILABLE"].includes(
        outcome,
      ),
    );
    if (link) expect(link.getAttribute("href")).toBe("/auth");
  });

  it.each(["recommendations", "catalogSources"])(
    "renders only answer text and source buttons for %s",
    async (field) => {
      const productId = "33333333-3333-4333-8333-333333333333";
      const planId = "44444444-4444-4444-8444-444444444444";
      const content = JSON.stringify({
        productId,
        planId,
        hashInput: "internal-catalog-hash-input",
        description: "Mô tả kỹ thuật trong dữ liệu nguồn",
        priceVnd: 999999,
      });
      respond = () =>
        Response.json({
          ...answer(),
          [field]: [
            {
              id: "catalog",
              kind: "CATALOG",
              content,
              productId,
              productCode: "CLASS/ONE",
              productName: "Quản lý lớp học",
              planId,
              planName: "Nhóm",
              priceVnd: 150000,
              maxActiveDevices: 3,
              durationMonths: 12,
              entitlements: { analytics: true },
            },
          ],
        });
      mount();
      send();
      await screen.findByText("Câu trả lời có căn cứ");
      expect(
        screen
          .getByRole("link", { name: "Xem nguồn: Quản lý lớp học" })
          .getAttribute("href"),
      ).toBe("/products/CLASS%2FONE");
      const visibleText = screen.getByRole("log").textContent;
      for (const technical of [
        content,
        productId,
        planId,
        "hashInput",
        "internal-catalog-hash-input",
        "999999",
      ])
        expect(visibleText).not.toContain(technical);
      expect(screen.queryByText(/Gói đề xuất:/)).toBeNull();
      expect(screen.queryByText(/150.000/)).toBeNull();
      expect(screen.queryByText("Nhóm")).toBeNull();
      expect(screen.getByRole("log").querySelector(".emu-ai-card")).toBeNull();
    },
  );

  function supportConversation(outcome: string) {
    let status = "AI_ACTIVE";
    const stored: Record<string, unknown>[] = [];
    const fail = { handoff: false, append: false };
    respond = (path, body) => {
      if (path.endsWith("/messages")) {
        if (!body.content) return Response.json(stored.slice(-20));
        if (fail.append) return Response.json({}, { status: 503 });
        const message = {
          id: `server-${body.clientMessageId}`,
          clientMessageId: body.clientMessageId,
          serverSequence: stored.length + 1,
          senderType: "CUSTOMER",
          content: body.content,
        };
        stored.push(message);
        return Response.json(message, { status: 201 });
      }
      if (path.endsWith("/ai-ask")) return Response.json(answer(outcome));
      if (path.endsWith("/request-support")) {
        if (fail.handoff) return Response.json({}, { status: 503 });
        status = "WAITING_SUPPORT";
      }
      return Response.json({ id: sessionId, status });
    };
    return {
      fail,
      stored,
      setStatus: (next: string) => {
        status = next;
      },
    };
  }
  const textbox = () => screen.getByRole("textbox") as HTMLTextAreaElement;
  const sendToStaff = (text: string) => {
    fireEvent.change(
      screen.getByRole("textbox", { name: "Tin nhắn cho nhân viên hỗ trợ" }),
      { target: { value: text } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Gửi tin nhắn" }));
  };
  const appended = () =>
    calls.filter((c) => c.path.endsWith("/messages") && c.body.content);

  it("hands off without another click when staff is required, then chats with staff in the widget", async () => {
    const server = supportConversation("SUPPORT_REQUIRED");
    mount(customer);
    send("Cho tôi gặp nhân viên");
    await screen.findByText("Đã chuyển sang nhân viên hỗ trợ.");
    expect(
      calls.filter((c) => c.path.endsWith("/request-support")),
    ).toHaveLength(1);
    await waitFor(() => expect(textbox().disabled).toBe(false));
    sendToStaff("Đơn hàng của tôi chưa có key");
    await waitFor(() => expect(appended()).toHaveLength(1));
    expect(calls.filter((c) => c.path.endsWith("/ai-ask"))).toHaveLength(1);
    await waitFor(() => expect(textbox().value).toBe(""));
    server.stored.push({
      id: "staff-reply",
      clientMessageId: "staff-reply",
      serverSequence: server.stored.length + 1,
      senderType: "SUPPORT",
      content: "Em đang kiểm tra ạ",
    });
    await screen.findByText("Em đang kiểm tra ạ", {}, { timeout: 5000 });
    expect(screen.getAllByText("Đơn hàng của tôi chưa có key")).toHaveLength(1);
  });

  it("keeps sent messages in order after they leave the latest server page", async () => {
    const server = supportConversation("SUPPORT_REQUIRED");
    mount(customer);
    send("Cho tôi gặp nhân viên");
    await screen.findByText("Đã chuyển sang nhân viên hỗ trợ.");
    await waitFor(() => expect(textbox().disabled).toBe(false));
    sendToStaff("Tin đầu tiên của khách");
    await waitFor(() => expect(textbox().value).toBe(""));
    await waitFor(() => expect(server.stored).toHaveLength(1));
    // Let the widget observe the stored message before newer ones push it out.
    await act(() => new Promise((resolve) => setTimeout(resolve, 2500)));
    for (let n = 1; n <= 20; n++)
      server.stored.push({
        id: `staff-${n}`,
        clientMessageId: `staff-${n}`,
        serverSequence: n + 1,
        senderType: "SUPPORT",
        content: `Phản hồi ${n}`,
      });
    await screen.findByText("Phản hồi 20", {}, { timeout: 5000 });
    expect(screen.queryByText("Tin đầu tiên của khách")).toBeNull();
  });

  it("keeps the AI answer and a manual handoff button when the automatic handoff fails", async () => {
    const server = supportConversation("SUPPORT_REQUIRED");
    server.fail.handoff = true;
    mount(customer);
    send("Cho tôi gặp nhân viên");
    await screen.findByRole("alert");
    expect(screen.getByText("Câu trả lời có căn cứ")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Thử gửi lại" })).toBeNull();
    server.fail.handoff = false;
    fireEvent.click(
      await screen.findByRole("button", { name: "Liên hệ nhân viên hỗ trợ" }),
    );
    await screen.findByText("Đã chuyển sang nhân viên hỗ trợ.");
    expect(calls.filter((c) => c.path.endsWith("/ai-ask"))).toHaveLength(1);
  });

  it("retries a failed staff message with the same client message id", async () => {
    const server = supportConversation("SUPPORT_REQUIRED");
    mount(customer);
    send("Cho tôi gặp nhân viên");
    await screen.findByText("Đã chuyển sang nhân viên hỗ trợ.");
    await waitFor(() => expect(textbox().disabled).toBe(false));
    server.fail.append = true;
    sendToStaff("Tin bị lỗi mạng");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("AI");
    server.fail.append = false;
    fireEvent.click(screen.getByRole("button", { name: "Thử gửi lại" }));
    await waitFor(() => expect(textbox().value).toBe(""));
    expect(appended()).toHaveLength(2);
    expect(appended()[1].body.clientMessageId).toBe(
      appended()[0].body.clientMessageId,
    );
    expect(
      screen.getAllByText("Tin bị lỗi mạng", { selector: "p" }),
    ).toHaveLength(1);
  });

  it("keeps handoff optional when the AI only lacks sources", async () => {
    supportConversation("NO_SOURCES");
    mount(customer);
    send();
    await screen.findByText("Câu trả lời có căn cứ");
    expect(calls.some((c) => c.path.endsWith("/request-support"))).toBe(false);
    fireEvent.click(
      screen.getByRole("button", { name: "Liên hệ nhân viên hỗ trợ" }),
    );
    await screen.findByText("Đã chuyển sang nhân viên hỗ trợ.");
    expect(
      calls.find((c) => c.path.endsWith("/request-support"))?.body.reason,
    ).toBeTruthy();
  });

  it("closes the widget when opening the support page", async () => {
    supportConversation("SUPPORT_REQUIRED");
    mount(customer);
    send("Cho tôi gặp nhân viên");
    const link = await screen.findByRole("link", { name: "Mở hội thoại hỗ trợ" });
    expect(link.getAttribute("href")).toContain(sessionId);
    fireEvent.click(link);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("locks a completed support chat and offers a new conversation", async () => {
    sessionStorage.setItem("emukey-ai-conversation:buyer", sessionId);
    const server = supportConversation("ANSWERED");
    server.setStatus("CLOSED");
    mount(customer);
    await screen.findByText("Hội thoại đã hoàn tất.");
    expect(textbox().disabled).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Bắt đầu hội thoại mới" }),
    );
    expect(
      (
        screen.getByRole("textbox", {
          name: "Câu hỏi cho trợ lý AI",
        }) as HTMLTextAreaElement
      ).disabled,
    ).toBe(false);
  });

  it("isolates public chat for noncustomer accounts", async () => {
    sessionStorage.setItem(
      "emukey-ai-guest-session:guest",
      JSON.stringify({ sessionId, messages: [] }),
    );
    mount({ ...customer, role: "SYSTEM_ADMIN", id: "admin" });
    send();
    await screen.findByText("Câu trả lời có căn cứ");
    expect(calls[0].path).toBe("/public/assistant/ask");
    expect(calls[0].body.sessionId).toBeUndefined();
  });

  it("opens knowledge citations through the shared public help links", async () => {
    respond = () =>
      Response.json({
        ...answer(),
        citationDetails: [
          {
            documentId: "guide",
            documentTitle: "Hướng dẫn cài đặt",
            documentVersion: 1,
            chunkId: "chunk",
            chunkIndex: 0,
            excerpt: "Tải bộ cài chính thức.",
          },
        ],
      });
    mount();
    send();
    await screen.findByText("Câu trả lời có căn cứ");
    expect(
      screen
        .getByRole("link", { name: /Hướng dẫn cài đặt/ })
        .getAttribute("href"),
    ).toBe("/help/guide");
    const excerpt = screen.getByText("Tải bộ cài chính thức.");
    expect(excerpt.closest('details')?.hasAttribute('open')).toBe(false);
    expect(
      screen.getByRole("link", { name: "Xem nguồn: Hướng dẫn cài đặt" }),
    ).toBeTruthy();
  });

  it("uses a fresh UUID when the user edits a failed question", async () => {
    respond = () => Response.json({}, { status: 503 });
    mount();
    send("Câu hỏi đầu");
    await screen.findByRole("alert");
    respond = () => Response.json(answer());
    send("Câu hỏi đã chỉnh sửa");
    await screen.findByText("Câu trả lời có căn cứ");
    expect(calls[1].body.question).toBe("Câu hỏi đã chỉnh sửa");
    expect(calls[1].body.clientMessageId).not.toBe(
      calls[0].body.clientMessageId,
    );
  });

  it("requires an explicit new guest chat after an expired server session", async () => {
    sessionStorage.setItem(
      "emukey-ai-guest-session:guest",
      JSON.stringify({ sessionId, messages: [] }),
    );
    respond = () =>
      Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
    mount();
    send();
    await screen.findByRole("alert");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(
      true,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].body.sessionId).toBe(sessionId);
    fireEvent.click(
      screen.getByRole("button", { name: "Bắt đầu hội thoại mới" }),
    );
    respond = () => Response.json(answer());
    send();
    await screen.findByText("Câu trả lời có căn cứ");
    expect(calls[1].body.sessionId).toBeUndefined();
    expect(calls[1].body.clientMessageId).not.toBe(
      calls[0].body.clientMessageId,
    );
  });

  it("reconciles server AI messages whose UUID differs from the submitted intent and restores catalog metadata", async () => {
    sessionStorage.setItem("emukey-ai-conversation:buyer", sessionId);
    let submitted: Record<string, unknown> | undefined;
    respond = (path, body) => {
      if (path.endsWith("/messages"))
        return Response.json(
          submitted
            ? [
                {
                  id: "user-message",
                  clientMessageId: submitted.clientMessageId,
                  serverSequence: 1,
                  senderType: "CUSTOMER",
                  content: submitted.question,
                },
                {
                  id: "server-answer",
                  clientMessageId: "server-derived-answer-uuid",
                  serverSequence: 2,
                  senderType: "AI",
                  content: "Câu trả lời có căn cứ",
                  outcome: "NO_SOURCES",
                  catalogSources: [],
                  recommendations: [],
                },
              ]
            : [],
        );
      if (path.endsWith("/ai-ask")) {
        submitted = body;
        return Response.json(answer("NO_SOURCES"));
      }
      return Response.json({ id: sessionId, status: "AI_ACTIVE" });
    };
    mount(customer);
    await waitFor(() =>
      expect(
        (screen.getByRole("textbox") as HTMLTextAreaElement).disabled,
      ).toBe(false),
    );
    send();
    await screen.findByText("Câu trả lời có căn cứ");
    await waitFor(() =>
      expect(
        calls.filter((c) => c.path.endsWith("/messages")).length,
      ).toBeGreaterThan(1),
    );
    await waitFor(() =>
      expect(screen.getAllByText("Câu trả lời có căn cứ")).toHaveLength(1),
    );
  });
});
