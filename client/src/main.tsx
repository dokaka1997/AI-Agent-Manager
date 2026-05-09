import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  CheckCircle2,
  Clipboard,
  Folder,
  GitBranch,
  GitCompare,
  LayoutDashboard,
  ListTodo,
  MessageSquare,
  Send,
  Moon,
  Octagon,
  Play,
  PlayCircle,
  RefreshCcw,
  ScrollText,
  Settings,
  ShieldCheck,
  Sparkles,
  Terminal,
  X
} from "lucide-react";
import "./styles.css";

type Project = {
  name: string;
  repoPath: string;
  mainBranch: string;
  testCommand?: string;
  buildCommand?: string;
  protectedFiles?: string[];
  agents?: {
    codex: {
      command: string;
    };
    claude: {
      command: string;
    };
  };
};

type AgentStatus = {
  claude: { installed: boolean; status: "connected" | "not_installed" };
  codex: { installed: boolean; status: "connected" | "not_installed" };
  git: { installed: boolean };
};

type ConnectionInstructions = {
  title: string;
  commands: string[];
  message: string;
  launched: boolean;
};

type Review = {
  status: "APPROVED" | "CHANGES_REQUESTED";
  summary: string;
};

type TaskStatus = "PENDING" | "CODING" | "REVIEWING" | "CHANGES_REQUESTED" | "APPROVED" | "FAILED";

type Task = {
  id: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  status: TaskStatus;
  latestReviewSummary?: string;
};

type Run = {
  runId: string;
  projectName: string;
  requirement: string;
  requirementSummary: string;
  mode: "auto" | "manual";
  status: string;
  createdAt: string;
  branchName?: string;
  worktreePath?: string;
  tasks: Task[];
  reviewResults: Review[];
  finalInstructions?: string;
  answer?: string;
  error?: string;
};

type Toast = {
  tone: "info" | "success" | "error";
  message: string;
};

const taskStatuses: TaskStatus[] = ["PENDING", "CODING", "REVIEWING", "CHANGES_REQUESTED", "APPROVED", "FAILED"];
const defaultProtectedFiles = ".env\n.env.*\nsecrets/**\napplication-prod.yml";
const emptyAgentStatus: AgentStatus = {
  claude: { installed: false, status: "not_installed" },
  codex: { installed: false, status: "not_installed" },
  git: { installed: false }
};

type AppView = "dashboard" | "tasks" | "chat";

type ProposedTask = {
  id: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  suggestedTestCommand?: string;
};

type ConversationMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  runId?: string;
  proposedTasks?: ProposedTask[];
  proposalConfirmed?: boolean;
  createdAt: string;
};

type Conversation = {
  id: string;
  projectName: string;
  title: string;
  messages: ConversationMessage[];
  createdAt: string;
  updatedAt: string;
};

function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [agents, setAgents] = useState<AgentStatus>(emptyAgentStatus);
  const [selectedRunId, setSelectedRunId] = useState("");
  const [selectedRun, setSelectedRun] = useState<Run | null>(null);
  const [logs, setLogs] = useState("");
  const [diff, setDiff] = useState("");
  const [toast, setToast] = useState<Toast | null>(null);
  const [modal, setModal] = useState<ConnectionInstructions | null>(null);
  const [selectedProjectName, setSelectedProjectName] = useState("");
  const [activeView, setActiveView] = useState<AppView>("dashboard");

  const notify = (message: string, tone: Toast["tone"] = "info") => {
    setToast({ message, tone });
    window.setTimeout(() => setToast(null), 3200);
  };

  const refresh = async () => {
    const [projectData, runData, agentData] = await Promise.all([
      fetchJson<Project[]>("/api/projects"),
      fetchJson<Run[]>("/api/runs"),
      fetchJson<AgentStatus>("/api/agents/status")
    ]);
    setProjects(projectData);
    setRuns(runData);
    setAgents(agentData);
    if (selectedProjectName && !projectData.some((project) => project.name === selectedProjectName)) {
      setSelectedProjectName("");
    }
    if (!selectedRunId && runData[0]) {
      setSelectedRunId(runData[0].runId);
    }
  };

  useEffect(() => {
    void refresh().catch((error) => notify(error.message, "error"));
  }, []);

  useEffect(() => {
    if (!selectedRunId) {
      setSelectedRun(null);
      return;
    }

    let closed = false;
    const load = async () => {
      const [runData, logData, diffText] = await Promise.all([
        fetchJson<Run>(`/api/runs/${selectedRunId}`),
        fetch(`/api/runs/${selectedRunId}/logs`).then((response) => response.text()),
        fetch(`/api/runs/${selectedRunId}/diff`).then((response) => response.text())
      ]);
      if (!closed) {
        setSelectedRun(runData);
        setLogs(logData);
        setDiff(diffText);
      }
    };
    void load().catch((error) => notify(error.message, "error"));

    const events = new EventSource(`/api/runs/${selectedRunId}/events`);
    events.addEventListener("log", (event) => {
      const data = JSON.parse((event as MessageEvent).data) as { level: string; message: string; at: string };
      setLogs((current) => `${current}[${data.at}] [${data.level}] ${data.message}\n`);
    });
    events.addEventListener("state", (event) => {
      setSelectedRun(JSON.parse((event as MessageEvent).data) as Run);
      void refresh().catch((error) => notify(error.message, "error"));
    });

    return () => {
      closed = true;
      events.close();
    };
  }, [selectedRunId]);

  const activeStep = useMemo<WorkflowStepName>(() => {
    if (!selectedRun) return null;
    if (selectedRun.tasks.some((t) => t.status === "REVIEWING" || t.status === "CHANGES_REQUESTED")) return "reviewer";
    if (selectedRun.tasks.some((t) => t.status === "CODING")) return "coder";
    if (selectedRun.status === "QUEUED" || selectedRun.status === "RUNNING" || selectedRun.status === "STOPPING") return "planner";
    return null;
  }, [selectedRun]);

  const activeProject = useMemo(() => {
    if (selectedProjectName) {
      return selectedProjectName;
    }
    return projects.find((project) => !isPlaceholderProject(project))?.name ?? projects[0]?.name ?? "";
  }, [projects, selectedProjectName]);

  const connectAgent = async (agent: "codex" | "claude") => {
    const instructions = await fetchJson<ConnectionInstructions>(`/api/agents/${agent}/connect`, { method: "POST" });
    setModal(instructions);
    void refresh();
  };

  return (
    <main className="min-h-screen overflow-hidden bg-surface text-on-surface">
      <div className="fixed inset-0 -z-10 bg-[radial-gradient(circle_at_80%_10%,rgba(128,131,255,0.18),transparent_32rem),radial-gradient(circle_at_18%_18%,rgba(255,185,95,0.12),transparent_28rem),radial-gradient(circle_at_52%_84%,rgba(6,182,212,0.10),transparent_34rem)]" />
      <div className="min-h-screen">
        <Sidebar agents={agents} activeView={activeView} onNavigate={setActiveView} />
        <section className="min-w-0 md:ml-[240px]">
          <Header agents={agents} onConnect={connectAgent} onRefresh={() => refresh().then(() => notify("Connection status refreshed.", "success"))} />
          <div className="grid gap-4 px-4 pb-10 pt-24 md:px-6 xl:grid-cols-[minmax(0,1fr)_420px]">
            <section className="min-w-0 space-y-6">
              {toast ? <ToastMessage toast={toast} /> : null}
              {activeView === "chat" ? (
                <ChatView projects={projects} selectedProjectName={activeProject} onProjectChange={setSelectedProjectName} notify={notify} />
              ) : activeView === "dashboard" ? (
                <>
                  <HeroCards onConnect={connectAgent} />
                  <CreateRunCard
                    projects={projects}
                    selectedProjectName={activeProject}
                    onProjectChange={setSelectedProjectName}
                    notify={notify}
                    activeStep={activeStep}
                    onStarted={(runId, mode) => {
                      setSelectedRunId(runId);
                      notify(mode === "manual" ? "Tasks are being planned for manual review." : "Run started.", "success");
                      if (mode === "manual") {
                        setActiveView("tasks");
                      }
                      void refresh();
                    }}
                  />
                  <RecentRunsTable runs={runs} selectedRunId={selectedRunId} onSelect={(runId) => {
                    setSelectedRunId(runId);
                    setActiveView("tasks");
                  }} />
                </>
              ) : (
                <TasksView
                  run={selectedRun}
                  runs={runs}
                  logs={logs}
                  diff={diff}
                  selectedRunId={selectedRunId}
                  onSelectRun={setSelectedRunId}
                  onApprove={async () => {
                    if (!selectedRun) {
                      return;
                    }
                    await fetchJson(`/api/runs/${selectedRun.runId}/approve-tasks`, { method: "POST" });
                    notify("Tasks approved. Codex is starting.", "success");
                    await refresh();
                  }}
                  onStop={async () => {
                    if (!selectedRun) {
                      return;
                    }
                    await fetchJson(`/api/runs/${selectedRun.runId}/stop`, { method: "POST" });
                    notify("Stop requested.", "info");
                    await refresh();
                  }}
                  onRerun={async () => {
                    if (!selectedRun) {
                      return;
                    }
                    await fetchJson(`/api/runs/${selectedRun.runId}/rerun-failed-task`, { method: "POST" });
                    notify("Failed task re-run requested.", "info");
                    await refresh();
                  }}
                />
              )}
            </section>
            {activeView === "dashboard" ? (
              <aside className="space-y-6">
                <ProjectSelector
                  onSaved={async (projectName) => {
                    setSelectedProjectName(projectName);
                    await refresh();
                    notify(`Project ${projectName} is ready.`, "success");
                  }}
                  onProjectSelected={setSelectedProjectName}
                  notify={notify}
                />
                <ConfiguredProjects projects={projects} />
              </aside>
            ) : null}
          </div>
        </section>
      </div>
      {modal ? <ConnectModal instructions={modal} onClose={() => setModal(null)} onRefresh={() => refresh().then(() => notify("Connection status refreshed.", "success"))} /> : null}
    </main>
  );
}

