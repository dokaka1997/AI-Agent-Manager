import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { RunRepository } from "../services/runRepository.js";
import { RunService } from "../services/runService.js";
import { ConversationService } from "../services/conversationService.js";
import { getAgentsStatus, launchAgentLogin } from "../services/agentService.js";
import { selectProjectFolder } from "../services/folderPickerService.js";
import { addProject, listProjects, validateProject } from "../services/projectService.js";
import { defaultProtectedFiles } from "../utils/safety.js";

const projectInputSchema = z.object({
  name: z.string().min(1).regex(/^[a-zA-Z0-9_-]+$/, "Use letters, numbers, underscores, or dashes."),
  repoPath: z.string().min(1),
  mainBranch: z.string().min(1),
  testCommand: z.string().optional(),
  buildCommand: z.string().optional(),
  protectedFiles: z.array(z.string()).optional()
});

const runInputSchema = z.object({
  projectName: z.string().min(1),
  requirement: z.string().min(1),
  maxReviewLoops: z.number().int().min(1).max(10).optional(),
  mode: z.enum(["auto", "manual"]).optional()
});

const conversationCreateSchema = z.object({
  projectName: z.string().min(1),
  message: z.string().min(1),
  mode: z.enum(["auto", "manual"]).optional()
});

const conversationMessageSchema = z.object({
  message: z.string().min(1),
  mode: z.enum(["auto", "manual"]).optional()
});

export async function createApp(): Promise<express.Express> {
  const app = express();
  const repository = new RunRepository();
  const runService = new RunService(repository);
  const conversationService = new ConversationService(undefined, runService);

  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/agents/status", async (_req, res, next) => {
    try {
      res.json(await getAgentsStatus());
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/agents/codex/connect", async (_req, res, next) => {
    try {
      res.json(await launchAgentLogin("codex"));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/agents/claude/connect", async (_req, res, next) => {
    try {
      res.json(await launchAgentLogin("claude"));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/projects", async (_req, res, next) => {
    try {
      res.json(await listProjects());
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/projects/select-folder", async (_req, res, next) => {
    try {
      res.json(await selectProjectFolder());
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/projects", async (req, res, next) => {
    try {
      const input = projectInputSchema.parse(req.body);
      const project = await addProject(input.name, {
        repoPath: input.repoPath,
        mainBranch: input.mainBranch,
        testCommand: input.testCommand || undefined,
        buildCommand: input.buildCommand || undefined,
        protectedFiles: defaultProtectedFiles(input.protectedFiles)
      });
      res.status(201).json(project);
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/projects/validate", async (req, res, next) => {
    try {
      const input = projectInputSchema.omit({ name: true }).parse(req.body);
      res.json(await validateProject({
        ...input,
        protectedFiles: defaultProtectedFiles(input.protectedFiles)
      }));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/runs", async (_req, res, next) => {
    try {
      res.json(await repository.listRuns());
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/runs", async (req, res, next) => {
    try {
      const input = runInputSchema.parse(req.body);
      const state = await runService.startRun(input.projectName, input.requirement, input.maxReviewLoops ?? 3, input.mode ?? "auto");
      res.status(202).json({ runId: state.runId, state });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/runs/:runId/approve-tasks", async (req, res, next) => {
    try {
      res.json(await runService.approveTasks(req.params.runId));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/runs/:runId", async (req, res, next) => {
    try {
      res.json(await repository.getRun(req.params.runId));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/runs/:runId/stop", async (req, res, next) => {
    try {
      res.json(await runService.stopRun(req.params.runId));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/runs/:runId/rerun-failed-task", async (req, res, next) => {
    try {
      res.json(await runService.rerunFailedTask(req.params.runId));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/runs/:runId/logs", async (req, res, next) => {
    try {
      res.type("text/plain").send(await repository.getLogs(req.params.runId));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/runs/:runId/diff", async (req, res, next) => {
    try {
      res.type("text/plain").send(await runService.getDiff(req.params.runId));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/runs/:runId/events", async (req, res, next) => {
    try {
      const runId = req.params.runId;
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive"
      });

      res.write(`event: hello\ndata: ${JSON.stringify({ runId })}\n\n`);
      const unsubscribe = runService.onRunEvent(runId, (event) => {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
      });

      req.on("close", unsubscribe);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/conversations", async (_req, res, next) => {
    try {
      res.json(await conversationService.list());
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/conversations", async (req, res, next) => {
    try {
      const input = conversationCreateSchema.parse(req.body);
      const result = await conversationService.create(input.projectName, input.message, input.mode ?? "auto");
      res.status(201).json(result.conversation);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/conversations/:id", async (req, res, next) => {
    try {
      res.json(await conversationService.get(req.params.id));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/conversations/:id/messages", async (req, res, next) => {
    try {
      const input = conversationMessageSchema.parse(req.body);
      const userMessage = await conversationService.postMessage(req.params.id, input.message, input.mode ?? "auto");
      res.status(202).json(userMessage);
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/conversations/:id/messages/:messageId/confirm", async (req, res, next) => {
    try {
      const userMessage = await conversationService.confirmProposal(req.params.id, req.params.messageId);
      res.status(202).json(userMessage);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/conversations/:id/events", async (req, res, next) => {
    try {
      const conversationId = req.params.id;
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive"
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ conversationId })}\n\n`);
      const unsubscribe = conversationService.onConversationEvent(conversationId, (event) => {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
      });
      req.on("close", unsubscribe);
    } catch (error) {
      next(error);
    }
  });

  await attachFrontend(app);

  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: error.errors.map((issue) => issue.message).join(", ") });
      return;
    }
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  });

  return app;
}

async function attachFrontend(app: express.Express): Promise<void> {
  const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
  const clientRoot = path.join(root, "client");
  const distPath = path.join(root, "dist-client");

  if (process.env.NODE_ENV === "production") {
    app.use(express.static(distPath));
    app.get("*", (_req, res) => res.sendFile(path.join(distPath, "index.html")));
    return;
  }

  const { createServer } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  const { default: tailwindcss } = await import("@tailwindcss/vite");
  const vite = await createServer({
    root: clientRoot,
    plugins: [react(), tailwindcss()],
    server: { middlewareMode: true },
    appType: "spa"
  });
  app.use(vite.middlewares);
}
