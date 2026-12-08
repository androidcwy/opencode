import { Schema } from "effect"
import { HttpApiEndpoint, OpenApi } from "effect/http-api"
import { InvalidRequestError, LocationNotFoundError } from "../../errors.js"

const EXPERIMENTAL = "Experimental: may change without compatibility guarantees."

const annotations = (identifier: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.omniroute.${identifier}`,
    summary,
    description: `${description} ${EXPERIMENTAL}`,
    transform: (operation) => ({ ...operation, tags: ["experimental"] }),
  })

export const OmniRouteStatusSchema = Schema.Struct({
  baseURL: Schema.String,
  hasApiKey: Schema.Boolean,
  timeout: Schema.Union([Schema.Number, Schema.Literal(false)]).pipe(Schema.optional),
  connected: Schema.Boolean,
  modelCount: Schema.Number,
  lastChecked: Schema.Number.pipe(Schema.optional),
  lastError: Schema.String.pipe(Schema.optional),
}).annotate({ identifier: "OmniRoute.Status" })

export const OmniRouteRefreshPayload = Schema.Struct({
  baseURL: Schema.String.pipe(Schema.optional),
  apiKey: Schema.NullOr(Schema.String).pipe(Schema.optional),
  timeout: Schema.NullOr(Schema.Union([Schema.Finite, Schema.Literal(false)])).pipe(Schema.optional),
  save: Schema.Boolean.pipe(Schema.optional),
}).annotate({ identifier: "OmniRoute.RefreshInput" })

export const OmniRouteRefreshResult = Schema.Struct({
  ok: Schema.Boolean,
  baseURL: Schema.String,
  modelCount: Schema.Number,
  models: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String.pipe(Schema.optional),
      owned_by: Schema.String.pipe(Schema.optional),
    }),
  ),
  error: Schema.String.pipe(Schema.optional),
}).annotate({ identifier: "OmniRoute.RefreshResult" })

/** Lives in the `server.experimental` group (see `groups/experimental.ts`). */
export const OmniRouteEndpoints = [
  HttpApiEndpoint.get("omniroute.status", "/api/experimental/omniroute/status", {
    success: Schema.Struct({ data: OmniRouteStatusSchema }),
    error: [LocationNotFoundError],
  }).annotateMerge(
    annotations("status", "Get OmniRoute status", "Read current OmniRoute gateway configuration and connection state."),
  ),
  HttpApiEndpoint.post("omniroute.refresh", "/api/experimental/omniroute/refresh", {
    payload: OmniRouteRefreshPayload,
    success: Schema.Struct({ data: OmniRouteRefreshResult }),
    error: [InvalidRequestError, LocationNotFoundError],
  }).annotateMerge(
    annotations(
      "refresh",
      "Test and refresh OmniRoute models",
      "Test connectivity against the configured OmniRoute /models endpoint, optionally persist settings, and refresh the live catalog.",
    ),
  ),
]
