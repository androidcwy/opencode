export * as LeadOrchestrator from "./orchestrator.js"

import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Context, Effect, Layer, Stream } from "effect"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import { Bus } from "../bus.js"
import { Config } from "../config.js"
import { Lead } from "../lead.js"
import { LocationServiceMap } from "../location-service-map.js"
import { Session as SessionService } from "../session.js"
import { SessionEvent } from "../session/event.js"
import { SessionMessage } from "../session/message.js"
import { SessionStore } from "../session/store.js"

export type ActionInput =
  | { readonly type: "confirm_plan" }
  | { readonly type: "send_back_exec"; readonly feedback?: string }
  | { readonly type: "retry_stage"; readonly model?: Model.Ref }
  | { readonly type: "stop" }
  | {
      readonly type: "update_state"
      readonly autoMode?: boolean
      readonly models?: {
        readonly plan?: Model.Ref | null
        readonly exec?: Model.Ref | null
        readonly review?: Model.Ref | null
      }
      readonly enable?: boolean
    }

export interface Interface {
  readonly action: (sessionID: Session.ID, input: ActionInput) => Effect.Effect<Lead.SessionState, Error>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/LeadOrchestrator") {}

function assistantText(message: SessionMessage.Assistant | undefined): string {
  if (!message) return ""
  return message.content
    .filter((part): part is Extract<SessionMessage.AssistantContent, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n\n")
    .trim()
}

function formatExecutionError(error: typeof SessionEvent.Execution.Failed.Type["data"]["error"]): string {
  if ("message" in error && typeof error.message === "string" && error.message.length > 0) return error.message
  return error.type
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const sessions = yield* SessionService.Service
    const store = yield* SessionStore.Service
    const locations = yield* LocationServiceMap.Service

    const configEntriesFor = (session: Session.Info) =>
      Effect.gen(function* () {
        const config = yield* Config.Service
        return yield* config.entries()
      }).pipe(
        Effect.provide(locations.get(session.location)),
        Effect.orElseSucceed(() => []),
      )

    const saveState = Effect.fn("LeadOrchestrator.saveState")(function* (
      session: Session.Info,
      state: Lead.SessionState,
    ) {
      yield* sessions.setMetadata({
        sessionID: session.id,
        metadata: { ...(session.metadata ?? {}), lead: state },
      })
      return state
    })

    const startExec = Effect.fn("LeadOrchestrator.startExec")(function* (
      session: Session.Info,
      state: Lead.SessionState,
      promptText: string,
      description: string,
      stageMetadata?: Record<string, unknown>,
    ) {
      yield* saveState(session, state)
      yield* sessions.synthetic({
        sessionID: session.id,
        text: promptText,
        description,
        metadata: { source: "lead", stage: "exec", ...stageMetadata },
      })
      return state
    })

    const startReview = Effect.fn("LeadOrchestrator.startReview")(function* (
      session: Session.Info,
      state: Lead.SessionState,
      execSummary?: string,
    ) {
      yield* saveState(session, state)
      yield* sessions.synthetic({
        sessionID: session.id,
        text: Lead.buildReviewPrompt({
          userGoal: state.userGoal,
          planText: state.planText,
          execSummary,
        }),
        description: "Lead: Starting Review stage",
        metadata: { source: "lead", stage: "review" },
      })
      return state
    })

    const handleSucceeded = Effect.fn("LeadOrchestrator.handleSucceeded")(function* (sessionID: Session.ID) {
      const session = yield* store.get(sessionID)
      if (!session || session.agent !== Lead.AGENT_ID) return
      const entries = yield* configEntriesFor(session)
      const state = Lead.readState(session, entries)
      if (state.status !== "running_plan" && state.status !== "running_exec" && state.status !== "running_review") return

      const last = yield* store.lastAssistantAfter({ sessionID }).pipe(Effect.orElseSucceed(() => undefined))
      const text = assistantText(last)

      if (state.status === "running_plan") {
        if (last?.agent !== Lead.PLAN_AGENT_ID) return
        const planText = text || state.planText
        if (state.autoMode) {
          const next: Lead.SessionState = {
            ...state,
            status: "running_exec",
            currentStage: "exec",
            planText,
            failedStage: undefined,
            error: undefined,
          }
          yield* startExec(
            session,
            next,
            Lead.buildExecPrompt(state.userGoal, planText),
            "Lead: Starting Exec stage",
          )
          return
        }
        yield* saveState(session, {
          ...state,
          status: "awaiting_plan_confirm",
          currentStage: "plan",
          planText,
          failedStage: undefined,
          error: undefined,
        })
        return
      }

      if (state.status === "running_exec") {
        if (last?.agent !== Lead.EXEC_AGENT_ID) return
        const next: Lead.SessionState = {
          ...state,
          status: "running_review",
          currentStage: "review",
          failedStage: undefined,
          error: undefined,
        }
        yield* startReview(session, next, text)
        return
      }

      if (state.status === "running_review") {
        if (last?.agent !== Lead.REVIEW_AGENT_ID) return
        const verdict = Lead.parseReviewVerdict(text)
        const reviewText = text
        if (verdict === "CHANGES_REQUESTED") {
          if (state.autoMode && state.retryCount < state.maxRetries) {
            const retryCount = state.retryCount + 1
            const next: Lead.SessionState = {
              ...state,
              status: "running_exec",
              currentStage: "exec",
              reviewVerdict: verdict,
              reviewText,
              retryCount,
              failedStage: undefined,
              error: undefined,
            }
            yield* startExec(
              session,
              next,
              Lead.buildExecRetryPrompt({
                userGoal: state.userGoal,
                planText: state.planText,
                reviewText,
                retryCount,
                maxRetries: state.maxRetries,
              }),
              `Lead: Retrying Exec (${retryCount}/${state.maxRetries})`,
              { retry: retryCount },
            )
            return
          }
          if (!state.autoMode) {
            yield* saveState(session, {
              ...state,
              status: "awaiting_review_action",
              currentStage: "review",
              reviewVerdict: verdict,
              reviewText,
              failedStage: undefined,
              error: undefined,
            })
            return
          }
        }
        yield* saveState(session, {
          ...state,
          status: "completed",
          currentStage: "review",
          reviewVerdict: verdict,
          reviewText,
          failedStage: undefined,
          error: undefined,
        })
      }
    })

    const handleFailed = Effect.fn("LeadOrchestrator.handleFailed")(function* (
      sessionID: Session.ID,
      error: typeof SessionEvent.Execution.Failed.Type["data"]["error"],
    ) {
      const session = yield* store.get(sessionID)
      if (!session || session.agent !== Lead.AGENT_ID) return
      const entries = yield* configEntriesFor(session)
      const state = Lead.readState(session, entries)
      if (state.status !== "running_plan" && state.status !== "running_exec" && state.status !== "running_review") return
      yield* saveState(session, {
        ...state,
        status: "failed",
        failedStage: state.currentStage ?? "plan",
        error: formatExecutionError(error),
      })
    })

    const handleInterrupted = Effect.fn("LeadOrchestrator.handleInterrupted")(function* (
      sessionID: Session.ID,
      reason: typeof SessionEvent.Execution.Interrupted.Type["data"]["reason"],
    ) {
      if (reason === "shutdown") return
      const session = yield* store.get(sessionID)
      if (!session || session.agent !== Lead.AGENT_ID) return
      const entries = yield* configEntriesFor(session)
      const state = Lead.readState(session, entries)
      if (state.status !== "running_plan" && state.status !== "running_exec" && state.status !== "running_review") return
      yield* saveState(session, {
        ...state,
        status: "stopped",
      })
    })

    yield* bus
      .subscribe([
        SessionEvent.Execution.Succeeded,
        SessionEvent.Execution.Failed,
        SessionEvent.Execution.Interrupted,
      ])
      .pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            if (event.type === SessionEvent.Execution.Succeeded.type) {
              yield* handleSucceeded(event.data.sessionID)
            } else if (event.type === SessionEvent.Execution.Failed.type) {
              yield* handleFailed(event.data.sessionID, event.data.error)
            } else if (event.type === SessionEvent.Execution.Interrupted.type) {
              yield* handleInterrupted(event.data.sessionID, event.data.reason)
            }
          }).pipe(Effect.catchCause((cause) => Effect.logError("LeadOrchestrator event failed", cause))),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )

    const action: Interface["action"] = Effect.fn("LeadOrchestrator.action")(function* (sessionID, input) {
      const session = yield* sessions.get(sessionID).pipe(Effect.mapError((err) => new Error(String(err))))
      const entries = yield* configEntriesFor(session)
      const state = Lead.readState(session, entries)

      if (input.type === "update_state") {
        if (input.enable && session.agent !== Lead.AGENT_ID) {
          yield* sessions
            .switchAgent({ sessionID, agent: Lead.AGENT_ID })
            .pipe(Effect.mapError((err) => new Error(String(err))))
        }
        const nextModels = input.models
          ? {
              ...(input.models.plan === null
                ? {}
                : input.models.plan
                  ? { plan: input.models.plan }
                  : state.models.plan
                    ? { plan: state.models.plan }
                    : {}),
              ...(input.models.exec === null
                ? {}
                : input.models.exec
                  ? { exec: input.models.exec }
                  : state.models.exec
                    ? { exec: state.models.exec }
                    : {}),
              ...(input.models.review === null
                ? {}
                : input.models.review
                  ? { review: input.models.review }
                  : state.models.review
                    ? { review: state.models.review }
                    : {}),
            }
          : state.models
        const next: Lead.SessionState = {
          ...state,
          enabled: input.enable ?? (session.agent === Lead.AGENT_ID || state.enabled),
          autoMode: input.autoMode ?? state.autoMode,
          models: nextModels,
        }
        return yield* saveState(session, next).pipe(Effect.mapError((err) => new Error(String(err))))
      }

      if (input.type === "stop") {
        yield* sessions.interrupt(sessionID)
        return yield* saveState(session, { ...state, status: "stopped" }).pipe(
          Effect.mapError((err) => new Error(String(err))),
        )
      }

      if (input.type === "confirm_plan") {
        const next: Lead.SessionState = {
          ...state,
          enabled: true,
          status: "running_exec",
          currentStage: "exec",
          failedStage: undefined,
          error: undefined,
        }
        return yield* startExec(
          session,
          next,
          Lead.buildExecPrompt(state.userGoal, state.planText),
          "Lead: Starting Exec stage",
        ).pipe(Effect.mapError((err) => new Error(String(err))))
      }

      if (input.type === "send_back_exec") {
        const retryCount = state.retryCount + 1
        const next: Lead.SessionState = {
          ...state,
          enabled: true,
          status: "running_exec",
          currentStage: "exec",
          retryCount,
          failedStage: undefined,
          error: undefined,
        }
        return yield* startExec(
          session,
          next,
          Lead.buildExecRetryPrompt({
            userGoal: state.userGoal,
            planText: state.planText,
            reviewText: state.reviewText,
            feedback: input.feedback,
            retryCount,
            maxRetries: state.maxRetries,
          }),
          `Lead: Retrying Exec (${retryCount})`,
          { retry: retryCount },
        ).pipe(Effect.mapError((err) => new Error(String(err))))
      }

      const stage = state.failedStage ?? state.currentStage ?? "plan"
      const nextModels = input.model ? { ...state.models, [stage]: input.model } : state.models
      const nextStatus: Lead.Status =
        stage === "plan" ? "running_plan" : stage === "exec" ? "running_exec" : "running_review"
      const next: Lead.SessionState = {
        ...state,
        enabled: true,
        models: nextModels,
        status: nextStatus,
        currentStage: stage,
        failedStage: undefined,
        error: undefined,
      }
      if (stage === "plan") {
        yield* saveState(session, next).pipe(Effect.mapError((err) => new Error(String(err))))
        yield* sessions
          .synthetic({
            sessionID: session.id,
            text: Lead.buildPlanRetryPrompt(state.userGoal),
            description: "Lead: Retrying Plan stage",
            metadata: { source: "lead", stage: "plan" },
          })
          .pipe(Effect.mapError((err) => new Error(String(err))))
        return next
      }
      if (stage === "exec") {
        return yield* startExec(
          session,
          next,
          state.reviewText
            ? Lead.buildExecRetryPrompt({
                userGoal: state.userGoal,
                planText: state.planText,
                reviewText: state.reviewText,
                retryCount: state.retryCount,
                maxRetries: state.maxRetries,
              })
            : Lead.buildExecPrompt(state.userGoal, state.planText),
          "Lead: Retrying Exec stage",
        ).pipe(Effect.mapError((err) => new Error(String(err))))
      }
      return yield* startReview(session, next).pipe(Effect.mapError((err) => new Error(String(err))))
    })

    return Service.of({ action })
  }),
)

export const node = makeGlobalNode({
  name: "lead-orchestrator",
  layer,
  deps: [Bus.node, SessionService.node, SessionStore.node, LocationServiceMap.node],
})
