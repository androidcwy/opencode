export * as OmniRoute from "./omniroute.js"

import { makeLocationNode } from "@opencode/util/effect/app-node"
import { httpClient } from "@opencode/util/effect/app-node-platform"
import { Context, Duration, Effect, Layer, Schema, Semaphore } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { ephemeral, inventory } from "@opencode/schema/event"
import type { Entry } from "@opencode/schema/config"
import { Bus } from "./bus.js"
import { Config } from "./config.js"
import { Credential } from "./credential.js"
import { Integration } from "./integration.js"
import { foldSettings } from "./plugin/provider/configured.js"

export const PROVIDER_ID = "omniroute"
export const DEFAULT_BASE_URL = "http://localhost:20128/v1"
export const DEFAULT_TIMEOUT_MS = 300_000
const DISCOVERY_MIN_TIMEOUT_MS = 3_000
const DISCOVERY_MAX_TIMEOUT_MS = 30_000

const Refreshed = ephemeral({ type: "omniroute.refreshed", schema: {} })
export const Event = { Refreshed, Definitions: inventory(Refreshed) }

const Capabilities = Schema.Struct({
  thinking: Schema.Boolean.pipe(Schema.optional),
  supportsThinking: Schema.Boolean.pipe(Schema.optional),
  vision: Schema.Boolean.pipe(Schema.optional),
  tool_calling: Schema.Boolean.pipe(Schema.optional),
  reasoning: Schema.Boolean.pipe(Schema.optional),
})

const Pricing = Schema.Struct({
  input: Schema.Number.pipe(Schema.optional),
  output: Schema.Number.pipe(Schema.optional),
  cached: Schema.Number.pipe(Schema.optional),
  cache_creation: Schema.Number.pipe(Schema.optional),
})

export const RemoteModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String.pipe(Schema.optional),
  owned_by: Schema.String.pipe(Schema.optional),
  thinking: Schema.Boolean.pipe(Schema.optional),
  supportsThinking: Schema.Boolean.pipe(Schema.optional),
  capabilities: Capabilities.pipe(Schema.optional),
  input_modalities: Schema.Array(Schema.String).pipe(Schema.optional),
  output_modalities: Schema.Array(Schema.String).pipe(Schema.optional),
  context_length: Schema.NullOr(Schema.Number).pipe(Schema.optional),
  max_input_tokens: Schema.NullOr(Schema.Number).pipe(Schema.optional),
  max_output_tokens: Schema.NullOr(Schema.Number).pipe(Schema.optional),
  pricing: Pricing.pipe(Schema.optional),
})
export type RemoteModel = typeof RemoteModel.Type

const ModelsResponse = Schema.Struct({
  data: Schema.Array(RemoteModel),
})

export interface Settings {
  readonly baseURL: string
  readonly apiKey: string | undefined
  readonly timeout: number | false | undefined
}

export interface Status {
  readonly baseURL: string
  readonly hasApiKey: boolean
  readonly timeout: number | false | undefined
  readonly connected: boolean
  readonly modelCount: number
  readonly lastChecked?: number
  readonly lastError?: string
}

export interface RefreshInput {
  readonly baseURL?: string
  readonly apiKey?: string | null
  readonly timeout?: number | false | null
  readonly save?: boolean
}

export interface RefreshResult {
  readonly ok: boolean
  readonly baseURL: string
  readonly modelCount: number
  readonly models: readonly RemoteModel[]
  readonly error?: string
}

export interface Interface {
  readonly settings: () => Effect.Effect<Settings>
  readonly status: () => Effect.Effect<Status>
  readonly models: () => Effect.Effect<readonly RemoteModel[]>
  readonly refresh: (input?: RefreshInput) => Effect.Effect<RefreshResult>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/OmniRoute") {}

export function normalizeBaseURL(raw: string | undefined): string {
  const fallback = process.env.OPENCODE_OMNIROUTE_URL?.trim() || DEFAULT_BASE_URL
  const value = (raw?.trim() || fallback).replace(/\/+$/, "")
  if (!URL.canParse(value)) return value
  const url = new URL(value)
  if (url.pathname === "" || url.pathname === "/") {
    url.pathname = "/v1"
    return url.toString().replace(/\/+$/, "")
  }
  return value
}

export function modelsEndpoint(baseURL: string): string {
  const normalized = normalizeBaseURL(baseURL)
  return `${normalized.replace(/\/+$/, "")}/models`
}

function readSettings(entries: readonly Entry[], envApiKey?: string): Settings {
  const settings = foldSettings(entries, PROVIDER_ID, undefined)
  const rawURL = typeof settings?.baseURL === "string" ? settings.baseURL : undefined
  const rawKey = typeof settings?.apiKey === "string" ? settings.apiKey.trim() : undefined
  const rawTimeout =
    typeof settings?.timeout === "number" && Number.isFinite(settings.timeout) && settings.timeout > 0
      ? settings.timeout
      : settings?.timeout === false
        ? false
        : undefined
  return {
    baseURL: normalizeBaseURL(rawURL),
    apiKey: rawKey || envApiKey?.trim() || undefined,
    timeout: rawTimeout,
  }
}

function discoveryTimeoutMs(timeout: number | false | undefined): number {
  if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0) return 15_000
  return Math.min(Math.max(timeout, DISCOVERY_MIN_TIMEOUT_MS), DISCOVERY_MAX_TIMEOUT_MS)
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const bus = yield* Bus.Service
    const credentials = yield* Credential.Service
    const integrations = yield* Integration.Service
    const rawHttp = yield* HttpClient.HttpClient
    const http = HttpClient.filterStatusOk(rawHttp)
    const lock = Semaphore.makeUnsafe(1)

