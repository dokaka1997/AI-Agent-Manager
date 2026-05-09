import fs from "fs-extra";
import path from "node:path";
import type { Conversation } from "../types/conversation.js";

export class ConversationRepository {
  constructor(private dir = "conversations") {}

  private filePath(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  async list(): Promise<Conversation[]> {
    await fs.ensureDir(this.dir);
    const entries = await fs.readdir(this.dir);
    const items = await Promise.all(
      entries
        .filter((entry) => entry.endsWith(".json"))
        .map(async (entry) => {
          try {
            const raw = await fs.readFile(path.join(this.dir, entry), "utf8");
            return JSON.parse(raw) as Conversation;
          } catch {
            return undefined;
          }
        })
    );
    return items
      .filter((c): c is Conversation => Boolean(c))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(id: string): Promise<Conversation> {
    const raw = await fs.readFile(this.filePath(id), "utf8");
    return JSON.parse(raw) as Conversation;
  }

  async save(conversation: Conversation): Promise<void> {
    await fs.ensureDir(this.dir);
    await fs.writeFile(this.filePath(conversation.id), JSON.stringify(conversation, null, 2), "utf8");
  }

  async exists(id: string): Promise<boolean> {
    return fs.pathExists(this.filePath(id));
  }
}
