export * as LeadPlugin from "./lead.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Agent as AgentSchema } from "@opencode/schema/agent"
import type { Permission } from "@opencode/schema/permission"
import { Effect, Stream } from "effect"
import { Config } from "../config.js"
import { Lead } from "../lead.js"
import { Session } from "../session.js"

const READ_ONLY_SHELL_ALLOWLIST = [
  "ls",
  "ls *",
  "pwd",
  "pwd *",
  "cat *",
  "head *",
  "tail *",
  "sed -n *",
  "stat *",
  "find *",
  "rg *",
  "grep *",
  "wc *",
  "tree *",
  "git status",
  "git status *",
  "git diff",
  "git diff *",
  "git log",
  "git log *",
  "git show *",
  "git branch",
  "git branch *",
  "git rev-parse *",
  "git ls-files",
  "git ls-files *",
]

const DEFAULT_REVIEW_VERIFY_ALLOWLIST = [
  "bun run check",
  "bun typecheck",
  "bun run typecheck",
]

const READ_ONLY_SHELL_DENY_PATTERNS = [
  "find *-delete*",
  "find *-exec*",
  "find *-execdir*",
  "find *-ok*",
]

function buildReadOnlyPermissions(options: {
  readonly allowExploreSubagent?: boolean
  readonly extraShellAllowlist?: readonly string[]
}): Permission.Ruleset {
  return [
    { action: "edit", resource: "*", effect: "deny" },
    { action: "subagent", resource: "*", effect: "deny" },
    ...(options.allowExploreSubagent ? [{ action: "subagent", resource: "explore", effect: "allow" as const }] : []),
    { action: "shell", resource: "*", effect: "deny" },
    ...READ_ONLY_SHELL_ALLOWLIST.map((resource) => ({
      action: "shell",
      resource,
      effect: "allow" as const,
    })),
    ...(options.extraShellAllowlist ?? []).map((resource) => ({
      action: "shell",
      resource,
      effect: "allow" as const,
    })),
    ...READ_ONLY_SHELL_DENY_PATTERNS.map((resource) => ({
      action: "shell",
      resource,
      effect: "deny" as const,
    })),
  ]
}

