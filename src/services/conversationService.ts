import EventEmitter from "node:events";
import { nanoid } from "nanoid";
import { ConversationRepository } from "./conversationRepository.js";
import { RunService } from "./runService.js";
import type { Conversation, ConversationMessage } from "../types/conversation.js";
import type { RunMode, RunState } from "../types/task.js";

type ConversationEvent = {
  type: "message" | "update" | "thinking";
  conversationId: string;
  data: unknown;
};

export class ConversationService {
  private events = new EventEmitter();

  constructor(
    private repo = new ConversationRepository(),
    private runService = new RunService()
  ) {
    this.events.setMaxListeners(100);
  }

  onConversationEvent(conversationId: string, listener: (event: ConversationEvent) => void): () => void {
    const eventName = `conv:${conversationId}`;
    this.events.on(eventName, listener);
    return () => this.events.off(eventName, listener);
  }

  private emit(conversationId: string, event: ConversationEvent) {
    this.events.emit(`conv:${conversationId}`, event);
  }

  async list(): Promise<Conversation[]> {
    return this.repo.list();
  }

  async get(id: string): Promise<Conversation> {
    return this.repo.get(id);
  }

  async create(projectName: string, firstMessage: string, mode: RunMode = "auto"): Promise<{ conversation: Conversation; userMessage: ConversationMessage }> {
    const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${nanoid(6)}`;
    const now = new Date().toISOString();
    const conv: Conversation = {
      id,
      projectName,
      title: summarize(firstMessage),
      messages: [],
      createdAt: now,
      updatedAt: now
    };
    await this.repo.save(conv);
    const userMessage = await this.postMessage(id, firstMessage, mode);
    return { conversation: await this.repo.get(id), userMessage };
  }

  async postMessage(conversationId: string, content: string, mode: RunMode = "auto"): Promise<ConversationMessage> {
    const conv = await this.repo.get(conversationId);
    const now = new Date().toISOString();
    const userMessage: ConversationMessage = {
      id: nanoid(8),
      role: "user",
      content,
      createdAt: now
    };
    conv.messages.push(userMessage);
    conv.updatedAt = now;
    await this.repo.save(conv);
    this.emit(conversationId, { type: "message", conversationId, data: userMessage });

    void this.runAndAppendAssistant(conv, content, mode).catch(async (error) => {
      await this.appendErrorMessage(conversationId, error);
    });

    return userMessage;
  }

  private async runAndAppendAssistant(conv: Conversation, requirement: string, mode: RunMode): Promise<void> {
    const fastReply = matchTrivialResponse(requirement);
    if (fastReply && conv.messages.length <= 1) {
      // Skip Claude for first-message greetings — instant + 0 tokens
      await this.appendStaticAssistant(conv.id, fastReply);
      return;
    }
    const history = renderHistory(conv.messages.slice(0, -1));
    this.emit(conv.id, { type: "thinking", conversationId: conv.id, data: { status: "starting", text: "Claude is thinking…" } });
    const run = await this.runService.startRun(conv.projectName, requirement, 3, mode, history);
    this.emit(conv.id, { type: "thinking", conversationId: conv.id, data: { status: "running", text: "Reading repository & drafting answer…", runId: run.runId } });
    const finalState = await this.runService.waitForRun(run.runId);
    await this.appendAssistantFromRun(conv.id, finalState);
  }

  private async appendStaticAssistant(conversationId: string, content: string): Promise<void> {
    const conv = await this.repo.get(conversationId);
    const now = new Date().toISOString();
    const message: ConversationMessage = {
      id: nanoid(8),
      role: "assistant",
      content,
      createdAt: now
    };
    conv.messages.push(message);
    conv.updatedAt = now;
    await this.repo.save(conv);
    this.emit(conversationId, { type: "message", conversationId, data: message });
  }

  private async appendAssistantFromRun(conversationId: string, run: RunState): Promise<void> {
    const conv = await this.repo.get(conversationId);
    const now = new Date().toISOString();
    const content = buildAssistantContent(run);
    const message: ConversationMessage = {
      id: nanoid(8),
      role: "assistant",
      content,
      runId: run.runId,
      proposedTasks: run.proposedTasks,
      createdAt: now
    };
    conv.messages.push(message);
    conv.updatedAt = now;
    await this.repo.save(conv);
    this.emit(conversationId, { type: "message", conversationId, data: message });
  }

  async confirmProposal(conversationId: string, messageId: string): Promise<ConversationMessage> {
    const conv = await this.repo.get(conversationId);
    const target = conv.messages.find((m) => m.id === messageId);
    if (!target) {
      throw new Error("Message not found.");
    }
    if (target.proposalConfirmed) {
      throw new Error("This proposal was already confirmed.");
    }
    if (!target.proposedTasks || !target.proposedTasks.length) {
      throw new Error("This message has no proposed tasks to confirm.");
    }

    target.proposalConfirmed = true;
    const now = new Date().toISOString();
    const userConfirm: ConversationMessage = {
      id: nanoid(8),
      role: "user",
      content: `[Confirmed] Create ${target.proposedTasks.length} task(s) for Codex.`,
      createdAt: now
    };
    conv.messages.push(userConfirm);
    conv.updatedAt = now;
    await this.repo.save(conv);
    this.emit(conversationId, { type: "message", conversationId, data: userConfirm });

    void (async () => {
      try {
        const requirement = findOriginalUserRequirement(conv, target.id);
        this.emit(conversationId, { type: "thinking", conversationId, data: { status: "running", text: "Codex is implementing the tasks…" } });
        const run = await this.runService.startRunWithPlan(conv.projectName, requirement, target.proposedTasks!);
        const finalState = await this.runService.waitForRun(run.runId);
        await this.appendAssistantFromRun(conversationId, finalState);
      } catch (error) {
        await this.appendErrorMessage(conversationId, error);
      }
    })();

    return userConfirm;
  }

  private async appendErrorMessage(conversationId: string, error: unknown): Promise<void> {
    const conv = await this.repo.get(conversationId).catch(() => undefined);
    if (!conv) return;
    const now = new Date().toISOString();
    const message: ConversationMessage = {
      id: nanoid(8),
      role: "assistant",
      content: `[Error] ${error instanceof Error ? error.message : String(error)}`,
      createdAt: now
    };
    conv.messages.push(message);
    conv.updatedAt = now;
    await this.repo.save(conv);
    this.emit(conversationId, { type: "message", conversationId, data: message });
  }
}

function summarize(text: string): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > 80 ? `${compact.slice(0, 77)}...` : compact;
}

const MAX_HISTORY_MESSAGES = 10;
const MAX_MESSAGE_CHARS = 4000;

function renderHistory(messages: ConversationMessage[]): string {
  if (!messages.length) return "";
  const recent = messages.slice(-MAX_HISTORY_MESSAGES);
  return recent
    .map((m) => {
      const truncated = m.content.length > MAX_MESSAGE_CHARS
        ? `${m.content.slice(0, MAX_MESSAGE_CHARS)}\n... [truncated]`
        : m.content;
      return `[${m.role.toUpperCase()}]\n${truncated}`;
    })
    .join("\n\n---\n\n");
}

function buildAssistantContent(run: RunState): string {
  if (run.answer && run.answer.trim()) {
    return stripTrailingJson(run.answer);
  }
  if (run.status === "FAILED") {
    return `**Run failed.** ${run.error ?? "Unknown error"}`;
  }
  if (run.status === "STOPPED") {
    return `**Run stopped.** Partial changes may exist in worktree: \`${run.worktreePath ?? "(none)"}\``;
  }
  if (!run.tasks.length) {
    return "_(No response received from Claude.)_";
  }
  const taskList = run.tasks.map((t) => `- **${t.id}**: ${t.title} — _${t.status}_`).join("\n");
  const branchInfo = run.branchName ? `\n\n**Branch:** \`${run.branchName}\`\n**Worktree:** \`${run.worktreePath}\`` : "";
  return `I've created a plan with ${run.tasks.length} task${run.tasks.length === 1 ? "" : "s"}:\n\n${taskList}${branchInfo}\n\n_Status: ${run.status}_`;
}

