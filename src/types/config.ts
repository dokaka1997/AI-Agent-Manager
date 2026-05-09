export type ProjectConfig = {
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

export type ProjectsConfig = {
  projects: Record<string, ProjectConfig>;
};
