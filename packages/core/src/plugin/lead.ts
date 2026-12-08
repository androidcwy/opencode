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
]

const READ_ONLY_PERMISSIONS: Permission.Ruleset = [
  { action: "edit", resource: "*", effect: "deny" },
  { action: "subagent", resource: "*", effect: "deny" },
  { action: "shell", resource: "*", effect: "deny" },
  ...READ_ONLY_SHELL_ALLOWLIST.map((resource) => ({
    action: "shell",
    resource,
    effect: "allow" as const,
  })),
]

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
          "Orchestrates Plan (read-only) → Exec (full access) → Review (read-only) across configured OmniRoute models."
        item.mode = "primary"
        item.permissions.push({ action: "question", resource: "*", effect: "allow" })
      })

      editor.update(Lead.PLAN_AGENT_ID, (item) => {
        item.name = AgentSchema.Name.make("Lead · Plan")
        item.description = "Read-only planning stage for Lead mode."
        item.mode = "primary"
        item.hidden = true
        item.system = state.defaults.prompts.plan
        item.model = state.defaults.models.plan
        item.permissions.push({ action: "question", resource: "*", effect: "allow" }, ...READ_ONLY_PERMISSIONS)
      })

      editor.update(Lead.EXEC_AGENT_ID, (item) => {
        item.name = AgentSchema.Name.make("Lead · Exec")
        item.description = "Full-access implementation stage for Lead mode."
        item.mode = "primary"
        item.hidden = true
        item.system = state.defaults.prompts.exec
        item.model = state.defaults.models.exec
        item.permissions.push({ action: "question", resource: "*", effect: "allow" })
      })

      editor.update(Lead.REVIEW_AGENT_ID, (item) => {
        item.name = AgentSchema.Name.make("Lead · Review")
        item.description = "Read-only code review stage for Lead mode."
        item.mode = "primary"
        item.hidden = true
        item.system = state.defaults.prompts.review
        item.model = state.defaults.models.review
        item.permissions.push({ action: "question", resource: "*", effect: "deny" }, ...READ_ONLY_PERMISSIONS)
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
        const next: Lead.SessionState =
          current.status === "awaiting_plan_confirm"
            ? {
                ...current,
                enabled: true,
                status: "running_plan",
                currentStage: "plan",
                failedStage: undefined,
                error: undefined,
                userGoal: current.userGoal
                  ? `${current.userGoal}\n\n[Plan Revision Request]: ${event.prompt.text}`
                  : event.prompt.text,
              }
            : current.status === "running_plan" ||
                current.status === "running_exec" ||
                current.status === "running_review"
              ? {
                  ...current,
                  enabled: true,
                }
              : {
                  ...current,
                  enabled: true,
                  status: "running_plan",
                  currentStage: "plan",
                  failedStage: undefined,
                  error: undefined,
                  userGoal: event.prompt.text,
                  planText: undefined,
                  reviewText: undefined,
                  reviewVerdict: undefined,
                  retryCount: 0,
                }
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