function stripTrailingJson(text: string): string {
  // Remove trailing ```json ... ``` block if present
  return text.replace(/\s*```json[\s\S]*?```\s*$/i, "").trim();
}

function matchTrivialResponse(input: string): string | null {
  const text = input.trim().toLowerCase().replace(/[!.?,]+$/, "");
  if (text.length > 30) return null;

  const greetings = ["hi", "hello", "hey", "yo", "xin chào", "chào", "halo", "hola"];
  const thanks = ["thanks", "thank you", "thx", "ty", "cảm ơn", "cám ơn", "tks"];
  const ok = ["ok", "oke", "okay", "got it", "hiểu rồi"];

  if (greetings.some((g) => text === g || text.startsWith(g + " ") || text.startsWith(g + ",") )) {
    return "Xin chào! 👋 Tôi có thể giúp bạn phân tích code, trả lời câu hỏi về repository, hoặc thực hiện thay đổi code (chạy qua Codex sau khi bạn xác nhận). Bạn cần gì hôm nay?";
  }
  if (thanks.some((g) => text === g || text.startsWith(g + " "))) {
    return "Không có gì! Cứ hỏi tiếp nếu bạn cần thêm gì. 🙂";
  }
  if (ok.some((g) => text === g)) {
    return "👍";
  }
  return null;
}

function findOriginalUserRequirement(conv: { messages: ConversationMessage[] }, assistantMessageId: string): string {
  const idx = conv.messages.findIndex((m) => m.id === assistantMessageId);
  if (idx <= 0) return "(confirmed proposed tasks)";
  for (let i = idx - 1; i >= 0; i--) {
    if (conv.messages[i].role === "user") {
      return conv.messages[i].content;
    }
  }
  return "(confirmed proposed tasks)";
}
