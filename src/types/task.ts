export type PlannedTask = {
  id: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  suggestedTestCommand?: string;
};

export type PlanMode = "answer" | "tasks";

export type PlanOutput = {
  mode: PlanMode;
  answer?: string;
  tasks: PlannedTask[];
  proposedTasks?: PlannedTask[];
};

export type ReviewStatus = "APPROVED" | "CHANGES_REQUESTED";

export type ReviewOutput = {
  status: ReviewStatus;
  summary: string;
  issues: Array<{
    severity: "low" | "medium" | "high" | "critical";
    file?: string;
    comment: string;
  }>;
  instructionsForCodex: string[];
};

export type TaskState =
  | "PENDING"
  | "CODING"
  | "REVIEWING"
  | "CHANGES_REQUESTED"
  | "APPROVED"
  | "FAILED";

export type RunMode = "auto" | "manual";

export type RunStatus =
  | "QUEUED"
  | "RUNNING"
  | "WAITING_FOR_APPROVAL"
  | "STOPPING"
  | "STOPPED"
  | "COMPLETED"
  | "ANSWERED"
  | "FAILED";

export type TaskRunState = PlannedTask & {
  status: TaskState;
  latestReviewSummary?: string;
  latestReview?: ReviewOutput;
  loopCount?: number;
  error?: string;
};

export type RunState = {
  runId: string;
  projectName: string;
  requirement: string;
  requirementSummary: string;
  mode: RunMode;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  branchName?: string;
  worktreePath?: string;
  tasks: TaskRunState[];
  reviewResults: ReviewOutput[];
  finalInstructions?: string;
  answer?: string;
  proposedTasks?: PlannedTask[];
  error?: string;
};