function Sidebar(props: { agents: AgentStatus; activeView: AppView; onNavigate: (view: AppView) => void }) {
  const links = [
    [LayoutDashboard, "Dashboard", "dashboard"],
    [MessageSquare, "Chat", "chat"],
    [Folder, "Projects", "dashboard"],
    [PlayCircle, "Runs", "dashboard"],
    [ListTodo, "Tasks", "tasks"],
    [ScrollText, "Logs", "tasks"],
    [GitCompare, "Diffs", "tasks"],
    [Settings, "Settings", "dashboard"]
  ] as const;

  return (
    <aside className="fixed left-0 top-0 z-50 hidden h-full w-[240px] shrink-0 border-r border-outline-variant/20 bg-surface/60 p-5 shadow-md shadow-primary/5 backdrop-blur-xl md:flex md:flex-col">
      <div className="mb-8 flex items-center gap-3">
        <div className="rounded-lg bg-primary-container p-2 shadow-lg shadow-primary/20">
          <Sparkles className="h-6 w-6" />
        </div>
        <div>
          <h1 className="text-lg font-bold tracking-tight text-primary">AI Manager</h1>
          <p className="text-xs uppercase tracking-[0.18em] text-on-surface-variant">Local orchestration</p>
        </div>
      </div>

      <nav className="space-y-1">
        {links.map(([Icon, label, view]) => (
          <button key={label} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition hover:bg-surface-variant/20 hover:text-on-surface ${props.activeView === view ? "bg-primary/10 text-primary" : "text-on-surface-variant"}`} onClick={() => props.onNavigate(view)}>
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </nav>

      <div className="glass-panel mt-8 rounded-xl p-4">
        <div className="mb-3 flex items-center gap-2 text-sm font-medium">
          <Terminal className="h-4 w-4 text-blue-300" />
          System Status
        </div>
        <StatusLine label="Claude" ok={props.agents.claude.installed} okText="Connected" badText="Not Connected" />
        <StatusLine label="Codex" ok={props.agents.codex.installed} okText="Connected" badText="Not Connected" />
        <StatusLine label="Git" ok={props.agents.git.installed} okText="Ready" badText="Not Ready" />
      </div>

      <div className="mt-4 rounded-xl border border-secondary/20 bg-secondary/10 p-4 text-sm text-secondary">
        <div className="mb-2 flex items-center gap-2 font-medium">
          <ShieldCheck className="h-4 w-4" />
          Safety
        </div>
        AI changes must be reviewed manually.
      </div>

      <div className="mt-auto text-xs text-on-surface-variant">v0.1.0 MVP</div>
    </aside>
  );
}

function Header(props: {
  agents: AgentStatus;
  onConnect: (agent: "codex" | "claude") => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  return (
    <header className="fixed right-0 top-0 z-40 flex h-16 w-full items-center justify-between border-b border-outline-variant/20 bg-surface/60 px-4 backdrop-blur-md md:w-[calc(100%-240px)] md:px-6">
      <div>
        <p className="text-xs uppercase tracking-[0.18em] text-on-surface-variant">Dashboard</p>
        <h2 className="text-lg font-semibold tracking-tight text-on-surface md:text-xl">Claude plans. Codex codes. You approve.</h2>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <AgentButton label="Codex Account" status={props.agents.codex.status} tone="purple" onClick={() => props.onConnect("codex")} />
        <AgentButton label="Claude Account" status={props.agents.claude.status} tone="orange" onClick={() => props.onConnect("claude")} />
        <button className="glass-button" onClick={props.onRefresh}><Moon className="h-4 w-4" /> Theme</button>
      </div>
    </header>
  );
}

function HeroCards(props: { onConnect: (agent: "codex" | "claude") => Promise<void> }) {
  return (
    <section className="grid gap-4 lg:grid-cols-3">
      <AgentConnectCard
        title="Connect Codex Account"
        tone="codex"
        description="Connect your Codex CLI account using your ChatGPT subscription."
        button="Connect Codex"
        onClick={() => props.onConnect("codex")}
      />
      <AgentConnectCard
        title="Connect Claude Account"
        tone="claude"
        description="Connect your Claude Code CLI account using your Claude subscription."
        button="Connect Claude"
        onClick={() => props.onConnect("claude")}
      />
      <GlassCard>
        <h3 className="mb-4 text-base font-semibold">How it works</h3>
        <ol className="space-y-3 text-sm text-on-surface-variant">
          {["Claude analyzes and creates a plan", "Codex implements each task", "Claude reviews the changes", "You approve manually"].map((item, index) => (
            <li key={item} className="flex gap-3">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-blue-500/20 text-xs text-blue-200">{index + 1}</span>
              {item}
            </li>
          ))}
        </ol>
      </GlassCard>
    </section>
  );
}

function AgentConnectCard(props: { title: string; tone: "codex" | "claude"; description: string; button: string; onClick: () => void }) {
  const isCodex = props.tone === "codex";
  return (
    <GlassCard className="relative overflow-hidden">
      <div className={isCodex ? "absolute -right-10 -top-10 h-32 w-32 rounded-full bg-primary/30 blur-3xl" : "absolute -right-10 -top-10 h-32 w-32 rounded-full bg-secondary/25 blur-3xl"} />
      <div className={isCodex ? "mb-5 inline-flex rounded-lg bg-primary-container p-3 shadow-lg shadow-primary/20" : "mb-5 inline-flex rounded-lg bg-secondary-container p-3 shadow-lg shadow-secondary/20"}>
        <Terminal className="h-5 w-5" />
      </div>
      <h3 className="text-base font-semibold">{props.title}</h3>
      <p className="mt-2 min-h-12 text-sm leading-6 text-on-surface-variant">{props.description}</p>
      <button className={isCodex ? "mt-5 w-full rounded-lg bg-primary-container px-4 py-2.5 text-sm font-bold text-on-primary-container shadow-lg shadow-primary/20 transition hover:opacity-90 active:scale-95" : "mt-5 w-full rounded-lg bg-secondary-container px-4 py-2.5 text-sm font-bold text-on-secondary shadow-lg shadow-secondary/20 transition hover:opacity-90 active:scale-95"} onClick={props.onClick}>
        {props.button}
      </button>
    </GlassCard>
  );
}

function ProjectSelector(props: {
  onSaved: (projectName: string) => Promise<void>;
  onProjectSelected: (projectName: string) => void;
  notify: (message: string, tone?: Toast["tone"]) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [checks, setChecks] = useState<Array<{ name: string; ok: boolean; message: string }>>([]);
  const [selectedFolder, setSelectedFolder] = useState("");
  const [selectingFolder, setSelectingFolder] = useState(false);
  const [form, setForm] = useState({
    name: "",
    repoPath: "",
    mainBranch: "main",
    testCommand: "",
    buildCommand: "",
    protectedFiles: defaultProtectedFiles
  });

  useEffect(() => {
    inputRef.current?.setAttribute("webkitdirectory", "");
    inputRef.current?.setAttribute("directory", "");
  }, []);

  const payload = {
    ...form,
    protectedFiles: form.protectedFiles.split("\n").map((line) => line.trim()).filter(Boolean)
  };

  const onFolderPicked = (files: FileList | null) => {
    const first = files?.[0] as (File & { webkitRelativePath?: string }) | undefined;
    if (!first?.webkitRelativePath) {
      return;
    }
    const folderName = first.webkitRelativePath.split("/")[0] ?? "";
    setSelectedFolder(folderName);
    setForm((current) => ({
      ...current,
      name: current.name || folderName.replace(/[^a-zA-Z0-9_-]/g, "-")
    }));
    setAdvancedOpen(true);
  };

  const selectNativeFolder = async () => {
    setSelectingFolder(true);
    try {
      const selected = await fetchJson<{ repoPath: string; folderName: string }>("/api/projects/select-folder", {
        method: "POST"
      });
      const projectName = sanitizeProjectName(selected.folderName);
      const nextForm = {
        ...form,
        repoPath: selected.repoPath,
        name: form.name || projectName
      };
      setSelectedFolder(selected.repoPath);
      setForm(nextForm);
      setAdvancedOpen(true);
      await fetchJson("/api/projects", {
        method: "POST",
        body: JSON.stringify({
          ...nextForm,
          protectedFiles: nextForm.protectedFiles.split("\n").map((line) => line.trim()).filter(Boolean)
        }),
        headers: jsonHeaders
      });
      props.onProjectSelected(nextForm.name);
      await props.onSaved(nextForm.name);
    } catch (error) {
      props.notify(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setSelectingFolder(false);
    }
  };

  return (
    <GlassCard id="projects">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-blue-300">Project setup</p>
          <h3 className="text-lg font-semibold">Select Project</h3>
        </div>
        <Folder className="h-5 w-5 text-blue-300" />
      </div>

      <button
        className="group flex w-full flex-col items-center justify-center rounded-xl border-2 border-dashed border-outline-variant/30 bg-surface-container-lowest/80 px-5 py-8 text-center transition hover:border-primary/50 hover:bg-primary/5"
        type="button"
        onClick={selectNativeFolder}
      >
        <Folder className="mb-3 h-9 w-9 text-blue-300 transition group-hover:scale-110" />
        <span className="font-medium">Select a project folder</span>
        <span className="mt-1 text-sm text-on-surface-variant">
          {selectingFolder ? "Waiting for folder selection..." : "Browse Projects on this machine"}
        </span>
      </button>
      <input ref={inputRef} className="hidden" type="file" multiple onChange={(event) => onFolderPicked(event.target.files)} />

      <button className="mt-3 text-sm text-blue-300 transition hover:text-blue-200" type="button" onClick={() => inputRef.current?.click()}>
        Browser fallback picker
      </button>

      {selectedFolder ? (
        <div className="mt-4 rounded-xl border border-primary/20 bg-primary/10 p-3 text-sm text-primary">
          Selected path: {selectedFolder}
        </div>
      ) : null}
      <div className="mt-4 rounded-xl border border-secondary/20 bg-secondary/10 p-3 text-sm text-secondary">
        Native picker saves the project immediately and switches Create Run to that repo. Browser fallback may only expose folder names, so Advanced repo path remains available.
      </div>

      <form className="mt-5 space-y-3" onSubmit={async (event) => {
        event.preventDefault();
        await fetchJson("/api/projects", { method: "POST", body: JSON.stringify(payload), headers: jsonHeaders });
        props.onProjectSelected(payload.name);
        await props.onSaved(payload.name);
      }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Project name" value={form.name} onChange={(value) => setForm({ ...form, name: value })} placeholder="my-app" />
          <Field label="Main branch" value={form.mainBranch} onChange={(value) => setForm({ ...form, mainBranch: value })} placeholder="main" />
        </div>

        <button className="text-sm text-blue-300 transition hover:text-blue-200" type="button" onClick={() => setAdvancedOpen((open) => !open)}>
          {advancedOpen ? "Hide Advanced" : "Advanced"}
        </button>

        {advancedOpen ? (
          <div className="space-y-3 rounded-xl border border-outline-variant/20 bg-surface-container-lowest/50 p-4">
            <Field label="Repo path" value={form.repoPath} onChange={(value) => setForm({ ...form, repoPath: value })} placeholder="/absolute/path/to/project" />
            <Field label="Test command" value={form.testCommand} onChange={(value) => setForm({ ...form, testCommand: value })} placeholder="npm test" />
            <Field label="Build command" value={form.buildCommand} onChange={(value) => setForm({ ...form, buildCommand: value })} placeholder="npm run build" />
            <label className="block text-sm text-on-surface-variant">
              Protected files
              <textarea className="mt-2 field min-h-24" value={form.protectedFiles} onChange={(event) => setForm({ ...form, protectedFiles: event.target.value })} />
            </label>
          </div>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <button className="glass-button" type="button" onClick={async () => setChecks(await fetchJson("/api/projects/validate", {
            method: "POST",
            body: JSON.stringify(payload),
            headers: jsonHeaders
          }))}>Validate</button>
          <button className="rounded-lg bg-primary-container px-4 py-2.5 text-sm font-bold text-on-primary-container shadow-lg shadow-primary/20 transition hover:opacity-90 active:scale-95" type="submit">Save Project</button>
        </div>

        {checks.length ? (
          <div className="space-y-2 pt-2">
            {checks.map((check) => (
              <div key={check.name} className={`flex gap-2 rounded-xl border p-2 text-sm ${check.ok ? "border-emerald-400/20 bg-emerald-500/10 text-emerald-100" : "border-red-400/20 bg-red-500/10 text-red-100"}`}>
                {check.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />}
                <span><strong>{check.name}:</strong> {check.message}</span>
              </div>
            ))}
          </div>
        ) : null}
      </form>
    </GlassCard>
  );
}

type WorkflowStepName = "planner" | "coder" | "reviewer" | null;

function CreateRunCard(props: {
  projects: Project[];
  selectedProjectName: string;
  onProjectChange: (projectName: string) => void;
  onStarted: (runId: string, mode: "auto" | "manual") => void;
  notify: (message: string, tone?: Toast["tone"]) => void;
  activeStep?: WorkflowStepName;
}) {
  const [requirement, setRequirement] = useState("");
  const [mode, setMode] = useState<"auto" | "manual">("manual");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [maxReviewLoops, setMaxReviewLoops] = useState(3);
  const [runTests, setRunTests] = useState(true);
  const [allowBuild, setAllowBuild] = useState(false);
  const selected = props.selectedProjectName;
  const activeProject = props.projects.find((project) => project.name === selected);
  const selectedIsPlaceholder = activeProject ? isPlaceholderProject(activeProject) : false;

  return (
    <GlassCard id="runs">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
        <form className="space-y-4" onSubmit={async (event) => {
          event.preventDefault();
          if (!activeProject || selectedIsPlaceholder) {
            props.notify("Please select a real git project folder before starting a run.", "error");
            return;
          }
          try {
            const result = await fetchJson<{ runId: string }>("/api/runs", {
              method: "POST",
              body: JSON.stringify({ projectName: selected, requirement, maxReviewLoops, mode }),
              headers: jsonHeaders
            });
            props.onStarted(result.runId, mode);
            setRequirement("");
          } catch (error) {
            props.notify(error instanceof Error ? error.message : String(error), "error");
          }
        }}>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-primary">Orchestrate</p>
            <h3 className="text-2xl font-semibold">Create Run</h3>
          </div>
          <select className="field" value={selected} onChange={(event) => props.onProjectChange(event.target.value)}>
            {!props.projects.length ? <option value="">No projects configured</option> : null}
            {props.projects.map((project) => <option key={project.name} value={project.name}>{project.name}</option>)}
          </select>
          {activeProject ? (
            <div className={selectedIsPlaceholder ? "rounded-xl border border-red-400/20 bg-red-500/10 p-3 text-sm text-red-100" : "rounded-xl border border-primary/20 bg-primary/10 p-3 text-sm text-primary"}>
              <div className="font-semibold">{activeProject.name}</div>
              <div className="mt-1 break-all font-mono text-xs">{activeProject.repoPath}</div>
              {selectedIsPlaceholder ? <div className="mt-2">This is the sample placeholder. Use Select Project to choose a real git repo.</div> : null}
            </div>
          ) : (
            <div className="rounded-xl border border-secondary/20 bg-secondary/10 p-3 text-sm text-secondary">
              Select a project folder before starting a run.
            </div>
          )}
          <label className="block text-sm text-on-surface-variant">
            Requirement
            <textarea className="mt-2 field min-h-28" placeholder="Describe the local code change you want Claude and Codex to work through..." value={requirement} onChange={(event) => setRequirement(event.target.value)} />
          </label>
          <div className="grid gap-2 rounded-xl border border-outline-variant/20 bg-surface-container-lowest/50 p-2 sm:grid-cols-2">
            <button className={mode === "manual" ? "rounded-lg border border-primary/30 bg-primary/15 px-4 py-3 text-left text-sm text-primary" : "rounded-lg border border-white/10 bg-white/5 px-4 py-3 text-left text-sm text-on-surface-variant"} type="button" onClick={() => setMode("manual")}>
              <div className="font-semibold">Manual</div>
              <div className="mt-1 text-xs">Claude creates tasks. You review and approve before Codex starts.</div>
            </button>
            <button className={mode === "auto" ? "rounded-lg border border-primary/30 bg-primary/15 px-4 py-3 text-left text-sm text-primary" : "rounded-lg border border-white/10 bg-white/5 px-4 py-3 text-left text-sm text-on-surface-variant"} type="button" onClick={() => setMode("auto")}>
              <div className="font-semibold">Auto</div>
              <div className="mt-1 text-xs">Claude plans and Codex starts automatically after planning.</div>
            </button>
          </div>
          <div className="flex items-center justify-between text-xs text-on-surface-variant">
            <span>Safety reminder: no auto-push, auto-merge, or deploy.</span>
            <span>{requirement.length} characters</span>
          </div>
          <button className="text-sm text-primary transition hover:text-primary/80" type="button" onClick={() => setAdvancedOpen((open) => !open)}>
            {advancedOpen ? "Hide Advanced Options" : "Advanced Options"}
          </button>
          {advancedOpen ? (
            <div className="grid gap-3 rounded-xl border border-outline-variant/20 bg-surface-container-lowest/50 p-4 md:grid-cols-3">
              <label className="text-sm text-on-surface-variant">Max review loops<input className="field mt-2" min={1} max={10} type="number" value={maxReviewLoops} onChange={(event) => setMaxReviewLoops(Number(event.target.value))} /></label>
              <Toggle label="Run test after each task" checked={runTests} onChange={setRunTests} />
              <Toggle label="Allow build command" checked={allowBuild} onChange={setAllowBuild} />
            </div>
          ) : null}
          <button className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary-container px-5 py-3 font-bold text-on-primary-container shadow-lg shadow-primary/20 transition hover:opacity-90 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50" type="submit" disabled={!selected || !requirement.trim() || selectedIsPlaceholder}>
            <Play className="h-4 w-4" /> {mode === "manual" ? "Create Tasks" : "Start Auto Run"}
          </button>
        </form>

        <div className="rounded-xl border border-outline-variant/20 bg-surface-container-lowest/70 p-5">
          <h4 className="mb-5 text-sm font-semibold text-on-surface">Workflow</h4>
          <WorkflowStep tone="orange" title="Claude Planner" active={props.activeStep === "planner"} />
          <WorkflowConnector />
          <WorkflowStep tone="purple" title="Codex Coder" active={props.activeStep === "coder"} />
          <WorkflowConnector />
          <WorkflowStep tone="orange" title="Claude Reviewer" active={props.activeStep === "reviewer"} />
        </div>
      </div>
    </GlassCard>
  );
}

function RecentRunsTable(props: { runs: Run[]; selectedRunId: string; onSelect: (runId: string) => void }) {
  return (
    <GlassCard id="dashboard">
      <div className="mb-4 flex items-center justify-between">
        <h3 className="text-lg font-semibold">Recent Runs</h3>
        <span className="text-sm text-slate-400">{props.runs.length} total</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-left text-sm">
          <thead className="text-xs uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-3 py-3">Run ID</th>
              <th className="px-3 py-3">Project</th>
              <th className="px-3 py-3">Requirement</th>
              <th className="px-3 py-3">Status</th>
              <th className="px-3 py-3">Branch</th>
              <th className="px-3 py-3">Created At</th>
              <th className="px-3 py-3">Open</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/10">
            {props.runs.map((run) => (
              <tr key={run.runId} className={`transition hover:bg-white/5 ${run.runId === props.selectedRunId ? "bg-white/5" : ""}`}>
                <td className="max-w-40 truncate px-3 py-4 font-mono text-xs text-slate-400">{run.runId}</td>
                <td className="px-3 py-4">{run.projectName}</td>
                <td className="max-w-72 truncate px-3 py-4 text-slate-300">{run.requirementSummary}</td>
                <td className="px-3 py-4"><StatusBadge status={run.status} /></td>
                <td className="max-w-48 truncate px-3 py-4 font-mono text-xs text-slate-400">{run.branchName ?? "pending"}</td>
                <td className="px-3 py-4 text-slate-400">{new Date(run.createdAt).toLocaleString()}</td>
                <td className="px-3 py-4"><button className="glass-button px-3 py-1.5" onClick={() => props.onSelect(run.runId)}>Open</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!props.runs.length ? <EmptyState text="No runs yet. Start one above and live state will appear here." /> : null}
    </GlassCard>
  );
}

function TasksView(props: {
  run: Run | null;
  runs: Run[];
  selectedRunId: string;
  logs: string;
  diff: string;
  onSelectRun: (runId: string) => void;
  onApprove: () => Promise<void>;
  onStop: () => Promise<void>;
  onRerun: () => Promise<void>;
}) {
  return (
    <section className="space-y-6 xl:col-span-2">
      <GlassCard>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-primary">Task review</p>
            <h3 className="text-2xl font-semibold">Tasks, Logs & Diffs</h3>
          </div>
          <select className="field max-w-72" value={props.selectedRunId} onChange={(event) => props.onSelectRun(event.target.value)}>
            {!props.runs.length ? <option value="">No runs yet</option> : null}
            {props.runs.map((run) => <option key={run.runId} value={run.runId}>{run.projectName} - {run.status}</option>)}
          </select>
        </div>
      </GlassCard>
      {props.run ? (
        <RunDetail
          run={props.run}
          logs={props.logs}
          diff={props.diff}
          onApprove={props.onApprove}
          onStop={props.onStop}
          onRerun={props.onRerun}
        />
      ) : (
        <EmptyState text="Create or select a run to review planned tasks." />
      )}
    </section>
  );
}

function RunDetail(props: {
  run: Run;
  logs: string;
  diff: string;
  onApprove: () => Promise<void>;
  onStop: () => Promise<void>;
  onRerun: () => Promise<void>;
}) {
  return (
    <section id="tasks" className="space-y-6">
      <GlassCard>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="mb-2"><StatusBadge status={props.run.status} /></div>
            <h3 className="text-xl font-semibold">{props.run.requirementSummary}</h3>
            <p className="mt-2 max-w-3xl whitespace-pre-wrap text-sm leading-6 text-slate-400">{props.run.requirement}</p>
          </div>
          <div className="flex gap-2">
            {props.run.status === "WAITING_FOR_APPROVAL" ? (
              <button className="rounded-lg bg-primary-container px-4 py-2.5 text-sm font-bold text-on-primary-container shadow-lg shadow-primary/20 transition hover:opacity-90" onClick={props.onApprove}>
                Approve tasks
              </button>
            ) : null}
            <button className="glass-button" onClick={props.onStop}><Octagon className="h-4 w-4" /> Stop Run</button>
            <button className="glass-button" onClick={props.onRerun}><RefreshCcw className="h-4 w-4" /> Re-run Failed Task</button>
          </div>
        </div>
        {props.run.status === "WAITING_FOR_APPROVAL" ? (
          <div className="mt-4 rounded-xl border border-primary/20 bg-primary/10 p-3 text-sm text-primary">
            Manual mode is waiting for your approval. Review the tasks below, then approve to let Codex start.
          </div>
        ) : null}
        <div className="mt-5 grid gap-3 md:grid-cols-2">
          <CopyLine icon={<GitBranch className="h-4 w-4" />} label="Branch" value={props.run.branchName ?? ""} />
          <CopyLine icon={<Clipboard className="h-4 w-4" />} label="Worktree" value={props.run.worktreePath ?? ""} />
        </div>
        {props.run.error ? <div className="mt-4 rounded-2xl border border-red-400/20 bg-red-500/10 p-3 text-sm text-red-100">{props.run.error}</div> : null}
      </GlassCard>

      <TaskBoard tasks={props.run.tasks} />

      <div className="grid gap-6 lg:grid-cols-2">
        <LogPanel title="Live Logs" id="logs" body={props.logs || "No logs yet."} />
        <LogPanel title="Diff Viewer" id="diffs" body={props.diff || "No diff yet."} />
      </div>

      <GlassCard>
        <h3 className="mb-3 text-lg font-semibold">Review Results</h3>
        <div className="space-y-2">
          {props.run.reviewResults.map((review, index) => (
            <div key={`${review.status}-${index}`} className="rounded-2xl border border-white/10 bg-white/5 p-3 text-sm text-slate-300">
              <StatusBadge status={review.status} /> <span className="ml-2">{review.summary}</span>
            </div>
          ))}
          {!props.run.reviewResults.length ? <EmptyState text="Review summaries will appear after Claude reviews task diffs." /> : null}
        </div>
        {props.run.answer ? (
          <>
            <h3 className="mb-3 mt-6 text-lg font-semibold">Claude's Answer</h3>
            <pre className="log-box whitespace-pre-wrap">{props.run.answer}</pre>
          </>
        ) : null}
        <h3 className="mb-3 mt-6 text-lg font-semibold">Final Instructions</h3>
        <pre className="log-box">{props.run.finalInstructions ?? "Run is still in progress."}</pre>
      </GlassCard>
    </section>
  );
}

function TaskBoard(props: { tasks: Task[] }) {
  return (
    <div className="grid gap-3 overflow-x-auto xl:grid-cols-6">
      {taskStatuses.map((status) => (
        <div key={status} className="min-h-56 min-w-56 rounded-2xl border border-white/10 bg-white/5 p-3 shadow-2xl backdrop-blur">
          <div className="mb-3 flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">{status}</h4>
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs">{props.tasks.filter((task) => task.status === status).length}</span>
          </div>
          <div className="space-y-3">
            {props.tasks.filter((task) => task.status === status).map((task) => (
              <article key={task.id} className="rounded-2xl border border-white/10 bg-slate-950/60 p-3 transition hover:border-white/20">
                <strong className="text-sm">{task.id}: {task.title}</strong>
                <p className="mt-2 text-xs leading-5 text-slate-400">{task.description}</p>
                <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-slate-500">
                  {task.acceptanceCriteria.map((item) => <li key={item}>{item}</li>)}
                </ul>
                {task.latestReviewSummary ? <p className="mt-2 rounded-xl bg-orange-500/10 p-2 text-xs text-orange-100">{task.latestReviewSummary}</p> : null}
              </article>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ConfiguredProjects(props: { projects: Project[] }) {
  return (
    <GlassCard>
      <h3 className="mb-4 text-lg font-semibold">Recently Used Projects</h3>
      <div className="space-y-3">
        {props.projects.map((project) => (
          <div key={project.name} className="rounded-2xl border border-white/10 bg-white/5 p-3">
            <div className="font-medium">{project.name}</div>
            <div className="mt-1 truncate text-xs text-slate-400">{project.repoPath}</div>
            <div className="mt-2 text-xs text-slate-500">{project.mainBranch}</div>
            <div className="mt-3 grid gap-2 text-xs text-slate-400 sm:grid-cols-2">
              <span className="rounded-lg bg-slate-950/60 px-2 py-1">Codex: {project.agents?.codex.command ?? "codex"}</span>
              <span className="rounded-lg bg-slate-950/60 px-2 py-1">Claude: {project.agents?.claude.command ?? "claude"}</span>
            </div>
          </div>
        ))}
        {!props.projects.length ? <EmptyState text="No projects configured yet." /> : null}
      </div>
    </GlassCard>
  );
}

function ConnectModal(props: { instructions: ConnectionInstructions; onClose: () => void; onRefresh: () => Promise<void> }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/80 p-4 backdrop-blur">
      <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-slate-900/90 p-6 text-slate-100 shadow-2xl">
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h3 className="text-xl font-semibold">{props.instructions.title}</h3>
            <p className="mt-2 text-sm leading-6 text-slate-400">{props.instructions.message}</p>
            {props.instructions.launched ? (
              <p className="mt-2 rounded-xl border border-emerald-400/20 bg-emerald-500/10 p-2 text-sm text-emerald-100">
                Terminal login flow launched from the UI.
              </p>
            ) : null}
          </div>
          <button className="rounded-full p-2 text-slate-400 transition hover:bg-white/10 hover:text-white" onClick={props.onClose}><X className="h-5 w-5" /></button>
        </div>
        <div className="space-y-2">
          {props.instructions.commands.map((command) => (
            <code key={command} className="block rounded-2xl border border-white/10 bg-slate-950 p-4 font-mono text-sm text-blue-200">{command}</code>
          ))}
        </div>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button className="glass-button" onClick={props.onClose}>Close</button>
          <button className="rounded-2xl bg-gradient-to-r from-blue-500 to-cyan-500 px-4 py-2.5 text-sm font-semibold text-white" onClick={props.onRefresh}>Check connection again</button>
        </div>
      </div>
    </div>
  );
}

function Field(props: { label: string; value: string; onChange: (value: string) => void; placeholder?: string }) {
  return (
    <label className="block text-sm text-slate-300">
      {props.label}
      <input className="field mt-2" placeholder={props.placeholder} value={props.value} onChange={(event) => props.onChange(event.target.value)} />
    </label>
  );
}

function Toggle(props: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-slate-950/50 p-3 text-sm text-slate-300">
      {props.label}
      <input className="h-4 w-4 accent-violet-500" type="checkbox" checked={props.checked} onChange={(event) => props.onChange(event.target.checked)} />
    </label>
  );
}

function CopyLine(props: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="grid grid-cols-[auto_70px_minmax(0,1fr)_auto] items-center gap-2 rounded-2xl border border-white/10 bg-white/5 p-3 text-sm">
      <span className="text-blue-300">{props.icon}</span>
      <span className="text-slate-400">{props.label}</span>
      <code className="truncate rounded-xl bg-slate-950/70 px-2 py-1 font-mono text-xs text-slate-300">{props.value || "Not available yet"}</code>
      <button className="glass-button px-3 py-1.5" disabled={!props.value} onClick={() => navigator.clipboard.writeText(props.value)}>Copy</button>
    </div>
  );
}

function StatusLine(props: { label: string; ok: boolean; okText: string; badText: string }) {
  return (
    <div className="flex items-center justify-between py-1.5 text-sm">
      <span className="text-slate-400">{props.label}</span>
      <span className={`inline-flex items-center gap-1 ${props.ok ? "text-emerald-300" : "text-red-300"}`}>
        {props.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertCircle className="h-3.5 w-3.5" />}
        {props.ok ? props.okText : props.badText}
      </span>
    </div>
  );
}

function AgentButton(props: { label: string; status: "connected" | "not_installed"; tone: "purple" | "orange"; onClick: () => void }) {
  const connected = props.status === "connected";
  return (
    <button className={connected ? "rounded-lg border border-emerald-400/30 bg-emerald-500/15 px-4 py-2.5 text-sm font-bold text-emerald-100 shadow-lg transition hover:opacity-90 active:scale-95" : props.tone === "purple" ? "rounded-lg border border-primary/20 bg-primary-container px-4 py-2.5 text-sm font-bold text-on-primary-container shadow-lg shadow-primary/20 transition hover:opacity-90 active:scale-95" : "rounded-lg border border-secondary/20 bg-secondary-container px-4 py-2.5 text-sm font-bold text-on-secondary shadow-lg shadow-secondary/20 transition hover:opacity-90 active:scale-95"} onClick={props.onClick}>
      {connected ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
      <span>{props.label}</span>
      <span className={connected ? "rounded-full bg-emerald-400/20 px-2 py-0.5 text-[11px] uppercase tracking-wider text-emerald-100" : "rounded-full bg-black/15 px-2 py-0.5 text-[11px] uppercase tracking-wider"}>
        {connected ? "Connected" : "Connect"}
      </span>
    </button>
  );
}

function ChatView(props: {
  projects: Project[];
  selectedProjectName: string;
  onProjectChange: (name: string) => void;
  notify: (message: string, tone?: Toast["tone"]) => void;
}) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string>("");
  const [active, setActive] = useState<Conversation | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [thinking, setThinking] = useState<{ text: string; runId?: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const refreshList = async () => {
    const items = await fetchJson<Conversation[]>("/api/conversations");
    setConversations(items);
    if (!activeId && items[0]) {
      setActiveId(items[0].id);
    }
  };

  useEffect(() => {
    void refreshList().catch((error) => props.notify(error.message, "error"));
  }, []);

  useEffect(() => {
    if (!activeId) {
      setActive(null);
      setThinking(null);
      return;
    }
    let closed = false;
    fetchJson<Conversation>(`/api/conversations/${activeId}`)
      .then((conv) => {
        if (closed) return;
        setActive(conv);
        // If last message is from user, server is still processing → restore indicator after F5
        const last = conv.messages[conv.messages.length - 1];
        if (last && last.role === "user") {
          setThinking({ text: "Claude is still working on your message…" });
        } else {
          setThinking(null);
        }
      })
      .catch((error) => props.notify(error.message, "error"));

    const events = new EventSource(`/api/conversations/${activeId}/events`);
    events.addEventListener("message", (event) => {
      const data = JSON.parse((event as MessageEvent).data) as ConversationMessage;
      if (data.role === "assistant") setThinking(null);
      fetchJson<Conversation>(`/api/conversations/${activeId}`)
        .then((conv) => { if (!closed) setActive(conv); void refreshList(); })
        .catch(() => undefined);
    });
    events.addEventListener("thinking", (event) => {
      const data = JSON.parse((event as MessageEvent).data) as { status: string; text: string; runId?: string };
      if (!closed) setThinking({ text: data.text, runId: data.runId });
    });
    return () => { closed = true; events.close(); };
  }, [activeId]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [active?.messages.length, thinking]);

  const send = async () => {
    if (!draft.trim() || sending) return;
    if (!props.selectedProjectName && !activeId) {
      props.notify("Select a project first.", "error");
      return;
    }
    setSending(true);
    setThinking({ text: "Sending message…" });
    try {
      if (!activeId) {
        const conv = await fetchJson<Conversation>("/api/conversations", {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ projectName: props.selectedProjectName, message: draft.trim() })
        });
        setActiveId(conv.id);
      } else {
        await fetchJson(`/api/conversations/${activeId}/messages`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ message: draft.trim() })
        });
      }
      setDraft("");
      void refreshList();
    } catch (error) {
      props.notify((error as Error).message, "error");
      setThinking(null);
    } finally {
      setSending(false);
    }
  };

  const newChat = () => { setActiveId(""); setActive(null); setDraft(""); };

  return (
    <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="glass-panel flex flex-col rounded-2xl p-3">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-on-surface-variant">Conversations</h3>
          <button className="glass-button px-2 py-1 text-xs" onClick={newChat}>+ New</button>
        </div>
        <div className="space-y-1 overflow-y-auto" style={{ maxHeight: "calc(100vh - 240px)" }}>
          {conversations.map((c) => (
            <button
              key={c.id}
              className={`w-full truncate rounded-lg px-3 py-2 text-left text-sm transition ${activeId === c.id ? "bg-primary/15 text-primary" : "text-on-surface-variant hover:bg-surface-variant/30"}`}
              onClick={() => setActiveId(c.id)}
            >
              <div className="truncate font-medium">{c.title}</div>
              <div className="truncate text-xs text-slate-500">{c.projectName} · {c.messages.length} msg</div>
            </button>
          ))}
          {!conversations.length ? <div className="px-3 py-2 text-xs text-slate-500">No conversations yet.</div> : null}
        </div>
      </aside>

      <div className="glass-panel flex flex-col rounded-2xl" style={{ minHeight: "calc(100vh - 180px)" }}>
        <div className="flex items-center justify-between border-b border-white/5 px-4 py-3">
          <div className="text-sm">
            {active ? (
              <>
                <div className="font-semibold">{active.title}</div>
                <div className="text-xs text-slate-500">Project: {active.projectName}</div>
              </>
            ) : (
              <div className="flex items-center gap-3">
                <span className="text-slate-400">New chat in project:</span>
                <select className="rounded-lg border border-white/10 bg-slate-950/40 px-3 py-1.5 text-sm" value={props.selectedProjectName} onChange={(e) => props.onProjectChange(e.target.value)}>
                  <option value="">Select project</option>
                  {props.projects.filter((p) => !isPlaceholderProject(p)).map((p) => (
                    <option key={p.name} value={p.name}>{p.name}</option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>

        <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4" style={{ maxHeight: "calc(100vh - 320px)" }}>
          {active?.messages.length ? active.messages.map((m) => (
            <ChatBubble
              key={m.id}
              message={m}
              conversationId={active.id}
              notify={props.notify}
              onConfirmed={() => {
                fetchJson<Conversation>(`/api/conversations/${active.id}`).then(setActive).catch(() => undefined);
              }}
            />
          )) : (
            <div className="py-12 text-center text-sm text-slate-500">
              {active ? "Empty conversation." : "Start a new chat by typing below."}
            </div>
          )}
          {thinking ? <ThinkingIndicator text={thinking.text} runId={thinking.runId} /> : null}
        </div>

        <div className="border-t border-white/5 p-3">
          <div className="flex items-end gap-2">
            <textarea
              className="min-h-[56px] flex-1 resize-y rounded-lg border border-white/10 bg-slate-950/40 px-3 py-2 text-sm focus:border-primary focus:outline-none"
              placeholder="Ask a question or describe code changes..."
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button className="glass-button px-4 py-2.5 text-sm font-semibold disabled:opacity-50" disabled={sending || !draft.trim()} onClick={() => void send()}>
              <Send className="h-4 w-4" /> Send
            </button>
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Cmd/Ctrl+Enter to send</div>
        </div>
      </div>
    </div>
  );
}

function ThinkingIndicator(props: { text: string; runId?: string }) {
  return (
    <div className="flex justify-start">
      <div className="max-w-[85%] rounded-2xl bg-slate-900/60 px-4 py-3 text-sm text-slate-100">
        <div className="mb-1 text-[11px] uppercase tracking-wider text-slate-400">
          Claude
          {props.runId ? <span className="ml-2 rounded bg-slate-800/60 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">run: {props.runId.slice(-12)}</span> : null}
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1">
            <span className="h-2 w-2 animate-bounce rounded-full bg-primary" style={{ animationDelay: "0ms" }} />
            <span className="h-2 w-2 animate-bounce rounded-full bg-primary" style={{ animationDelay: "120ms" }} />
            <span className="h-2 w-2 animate-bounce rounded-full bg-primary" style={{ animationDelay: "240ms" }} />
          </div>
          <span className="italic text-slate-400">{props.text}</span>
        </div>
      </div>
    </div>
  );
}

function ChatBubble(props: { message: ConversationMessage; conversationId: string; onConfirmed: () => void; notify: (m: string, t?: Toast["tone"]) => void }) {
  const isUser = props.message.role === "user";
  const [confirming, setConfirming] = useState(false);
  const hasProposal = !isUser && props.message.proposedTasks && props.message.proposedTasks.length > 0;
  const isConfirmed = props.message.proposalConfirmed;

  const confirm = async () => {
    if (confirming) return;
    setConfirming(true);
    try {
      await fetchJson(`/api/conversations/${props.conversationId}/messages/${props.message.id}/confirm`, { method: "POST" });
      props.onConfirmed();
    } catch (error) {
      props.notify((error as Error).message, "error");
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm ${isUser ? "bg-primary/20 text-on-surface" : "bg-slate-900/60 text-slate-100"}`}>
        <div className="mb-1 text-[11px] uppercase tracking-wider text-slate-400">
          {isUser ? "You" : "Claude"}
          {props.message.runId ? <span className="ml-2 rounded bg-slate-800/60 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">run: {props.message.runId.slice(-12)}</span> : null}
        </div>
        {isUser ? (
          <div className="whitespace-pre-wrap break-words">{props.message.content}</div>
        ) : (
          <div className="chat-markdown">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{props.message.content}</ReactMarkdown>
          </div>
        )}
        {hasProposal ? (
          <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
              Proposed tasks ({props.message.proposedTasks!.length})
            </div>
            <ol className="space-y-1.5 text-sm text-slate-200">
              {props.message.proposedTasks!.map((t) => (
                <li key={t.id}>
                  <span className="font-mono text-xs text-amber-200">{t.id}</span>{" "}
                  <span className="font-medium">{t.title}</span>
                  <div className="mt-0.5 text-xs text-slate-400">{t.description}</div>
                </li>
              ))}
            </ol>
            <div className="mt-3 flex items-center gap-2">
              {isConfirmed ? (
                <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-3 py-1.5 text-xs text-emerald-200">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Confirmed — Codex is working on it
                </span>
              ) : (
                <button
                  className="inline-flex items-center gap-2 rounded-lg bg-amber-500/20 px-3 py-1.5 text-sm font-semibold text-amber-100 transition hover:bg-amber-500/30 disabled:opacity-50"
                  disabled={confirming}
                  onClick={() => void confirm()}
                >
                  <Play className="h-3.5 w-3.5" />
                  {confirming ? "Starting..." : "Create tasks for Codex"}
                </button>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function StatusBadge(props: { status: string }) {
  const normalized = props.status.toUpperCase();
  const className = normalized.includes("PLANNING") || normalized.includes("QUEUED")
    ? "border-violet-400/30 bg-violet-500/15 text-violet-100"
    : normalized.includes("CODING") || normalized.includes("RUNNING")
      ? "border-blue-400/30 bg-blue-500/15 text-blue-100"
      : normalized.includes("REVIEWING")
        ? "border-orange-400/30 bg-orange-500/15 text-orange-100"
        : normalized.includes("APPROVED") || normalized.includes("DONE") || normalized.includes("COMPLETED")
          ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-100"
          : normalized.includes("FAILED")
            ? "border-red-400/30 bg-red-500/15 text-red-100"
            : normalized.includes("CHANGES_REQUESTED")
              ? "border-yellow-400/30 bg-yellow-500/15 text-yellow-100"
              : "border-slate-400/30 bg-slate-500/15 text-slate-100";

  return <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-medium ${className}`}>{props.status}</span>;
}

function WorkflowStep(props: { tone: "purple" | "orange"; title: string; active?: boolean }) {
  const dotBase = props.tone === "purple" ? "bg-primary" : "bg-secondary";
  const containerActive = props.active
    ? props.tone === "purple"
      ? "border-primary/50 bg-primary/10 shadow-[0_0_18px_rgba(192,193,255,0.25)]"
      : "border-secondary/50 bg-secondary/10 shadow-[0_0_18px_rgba(255,185,95,0.25)]"
    : "border-outline-variant/20 bg-surface-container";
  return (
    <div className={`relative flex items-center gap-3 rounded-lg border p-3 transition ${containerActive}`}>
      <span className="relative flex h-3 w-3">
        {props.active ? (
          <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${dotBase}`} />
        ) : null}
        <span className={`relative inline-flex h-3 w-3 rounded-full ${dotBase} ${props.active ? "shadow-[0_0_10px_currentColor]" : ""}`} />
      </span>
      <span className={`text-sm ${props.active ? "font-semibold text-on-surface" : ""}`}>{props.title}</span>
      {props.active ? <span className="ml-auto text-[10px] uppercase tracking-wider text-on-surface-variant">running</span> : null}
    </div>
  );
}

function WorkflowConnector() {
  return <div className="ml-4 h-6 w-px bg-gradient-to-b from-white/30 to-transparent" />;
}

function LogPanel(props: { id: string; title: string; body: string }) {
  return (
    <GlassCard id={props.id}>
      <h3 className="mb-3 text-lg font-semibold">{props.title}</h3>
      <pre className="log-box">{props.body}</pre>
    </GlassCard>
  );
}

function ToastMessage(props: { toast: Toast }) {
  const tone = props.toast.tone === "error" ? "border-red-400/20 bg-red-500/10 text-red-100" : props.toast.tone === "success" ? "border-emerald-400/20 bg-emerald-500/10 text-emerald-100" : "border-blue-400/20 bg-blue-500/10 text-blue-100";
  return <div className={`rounded-2xl border p-3 text-sm shadow-2xl backdrop-blur ${tone}`}>{props.toast.message}</div>;
}

function EmptyState(props: { text: string }) {
  return <div className="rounded-2xl border border-white/10 bg-white/5 p-6 text-center text-sm text-slate-400">{props.text}</div>;
}

function GlassCard(props: { children: React.ReactNode; className?: string; id?: string }) {
  return (
    <section id={props.id} className={`glass-panel rounded-xl p-5 ${props.className ?? ""}`}>
      {props.children}
    </section>
  );
}

function sanitizeProjectName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/^-+|-+$/g, "") || "project";
}

function isPlaceholderProject(project: Project): boolean {
  return project.repoPath === "/absolute/path/to/your/project" || project.repoPath.includes("/absolute/path/to/");
}

const jsonHeaders = { "Content-Type": "application/json" };

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(body.error ?? response.statusText);
  }
  return response.json() as Promise<T>;
}

createRoot(document.getElementById("root")!).render(<App />);
