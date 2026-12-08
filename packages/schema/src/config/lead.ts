export * as ConfigLead from "./lead.js"

import { Schema } from "effect"
import { NonNegativeInt, optional } from "../schema.js"
import { ConfigModel } from "./model.js"

export const Models = Schema.Struct({
  plan: ConfigModel.Selection.pipe(optional),
  exec: ConfigModel.Selection.pipe(optional),
  review: ConfigModel.Selection.pipe(optional),
}).annotate({ identifier: "Config.Lead.Models" })
export type Models = typeof Models.Type

export const Prompts = Schema.Struct({
  plan: Schema.String.pipe(optional),
  exec: Schema.String.pipe(optional),
  review: Schema.String.pipe(optional),
}).annotate({ identifier: "Config.Lead.Prompts" })
export type Prompts = typeof Prompts.Type

export class Info extends Schema.Class<Info>("Config.Lead")({
  models: Models.pipe(optional).annotate({
    description: "Default models for Lead mode stages (plan, exec, review)",
  }),
  prompts: Prompts.pipe(optional).annotate({
    description: "Default system prompt templates for Lead mode stages (plan, exec, review)",
  }),
  max_retries: NonNegativeInt.pipe(optional).annotate({
    description: "Maximum automatic review-to-exec retry loops in full-auto Lead mode (default: 2)",
  }),
  auto_mode: Schema.Boolean.pipe(optional).annotate({
    description: "Whether Lead mode runs Plan -> Exec -> Review automatically without pausing after Plan",
  }),
}) {}