export const Plugin = define({
  id: "opencode.lead",
  effect: Effect.fn(function* (ctx) {
    const config = yield* Config.Service
    const sessions = yield* Session.Service
    const state = { defaults: Lead.readConfigDefaults(yield* config.entries()) }

    yield* ctx.agent.transform((editor) => {
      editor.update(Lead.AGENT_ID, (item) => {
        item.name = AgentSchema.Name.make("Lead")
        item.description =
          "Orchestrates Plan (read-only) → Exec (full access) → Review (read-only) across configured stage models."
        item.mode = "primary"
        item.permissions.push({ action: "question", resource: "*", effect: "allow" })
      })

      editor.update(Lead.PLAN_AGENT_ID, (item) => {
        item.name = AgentSchema.Name.make("Lead · Plan")
        item.description = "Read-only planning stage for Lead mode."
        item.mode = "primary"
        item.hidden = true
        item.system = Lead.renderPromptTemplate(state.defaults.prompts.plan, {
          stage: "plan",
          maxRetries: state.defaults.maxRetries,
        })
        item.model = state.defaults.models.plan
        item.permissions.push(
          { action: "question", resource: "*", effect: "allow" },
          ...buildReadOnlyPermissions({ allowExploreSubagent: state.defaults.allowPlanSubagents }),
        )
      })

      editor.update(Lead.EXEC_AGENT_ID, (item) => {
        item.name = AgentSchema.Name.make("Lead · Exec")
        item.description = "Full-access implementation stage for Lead mode."
        item.mode = "primary"
        item.hidden = true
        item.system = Lead.renderPromptTemplate(state.defaults.prompts.exec, {
          stage: "exec",
          maxRetries: state.defaults.maxRetries,
        })
        item.model = state.defaults.models.exec
        item.permissions.push({ action: "question", resource: "*", effect: "allow" })
      })

      editor.update(Lead.REVIEW_AGENT_ID, (item) => {
        item.name = AgentSchema.Name.make("Lead · Review")
        item.description = "Read-only code review stage for Lead mode."
        item.mode = "primary"
        item.hidden = true
        item.system = Lead.renderPromptTemplate(state.defaults.prompts.review, {
          stage: "review",
          maxRetries: state.defaults.maxRetries,
        })
        item.model = state.defaults.models.review
        item.permissions.push(
          { action: "question", resource: "*", effect: "deny" },
          ...buildReadOnlyPermissions({
            extraShellAllowlist: [...DEFAULT_REVIEW_VERIFY_ALLOWLIST, ...state.defaults.verifyCommands],
          }),
        )
      })
    })

    yield* ctx.event.subscribe({ types: ["config.updated"] }).pipe(
      Stream.runForEach(() =>
        Effect.gen(function* () {
          state.defaults = Lead.readConfigDefaults(yield* config.entries())
          yield* ctx.agent.reload()
        }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )

    yield* ctx.session.hook("prompt", (event) =>
      Effect.gen(function* () {
        const session = yield* sessions.get(event.sessionID).pipe(Effect.orElseSucceed(() => undefined))
        if (!session || session.agent !== Lead.AGENT_ID) return
        const entries = yield* config.entries()
        const current = Lead.mergeIncomingMetadata(Lead.readState(session, entries), event.metadata)
        const preset = Lead.effectivePreset(current)
        const now = Date.now()
        const next: Lead.SessionState = (() => {
          if (current.status === "awaiting_plan_confirm") {
            return {
              ...current,
              enabled: true,
              status: "running_plan",
              currentStage: "plan",
              failedStage: undefined,
              error: undefined,
              stageStartedAt: now,
              userGoal: current.userGoal
                ? `${current.userGoal}\n\n[Plan Revision Request]: ${event.prompt.text}`
                : event.prompt.text,
            }
          }
          if (current.status === "awaiting_review_action") {
            return {
              ...current,
              enabled: true,
              status: "running_exec",
              currentStage: "exec",
              retryCount: current.retryCount + 1,
              failedStage: undefined,
              error: undefined,
              stageStartedAt: now,
            }
          }
          if (current.status === "stopped") {
            const resumeStage = current.currentStage ?? Lead.initialStageForPreset(preset)
            const resumeStatus: Lead.Status =
              resumeStage === "plan" ? "running_plan" : resumeStage === "exec" ? "running_exec" : "running_review"
            return {
              ...current,
              enabled: true,
              status: resumeStatus,
              currentStage: resumeStage,
              failedStage: undefined,
              error: undefined,
              stageStartedAt: now,
            }
          }
          if (
            current.status === "running_plan" ||
            current.status === "running_exec" ||
            current.status === "running_review"
          ) {
            return {
              ...current,
              enabled: true,
            }
          }
          const initialStage = Lead.initialStageForPreset(preset)
          return {
            ...current,
            enabled: true,
            preset,
            status: Lead.initialStatusForPreset(preset),
            currentStage: initialStage,
            failedStage: undefined,
            error: undefined,
            userGoal: event.prompt.text,
            planText: undefined,
            previousPlanText: undefined,
            planVersion: undefined,
            reviewText: undefined,
            reviewVerdict: undefined,
            retryCount: 0,
            stageStartedAt: now,
            stageHistory: [],
            stageMessageIDs: undefined,
            skippedStages: preset === "direct" ? ["plan"] : undefined,
          }
        })()
        yield* sessions
          .setMetadata({
            sessionID: event.sessionID,
            metadata: { ...(session.metadata ?? {}), lead: next },
          })
          .pipe(Effect.ignore)
      }),
    )
  }),
})
