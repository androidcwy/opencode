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
export const FlowPreset = LeadSchema.FlowPreset
export type FlowPreset = LeadSchema.FlowPreset
export const StageRecord = LeadSchema.StageRecord
export type StageRecord = LeadSchema.StageRecord
export const SessionState = LeadSchema.SessionState
export type SessionState = LeadSchema.SessionState

const decodeState = Schema.decodeUnknownOption(LeadSchema.SessionState)
const decodeModelRef = Schema.decodeUnknownOption(Model.Ref)
const decodeFlowPreset = Schema.decodeUnknownOption(LeadSchema.FlowPreset)

export const DEFAULT_FLOW_PRESET: FlowPreset = "standard"

export interface ConfigDefaults {
  readonly models: LeadSchema.StageModels
  readonly prompts: { readonly plan: string; readonly exec: string; readonly review: string }
  readonly maxRetries: number
  readonly autoMode: boolean
  readonly preset: FlowPreset
  readonly verifyCommands: readonly string[]
  readonly allowPlanSubagents: boolean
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
  let preset: FlowPreset = DEFAULT_FLOW_PRESET
  let verifyCommands: readonly string[] = []
  let allowPlanSubagents = true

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
    if (lead.preset !== undefined) preset = lead.preset
    if (lead.verify_commands !== undefined) verifyCommands = lead.verify_commands
    if (lead.allow_plan_subagents !== undefined) allowPlanSubagents = lead.allow_plan_subagents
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
    preset,
    verifyCommands,
    allowPlanSubagents,
  }
}