    let cachedModels: readonly RemoteModel[] = []
    let connected = false
    let lastChecked: number | undefined
    let lastError: string | undefined

    const activeSettings = Effect.fn("OmniRoute.settings")(function* () {
      const entries = yield* config.entries()
      const list = yield* integrations.list().pipe(Effect.orElseSucceed(() => []))
      const integration = list.find((item) => item.id === PROVIDER_ID)
      const activeConnection = integration?.connections[0]
      const credentialKey =
        activeConnection?.type === "credential"
          ? yield* credentials
              .get(Credential.ID.make(activeConnection.id))
              .pipe(
                Effect.map((stored) => (stored?.value.type === "key" ? stored.value.key : undefined)),
                Effect.orElseSucceed(() => undefined),
              )
          : undefined
      const base = readSettings(entries, process.env.OMNIROUTE_API_KEY)
      return {
        ...base,
        apiKey: base.apiKey ?? (credentialKey?.trim() || undefined),
      }
    })

    const fetchModels = Effect.fn("OmniRoute.fetchModels")(function* (settings: Settings) {
      const url = modelsEndpoint(settings.baseURL)
      if (!URL.canParse(url)) {
        return yield* Effect.fail(new Error(`Invalid OmniRoute Base URL: ${settings.baseURL}`))
      }
      const parsed = new URL(url)
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return yield* Effect.fail(new Error(`Unsupported OmniRoute protocol: ${parsed.protocol}`))
      }
      const baseRequest = HttpClientRequest.get(url).pipe(HttpClientRequest.acceptJson)
      const request = settings.apiKey ? HttpClientRequest.bearerToken(baseRequest, settings.apiKey) : baseRequest
      const timeout = Duration.millis(discoveryTimeoutMs(settings.timeout))
      const response = yield* http
        .execute(request)
        .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(ModelsResponse)), Effect.timeout(timeout))
      return response.data.filter((item) => item.id.length > 0).toSorted((a, b) => a.id.localeCompare(b.id))
    })

    const refresh = Effect.fn("OmniRoute.refresh")(function* (input?: RefreshInput) {
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const current = yield* activeSettings()
          const target: Settings = {
            baseURL: input?.baseURL !== undefined ? normalizeBaseURL(input.baseURL) : current.baseURL,
            apiKey:
              input?.apiKey === null
                ? undefined
                : input?.apiKey !== undefined
                  ? input.apiKey.trim() || undefined
                  : current.apiKey,
            timeout: input?.timeout === null ? undefined : (input?.timeout ?? current.timeout),
          }

          if (input?.save && config.update) {
            yield* config
              .update({
                providers: {
                  omniroute: {
                    settings: {
                      baseURL: target.baseURL,
                      apiKey: target.apiKey ?? null,
                      timeout: target.timeout ?? null,
                    },
                  },
                },
              })
              .pipe(Effect.catchCause((cause) => Effect.logWarning("failed to save omniroute config", { cause })))
          }

          const checked = Date.now()
          const attempt = yield* fetchModels(target).pipe(Effect.result)
          lastChecked = checked
          if (attempt._tag === "Failure") {
            const failure = attempt.failure
            const message =
              (failure instanceof Error ? failure.message : String(failure)) || "Failed to connect to OmniRoute"
            connected = false
            lastError = message
            return {
              ok: false,
              baseURL: target.baseURL,
              modelCount: cachedModels.length,
              models: cachedModels,
              error: message,
            } satisfies RefreshResult
          }

          connected = true
          lastError = undefined
          cachedModels = attempt.success
          yield* bus.publish(Event.Refreshed, {})
          return {
            ok: true,
            baseURL: target.baseURL,
            modelCount: attempt.success.length,
            models: attempt.success,
          } satisfies RefreshResult
        }),
      )
    })

    return Service.of({
      settings: activeSettings,
      status: Effect.fn("OmniRoute.status")(function* () {
        const current = yield* activeSettings()
        return {
          baseURL: current.baseURL,
          hasApiKey: Boolean(current.apiKey),
          timeout: current.timeout,
          connected,
          modelCount: cachedModels.length,
          lastChecked,
          lastError,
        }
      }),
      models: () => Effect.sync(() => cachedModels),
      refresh,
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Config.node, Bus.node, Credential.node, Integration.node, httpClient],
})
