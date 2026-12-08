export * as Lead from "./lead.js"

import { Option, Schema } from "effect"
import { Lead as LeadSchema } from "@opencode/schema/lead"
import type { Entry } from "@opencode/schema/config"
import type { Session } from "@opencode/schema/session"
import { Agent } from "./agent.js"
import { Config } from "./config.js"
import { Model } from "./model.js"
import { Provider } from "./provider.js"

export const AGENT_ID = Agent.ID.make("lead")
export const PLAN_AGENT_ID = Agent.ID.make("lead-plan")
export const EXEC_AGENT_ID = Agent.ID.make("lead-exec")
export const REVIEW_AGENT_ID = Agent.ID.make("lead-review")

export const Stage = LeadSchema.Stage
export type Stage = LeadSchema.Stage
export const Status = LeadSchema.Status
export type Status = LeadSchema.Status
export const ReviewVerdict = LeadSchema.ReviewVerdict
export type ReviewVerdict = LeadSchema.ReviewVerdict
export const SessionState = LeadSchema.SessionState
export type SessionState = LeadSchema.SessionState

const decodeState = Schema.decodeUnknownOption(LeadSchema.SessionState)
const decodeModelRef = Schema.decodeUnknownOption(Model.Ref)

export interface ConfigDefaults {
  readonly models: LeadSchema.StageModels
  readonly prompts: LeadSchema.StagePrompts
  readonly maxRetries: number
  readonly autoMode: boolean
}

function toModelRef(selection: { providerID: Provider.ID; model: Model.ID; variant?: Model.VariantID } | undefined) {
  if (!selection) return undefined
  return Model.Ref.make({
    providerID: selection.providerID,
    id: selection.model,
    ...(selection.variant ? { variant: selection.variant } : {}),
  })
}

export function readConfigDefaults(entries: readonly Entry[]): ConfigDefaults {
  let planModel: Model.Ref | undefined
  let execModel: Model.Ref | undefined
  let reviewModel: Model.Ref | undefined
  let planPrompt: string | undefined
  let execPrompt: string | undefined
  let reviewPrompt: string | undefined
  let maxRetries = LeadSchema.DEFAULT_MAX_RETRIES
  let autoMode = false

  for (const entry of entries) {
    if (entry.type !== "document" || !entry.info.lead) continue
    const lead = entry.info.lead
    if (lead.models?.plan) planModel = toModelRef(lead.models.plan)
    if (lead.models?.exec) execModel = toModelRef(lead.models.exec)
    if (lead.models?.review) reviewModel = toModelRef(lead.models.review)
    if (lead.prompts?.plan !== undefined) planPrompt = lead.prompts.plan
    if (lead.prompts?.exec !== undefined) execPrompt = lead.prompts.exec
    if (lead.prompts?.review !== undefined) reviewPrompt = lead.prompts.review
    if (lead.max_retries !== undefined) maxRetries = lead.max_retries
    if (lead.auto_mode !== undefined) autoMode = lead.auto_mode
  }

  return {
    models: {
      ...(planModel ? { plan: planModel } : {}),
      ...(execModel ? { exec: execModel } : {}),
      ...(reviewModel ? { review: reviewModel } : {}),
    },
    prompts: {
      plan: planPrompt?.trim() || LeadSchema.DEFAULT_PLAN_PROMPT,
      exec: execPrompt?.trim() || LeadSchema.DEFAULT_EXEC_PROMPT,
      review: reviewPrompt?.trim() || LeadSchema.DEFAULT_REVIEW_PROMPT,
    },
    maxRetries,
    autoMode,
  }
}

export function readState(session: Session.Info, entries?: readonly Entry[]): SessionState {
  const defaults = entries
    ? readConfigDefaults(entries)
    : { models: {}, prompts: LeadSchema.DEFAULT_PROMPTS, maxRetries: LeadSchema.DEFAULT_MAX_RETRIES, autoMode: false }
  const stored = Option.getOrUndefined(decodeState(session.metadata?.lead))
  if (stored) {
    return {
      ...stored,
      models: {
        plan: stored.models.plan ?? defaults.models.plan,
        exec: stored.models.exec ?? defaults.models.exec,
        review: stored.models.review ?? defaults.models.review,
      },
      maxRetries: stored.maxRetries ?? defaults.maxRetries,
    }
  }
  return {
    enabled: session.agent === AGENT_ID,
    autoMode: defaults.autoMode,
    models: defaults.models,
    status: "idle",
    retryCount: 0,
    maxRetries: defaults.maxRetries,
  }
}

