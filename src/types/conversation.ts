import type { PlannedTask } from "./task.js";

export type MessageRole = "user" | "assistant";

export type ConversationMessage = {
  id: string;
  role: MessageRole;
  content: string;
  runId?: string;
  proposedTasks?: PlannedTask[];
  proposalConfirmed?: boolean;
  createdAt: string;
};

export type Conversation = {
  id: string;
  projectName: string;
  title: string;
  messages: ConversationMessage[];
  createdAt: string;
  updatedAt: string;
};
