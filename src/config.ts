import fs from "fs-extra";
import yaml from "js-yaml";
import { z } from "zod";
import type { ProjectConfig, ProjectsConfig } from "./types/config.js";
import { defaultProtectedFiles } from "./utils/safety.js";

const projectSchema = z.object({
  repoPath: z.string().min(1),
  mainBranch: z.string().min(1),
  testCommand: z.string().optional(),
  buildCommand: z.string().optional(),
  protectedFiles: z.array(z.string()).optional(),
  agents: z.object({
    codex: z.object({
      command: z.string().min(1)
    }),
    claude: z.object({
      command: z.string().min(1)
    })
  }).optional()
});

const configSchema = z.object({
  projects: z.record(projectSchema)
});

export async function loadProjectsConfig(configPath = "config/projects.yaml"): Promise<ProjectsConfig> {
  await fs.ensureFile(configPath);
  const raw = await fs.readFile(configPath, "utf8");
  const parsed = yaml.load(raw || "projects: {}");
  const config = configSchema.parse(parsed);
  return {
    projects: Object.fromEntries(
      Object.entries(config.projects).map(([name, project]) => [name, normalizeProjectConfig(project)])
    )
  };
}

export async function saveProjectConfig(
  name: string,
  project: ProjectConfig,
  configPath = "config/projects.yaml"
): Promise<ProjectsConfig> {
  const config = await loadProjectsConfig(configPath);
  config.projects[name] = normalizeProjectConfig(project);
  await fs.ensureFile(configPath);
  await fs.writeFile(configPath, yaml.dump(config, { lineWidth: 120 }), "utf8");
  return config;
}

function normalizeProjectConfig(project: ProjectConfig): ProjectConfig {
  return {
    ...project,
    protectedFiles: defaultProtectedFiles(project.protectedFiles),
    agents: {
      codex: {
        command: project.agents?.codex.command || "codex"
      },
      claude: {
        command: project.agents?.claude.command || "claude"
      }
    }
  };
}