export function mergeIncomingMetadata(
  base: SessionState,
  metadata: Record<string, unknown> | undefined,
): SessionState {
  const incoming = metadata?.lead
  if (typeof incoming !== "object" || incoming === null || Array.isArray(incoming)) return base
  const record = incoming as Record<string, unknown>
  const modelsRecord =
    typeof record.models === "object" && record.models !== null && !Array.isArray(record.models)
      ? (record.models as Record<string, unknown>)
      : undefined
  const parseRef = (value: unknown) => (value === undefined ? undefined : Option.getOrUndefined(decodeModelRef(value)))
  const plan = parseRef(modelsRecord?.plan)
  const exec = parseRef(modelsRecord?.exec)
  const review = parseRef(modelsRecord?.review)
  return {
    ...base,
    enabled: typeof record.enabled === "boolean" ? record.enabled : base.enabled,
    autoMode: typeof record.autoMode === "boolean" ? record.autoMode : base.autoMode,
    models: {
      ...(plan ?? base.models.plan ? { plan: plan ?? base.models.plan } : {}),
      ...(exec ?? base.models.exec ? { exec: exec ?? base.models.exec } : {}),
      ...(review ?? base.models.review ? { review: review ?? base.models.review } : {}),
    },
  }
}

export function stageAgentID(stage: Stage): Agent.ID {
  if (stage === "plan") return PLAN_AGENT_ID
  if (stage === "exec") return EXEC_AGENT_ID
  return REVIEW_AGENT_ID
}

export function resolveStageAgent(session: Session.Info): Agent.ID | undefined {
  if (session.agent !== AGENT_ID) return undefined
  const state = Option.getOrUndefined(decodeState(session.metadata?.lead))
  const stage: Stage = state?.currentStage ?? "plan"
  return stageAgentID(stage)
}

export function resolveStageModel(session: Session.Info): Model.Ref | undefined {
  if (session.agent !== AGENT_ID) return undefined
  const state = Option.getOrUndefined(decodeState(session.metadata?.lead))
  const stage: Stage = state?.currentStage ?? "plan"
  return state?.models[stage]
}

export function parseReviewVerdict(text: string): ReviewVerdict {
  const normalized = text.toUpperCase()
  const verdictLines = normalized
    .split("\n")
    .filter((line) => line.includes("CHANGES_REQUESTED") || line.includes("APPROVED"))
  const lastLine = verdictLines.at(-1)
  if (lastLine?.includes("CHANGES_REQUESTED")) return "CHANGES_REQUESTED"
  if (lastLine?.includes("APPROVED")) return "APPROVED"
  if (normalized.includes("CHANGES_REQUESTED")) return "CHANGES_REQUESTED"
  return "APPROVED"
}

export function buildPlanRetryPrompt(userGoal: string | undefined): string {
  return [
    "Continue in the **Plan** stage (read-only).",
    userGoal ? `Original user goal:\n${userGoal}` : undefined,
    "Produce the structured implementation plan (Goal, Affected Files, Step-by-Step Implementation Plan, Verification Strategy).",
  ]
    .filter(Boolean)
    .join("\n\n")
}

export function buildExecPrompt(userGoal: string | undefined, planText: string | undefined): string {
  return [
    "Lead Mode has transitioned to the **Exec** stage.",
    "The implementation plan has been confirmed. Execute the plan faithfully, edit the necessary files, and run relevant verification checks.",
    userGoal ? `## Original User Request\n${userGoal}` : undefined,
    planText ? `## Confirmed Plan\n${planText}` : undefined,
  ]
    .filter(Boolean)
    .join("\n\n")
}

export function buildExecRetryPrompt(input: {
  readonly userGoal?: string
  readonly planText?: string
  readonly reviewText?: string
  readonly feedback?: string
  readonly retryCount: number
  readonly maxRetries: number
}): string {
  return [
    `Lead Mode has sent the implementation back to the **Exec** stage for fixes (attempt ${input.retryCount}/${input.maxRetries}).`,
    "Address every issue raised in the Review report and re-run verification checks.",
    input.userGoal ? `## Original User Request\n${input.userGoal}` : undefined,
    input.planText ? `## Confirmed Plan\n${input.planText}` : undefined,
    input.reviewText ? `## Review Feedback (CHANGES_REQUESTED)\n${input.reviewText}` : undefined,
    input.feedback ? `## Additional User Feedback\n${input.feedback}` : undefined,
  ]
    .filter(Boolean)
    .join("\n\n")
}

export function buildReviewPrompt(input: {
  readonly userGoal?: string
  readonly planText?: string
  readonly execSummary?: string
}): string {
  return [
    "Lead Mode has transitioned to the **Review** stage (read-only).",
    "Inspect the repository changes (`git diff`, `git status`, modified files) against the Original User Request and Confirmed Plan.",
    "Output a clear verdict (`VERDICT: APPROVED` or `VERDICT: CHANGES_REQUESTED` with a numbered issue list).",
    input.userGoal ? `## Original User Request\n${input.userGoal}` : undefined,
    input.planText ? `## Confirmed Plan\n${input.planText}` : undefined,
    input.execSummary ? `## Exec Summary\n${input.execSummary}` : undefined,
  ]
    .filter(Boolean)
    .join("\n\n")
}

export function readLatestConfigDefaults(entries: readonly Entry[]) {
  return Config.latest(entries, "lead")
}
