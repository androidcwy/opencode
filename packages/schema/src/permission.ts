export * as Permission from "./permission.js"

import { Schema } from "effect"
import { optional } from "./schema.js"
import { ephemeral, inventory } from "./event.js"
import { ascending } from "./identifier.js"
import { SessionID } from "./session-id.js"
import { statics } from "./schema.js"

export const ID = Schema.String.check(Schema.isStartingWith("per")).pipe(
  Schema.brand("Permission.ID"),
  Schema.annotate({ identifier: "Permission.ID" }),
  statics((schema) => ({ create: (id?: string) => schema.make(id ?? "per_" + ascending()) })),
)
export type ID = typeof ID.Type

export const Source = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("tool"),
    messageID: Schema.String,
    id: Schema.String,
  }),
]).annotate({ identifier: "Permission.Source" })
export type Source = typeof Source.Type

const RequestFields = {
  sessionID: SessionID,
  action: Schema.String,
  resources: Schema.Array(Schema.String),
  save: Schema.Array(Schema.String).pipe(optional),
  metadata: Schema.Record(Schema.String, Schema.Unknown).pipe(optional),
  source: Source.pipe(optional),
  message: Schema.String.pipe(optional),
}

export const Request = Schema.Struct({
  id: ID,
  ...RequestFields,
}).annotate({ identifier: "Permission.Request" })
export interface Request extends Schema.Schema.Type<typeof Request> {}

export const Reply = Schema.Literals(["once", "always", "reject"]).annotate({ identifier: "Permission.Reply" })
export type Reply = typeof Reply.Type

const Asked = ephemeral({ type: "permission.asked", schema: Request.fields })
const Replied = ephemeral({
  type: "permission.replied",
  schema: {
    sessionID: SessionID,
    requestID: ID,
    reply: Reply,
  },
})
export const Event = { Asked, Replied, Definitions: inventory(Asked, Replied) }

export const Effect = Schema.Literals(["allow", "deny", "ask"]).annotate({ identifier: "Permission.Effect" })
export type Effect = typeof Effect.Type

export interface Rule extends Schema.Schema.Type<typeof Rule> {}
export const Rule = Schema.Struct({
  action: Schema.String,
  resource: Schema.String,
  effect: Effect,
}).annotate({ identifier: "Permission.Rule" })

export const Ruleset = Schema.Array(Rule).annotate({ identifier: "Permission.Ruleset" })
export type Ruleset = typeof Ruleset.Type

export const Preset = Schema.Literals(["request-review", "auto", "turbo"]).annotate({
  identifier: "Permission.Preset",
})
export type Preset = typeof Preset.Type

export const PRESETS: readonly Preset[] = ["request-review", "auto", "turbo"]

export const PRESET_METADATA_KEY = "permissionPreset"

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
  "which *",
  "echo *",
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

const RISKY_FIND_PATTERNS = ["find *-delete*", "find *-exec*", "find *-execdir*", "find *-ok*"]

const RISKY_SHELL_PATTERNS = [
  ...RISKY_FIND_PATTERNS,
  "rm *",
  "rmdir *",
  "sudo *",
  "su *",
  "chmod *",
  "chown *",
  "mkfs*",
  "dd *",
  "shutdown*",
  "reboot*",
  "kill *",
  "killall *",
  "pkill *",
  "git push *--force*",
  "git push *-f*",
  "git reset --hard*",
  "git clean *",
  "git checkout -- *",
  "curl *|*sh*",
  "wget *|*sh*",
  "eval *",
]

const WORKSPACE_SAFE_BASE: Ruleset = [
  { action: "*", resource: "*", effect: "ask" },
  { action: "read", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
  { action: "glob", resource: "*", effect: "allow" },
  { action: "grep", resource: "*", effect: "allow" },
  { action: "skill", resource: "*", effect: "allow" },
  { action: "todowrite", resource: "*", effect: "allow" },
  { action: "question", resource: "*", effect: "allow" },
  { action: "subagent", resource: "*", effect: "allow" },
  { action: "external_directory", resource: "*", effect: "ask" },
  { action: "webfetch", resource: "*", effect: "ask" },
  { action: "websearch", resource: "*", effect: "ask" },
]

const REQUEST_REVIEW_RULES: Ruleset = [
  ...WORKSPACE_SAFE_BASE,
  { action: "edit", resource: "*", effect: "ask" },
  { action: "shell", resource: "*", effect: "ask" },
  ...READ_ONLY_SHELL_ALLOWLIST.map((resource) => ({ action: "shell", resource, effect: "allow" as const })),
  ...RISKY_FIND_PATTERNS.map((resource) => ({ action: "shell", resource, effect: "ask" as const })),
]

const AUTO_RULES: Ruleset = [
  ...WORKSPACE_SAFE_BASE,
  { action: "edit", resource: "*", effect: "allow" },
  { action: "shell", resource: "*", effect: "allow" },
  ...RISKY_SHELL_PATTERNS.map((resource) => ({ action: "shell", resource, effect: "ask" as const })),
]

const TURBO_RULES: Ruleset = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "artifact_publish", resource: "*", effect: "allow" },
]

export function isPreset(value: unknown): value is Preset {
  return value === "request-review" || value === "auto" || value === "turbo"
}

export function readPreset(metadata: Record<string, unknown> | undefined): Preset | undefined {
  const value = metadata?.[PRESET_METADATA_KEY]
  return isPreset(value) ? value : undefined
}

export function writePresetMetadata<T extends Record<string, Schema.Json>>(
  metadata: T | undefined,
  preset: Preset | undefined,
): Record<string, Schema.Json> {
  const next: Record<string, Schema.Json> = { ...(metadata ?? {}) }
  if (preset === undefined) {
    delete next[PRESET_METADATA_KEY]
    return next
  }
  next[PRESET_METADATA_KEY] = preset
  return next
}

export function presetRules(preset: Preset): Ruleset {
  if (preset === "turbo") return TURBO_RULES
  if (preset === "auto") return AUTO_RULES
  return REQUEST_REVIEW_RULES
}
