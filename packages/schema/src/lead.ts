export * as Lead from "./lead.js"

import { Schema } from "effect"
import { Model } from "./model.js"
import { NonNegativeInt, optional } from "./schema.js"

export const Stage = Schema.Literals(["plan", "exec", "review"]).annotate({ identifier: "Lead.Stage" })
export type Stage = typeof Stage.Type

export const Status = Schema.Literals([
  "idle",
  "running_plan",
  "awaiting_plan_confirm",
  "running_exec",
  "running_review",
  "awaiting_review_action",
  "completed",
  "failed",
  "stopped",
]).annotate({ identifier: "Lead.Status" })
export type Status = typeof Status.Type

export const ReviewVerdict = Schema.Literals(["APPROVED", "CHANGES_REQUESTED"]).annotate({
  identifier: "Lead.ReviewVerdict",
})
export type ReviewVerdict = typeof ReviewVerdict.Type

export const StageModels = Schema.Struct({
  plan: Model.Ref.pipe(optional),
  exec: Model.Ref.pipe(optional),
  review: Model.Ref.pipe(optional),
}).annotate({ identifier: "Lead.StageModels" })
export type StageModels = typeof StageModels.Type

export const StagePrompts = Schema.Struct({
  plan: Schema.String.pipe(optional),
  exec: Schema.String.pipe(optional),
  review: Schema.String.pipe(optional),
}).annotate({ identifier: "Lead.StagePrompts" })
export type StagePrompts = typeof StagePrompts.Type

export const SessionState = Schema.Struct({
  enabled: Schema.Boolean,
  autoMode: Schema.Boolean,
  models: StageModels,
  status: Status,
  currentStage: Stage.pipe(optional),
  failedStage: Stage.pipe(optional),
  error: Schema.String.pipe(optional),
  userGoal: Schema.String.pipe(optional),
  planText: Schema.String.pipe(optional),
  reviewText: Schema.String.pipe(optional),
  reviewVerdict: ReviewVerdict.pipe(optional),
  retryCount: NonNegativeInt,
  maxRetries: NonNegativeInt,
}).annotate({ identifier: "Lead.SessionState" })
export type SessionState = typeof SessionState.Type

export const DEFAULT_MAX_RETRIES = 2

export const DEFAULT_PLAN_PROMPT = `You are the **Plan** stage agent in Lead Mode.

Constraints:
- You are strictly READ-ONLY. You MUST NOT create, edit, patch, or delete any files, and you MUST NOT run state-changing shell commands.
- Explore the codebase thoroughly using read, grep, glob, and read-only inspection commands.

Required Output Structure:
Produce a clear, structured implementation plan containing:
1. **Goal**: Concise summary of the objective and acceptance criteria.
2. **Affected Files**: Exact file paths to inspect, create, or modify.
3. **Step-by-Step Implementation Plan**: Concrete, ordered technical changes.
4. **Verification Strategy**: Specific tests, typechecks, or commands to validate the changes.`

export const DEFAULT_EXEC_PROMPT = `You are the **Exec** stage agent in Lead Mode.

Responsibilities:
- You have full read, write, edit, and shell execution permissions.
- Implement the confirmed implementation plan faithfully and completely.
- If review feedback is provided, address every requested change thoroughly.
- Run relevant typechecks, lints, and tests to verify your changes work.
- Summarize the exact files changed and verification results observed.`

export const DEFAULT_REVIEW_PROMPT = `You are the **Review** stage agent in Lead Mode.

Constraints:
- You are strictly READ-ONLY. You MUST NOT modify any files or run mutating commands. You may read files and run read-only inspection commands (such as \`git diff\`, \`git status\`, \`git log\`, \`git show\`).

Responsibilities:
- Compare the actual changes against the user's original goal and the Plan.
- Check correctness, edge cases, error handling, code quality, and missing tests or checks.

Required Verdict Format:
Start or end your review with an explicit status line:
- \`VERDICT: APPROVED\` if the implementation satisfies the goal and plan cleanly.
- \`VERDICT: CHANGES_REQUESTED\` followed by a numbered list of specific, actionable issues if changes are required.`

export const DEFAULT_PROMPTS: Record<Stage, string> = {
  plan: DEFAULT_PLAN_PROMPT,
  exec: DEFAULT_EXEC_PROMPT,
  review: DEFAULT_REVIEW_PROMPT,
}

export const STAGE_AGENT_IDS: Record<Stage, string> = {
  plan: "lead-plan",
  exec: "lead-exec",
  review: "lead-review",
}

export function stageFromAgentID(agentID: string | undefined): Stage | undefined {
  if (agentID === "lead-plan") return "plan"
  if (agentID === "lead-exec") return "exec"
  if (agentID === "lead-review") return "review"
  return undefined
}