export function readState(session: Session.Info, entries?: readonly Entry[]): SessionState {
  const defaults = entries
    ? readConfigDefaults(entries)
    : {
        models: {},
        prompts: LeadSchema.DEFAULT_PROMPTS,
        maxRetries: LeadSchema.DEFAULT_MAX_RETRIES,
        autoMode: false,
        preset: DEFAULT_FLOW_PRESET,
        verifyCommands: [],
        allowPlanSubagents: true,
      }
  const stored = Option.getOrUndefined(decodeState(session.metadata?.lead))
  if (stored) {
    return {
      ...stored,
      preset: stored.preset ?? defaults.preset,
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
    preset: defaults.preset,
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
  const preset = record.preset === undefined ? undefined : Option.getOrUndefined(decodeFlowPreset(record.preset))
  return {
    ...base,
    enabled: typeof record.enabled === "boolean" ? record.enabled : base.enabled,
    autoMode: typeof record.autoMode === "boolean" ? record.autoMode : base.autoMode,
    preset: preset ?? base.preset,
    models: {
      ...(plan ?? base.models.plan ? { plan: plan ?? base.models.plan } : {}),
      ...(exec ?? base.models.exec ? { exec: exec ?? base.models.exec } : {}),
      ...(review ?? base.models.review ? { review: review ?? base.models.review } : {}),
    },
  }
}

export function effectivePreset(state: Pick<SessionState, "preset">): FlowPreset {
  return state.preset ?? DEFAULT_FLOW_PRESET
}

export function initialStageForPreset(preset: FlowPreset): Stage {
  return preset === "direct" ? "exec" : "plan"
}

export function initialStatusForPreset(preset: FlowPreset): Status {
  return preset === "direct" ? "running_exec" : "running_plan"
}

export function stageAgentID(stage: Stage): Agent.ID {
  if (stage === "plan") return PLAN_AGENT_ID
  if (stage === "exec") return EXEC_AGENT_ID
  return REVIEW_AGENT_ID
}

export function resolveStageAgent(session: Session.Info): Agent.ID | undefined {
  if (session.agent !== AGENT_ID) return undefined
  const state = Option.getOrUndefined(decodeState(session.metadata?.lead))
  const stage: Stage = state?.currentStage ?? initialStageForPreset(state?.preset ?? DEFAULT_FLOW_PRESET)
  return stageAgentID(stage)
}

export function resolveStageModel(session: Session.Info): Model.Ref | undefined {
  if (session.agent !== AGENT_ID) return undefined
  const state = Option.getOrUndefined(decodeState(session.metadata?.lead))
  const stage: Stage = state?.currentStage ?? initialStageForPreset(state?.preset ?? DEFAULT_FLOW_PRESET)
  return state?.models[stage]
}

/**
 * Parses an explicit review verdict directive (`VERDICT: APPROVED` or `VERDICT: CHANGES_REQUESTED`).
 * Returns `undefined` when no unambiguous verdict is present so callers can request manual confirmation
 * instead of silently treating incomplete or unformatted reviews as approved.
 */
export function parseReviewVerdict(text: string): ReviewVerdict | undefined {
  const matches: ReviewVerdict[] = []
  for (const rawLine of text.split("\n")) {
    const cleaned = rawLine
      .replace(/^[\s>*#-]+/, "")
      .replace(/[`*]/g, "")
      .trim()
    const explicit = /^_?VERDICT\s*:\s*(APPROVED|CHANGES_REQUESTED)_?\b/i.exec(cleaned)
    if (explicit) {
      matches.push(explicit[1].toUpperCase() as ReviewVerdict)
      continue
    }
    const standalone = /^(APPROVED|CHANGES_REQUESTED)$/i.exec(cleaned)
    if (standalone) {
      matches.push(standalone[1].toUpperCase() as ReviewVerdict)
    }
  }
  return matches.at(-1)
}

export function renderPromptTemplate(
  template: string,
  vars: {
    readonly stage: Stage
    readonly goal?: string
    readonly plan?: string
    readonly review?: string
    readonly retryCount?: number
    readonly maxRetries?: number
  },
): string {
  return template
    .replaceAll("{{stage}}", vars.stage)
    .replaceAll("{{goal}}", vars.goal ?? "")
    .replaceAll("{{plan}}", vars.plan ?? "")
    .replaceAll("{{review}}", vars.review ?? "")
    .replaceAll("{{retryCount}}", String(vars.retryCount ?? 0))
    .replaceAll("{{maxRetries}}", String(vars.maxRetries ?? LeadSchema.DEFAULT_MAX_RETRIES))
}

function concisePlanReminder(planText: string | undefined): string | undefined {
  if (!planText) return undefined
  const trimmed = planText.trim()
  if (!trimmed) return undefined
  if (trimmed.length <= 1200) return `## Confirmed Plan\n${trimmed}`
  return `## Confirmed Plan (Excerpt)\n${trimmed.slice(0, 1000)}\n...\n_(Full plan is in the preceding Plan stage message in this conversation.)_`
}

export function buildPlanRetryPrompt(userGoal: string | undefined, feedback?: string): string {
  return [
    "Continue in the **Plan** stage (read-only).",
    userGoal ? `Original user goal:\n${userGoal}` : undefined,
    feedback ? `## Revision Request\n${feedback}` : undefined,
    "Produce the structured implementation plan (Goal, Affected Files, Step-by-Step Implementation Plan, Verification Strategy).",
  ]
    .filter(Boolean)
    .join("\n\n")
}

export function buildExecPrompt(userGoal: string | undefined, planText: string | undefined): string {
  return [
    "Lead Mode has transitioned to the **Exec** stage.",
    "Execute the confirmed plan from this session faithfully, edit the necessary files, and run relevant verification checks.",
    concisePlanReminder(planText) ?? (userGoal ? `## Original User Request\n${userGoal}` : undefined),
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
    "Address every issue raised in the Review feedback and re-run verification checks.",
    input.reviewText ? `## Review Feedback (CHANGES_REQUESTED)\n${input.reviewText}` : undefined,
    input.feedback ? `## Additional User Feedback\n${input.feedback}` : undefined,
    !input.reviewText && !input.feedback ? concisePlanReminder(input.planText) : undefined,
  ]
    .filter(Boolean)
    .join("\n\n")
}

export function buildReviewPrompt(input: {
  readonly userGoal?: string
  readonly planText?: string
  readonly execSummary?: string
}): string {
  const excerpt = input.execSummary?.trim()
  const compactExec =
    excerpt && excerpt.length <= 600
      ? `## Exec Summary\n${excerpt}`
      : excerpt
        ? `## Exec Summary (Excerpt)\n${excerpt.slice(0, 500)}...`
        : undefined
  return [
    "Lead Mode has transitioned to the **Review** stage (read-only).",
    "Inspect the repository changes (`git diff`, `git status`, modified files) and any allowed verification checks against the user goal and plan in this session.",
    "End with an explicit status line: `VERDICT: APPROVED` or `VERDICT: CHANGES_REQUESTED` with a numbered issue list.",
    compactExec,
  ]
    .filter(Boolean)
    .join("\n\n")
}

export function buildResumePrompt(stage: Stage, feedback?: string): string {
  const label = stage === "plan" ? "Plan (read-only)" : stage === "exec" ? "Exec" : "Review (read-only)"
  return [
    `Resuming Lead Mode in the **${label}** stage from where it was stopped.`,
    feedback ? `## Additional Guidance\n${feedback}` : undefined,
  ]
    .filter(Boolean)
    .join("\n\n")
}

export function readLatestConfigDefaults(entries: readonly Entry[]) {
  return Config.latest(entries, "lead")
}
