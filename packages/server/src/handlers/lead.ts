import { LeadOrchestrator, type ActionInput } from "@opencode/core/lead/orchestrator"
import type { Session } from "@opencode/schema/session"
import { InvalidRequestError } from "@opencode/protocol/errors"
import { Effect } from "effect"

export const makeLead = Effect.gen(function* () {
  const orchestrator = yield* LeadOrchestrator.Service

  return {
    action: Effect.fn("LeadHandler.action")(function* (sessionID: Session.ID, payload: ActionInput) {
      const data = yield* orchestrator
        .action(sessionID, payload)
        .pipe(Effect.mapError((error) => new InvalidRequestError({ message: error.message })))
      return { data }
    }),
  }
})
