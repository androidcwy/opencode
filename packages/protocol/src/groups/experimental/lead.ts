import { Lead } from "@opencode/schema/lead"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import { Schema } from "effect"
import { HttpApiEndpoint, OpenApi } from "effect/http-api"
import { InvalidRequestError, SessionNotFoundError } from "../../errors.js"

const EXPERIMENTAL = "Experimental: may change without compatibility guarantees."

const annotations = (identifier: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.lead.${identifier}`,
    summary,
    description: `${description} ${EXPERIMENTAL}`,
    transform: (operation) => ({ ...operation, tags: ["experimental"] }),
  })

export const LeadActionPayload = Schema.Union([
  Schema.Struct({ type: Schema.Literal("confirm_plan") }),
  Schema.Struct({
    type: Schema.Literal("revise_plan"),
    feedback: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("send_back_exec"),
    feedback: Schema.String.pipe(Schema.optional),
  }),
  Schema.Struct({ type: Schema.Literal("accept_review") }),
  Schema.Struct({
    type: Schema.Literal("back_to_plan"),
    feedback: Schema.String.pipe(Schema.optional),
  }),
  Schema.Struct({
    type: Schema.Literal("resume"),
    feedback: Schema.String.pipe(Schema.optional),
  }),
  Schema.Struct({
    type: Schema.Literal("retry_stage"),
    model: Model.Ref.pipe(Schema.optional),
    stage: Lead.Stage.pipe(Schema.optional),
  }),
  Schema.Struct({ type: Schema.Literal("stop") }),
  Schema.Struct({
    type: Schema.Literal("update_state"),
    autoMode: Schema.Boolean.pipe(Schema.optional),
    preset: Lead.FlowPreset.pipe(Schema.optional),
    enable: Schema.Boolean.pipe(Schema.optional),
    models: Schema.Struct({
      plan: Schema.NullOr(Model.Ref).pipe(Schema.optional),
      exec: Schema.NullOr(Model.Ref).pipe(Schema.optional),
      review: Schema.NullOr(Model.Ref).pipe(Schema.optional),
    }).pipe(Schema.optional),
  }),
]).annotate({ identifier: "Lead.ActionInput" })

/** Lives in the `server.experimental` group (see `groups/experimental.ts`). */
export const LeadEndpoints = [
  HttpApiEndpoint.post("lead.action", "/api/experimental/lead/:sessionID/action", {
    params: { sessionID: Session.ID },
    payload: LeadActionPayload,
    success: Schema.Struct({ data: Lead.SessionState }),
    error: [InvalidRequestError, SessionNotFoundError],
  }).annotateMerge(
    annotations(
      "action",
      "Perform a Lead orchestration action",
      "Confirm a plan, send review feedback back to Exec, retry a failed stage, stop execution, or update Lead stage models and flow mode.",
    ),
  ),
]
