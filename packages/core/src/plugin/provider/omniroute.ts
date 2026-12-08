import { define } from "@opencode/plugin/effect/plugin"
import { Duration, Effect, FiberHandle, Schedule, Stream } from "effect"
import { Bus } from "../../bus.js"
import { Model } from "../../model.js"
import { Money } from "@opencode/schema/money"
import { OmniRoute } from "../../omniroute.js"
import type { PluginInternal } from "../internal.js"

const POLL_INTERVAL: Duration.Input = "30 seconds"

function inferFamily(item: OmniRoute.RemoteModel): string | undefined {
  if (item.owned_by && item.owned_by !== "custom") return item.owned_by
  const slash = item.id.indexOf("/")
  if (slash > 0) return item.id.slice(0, slash)
  return undefined
}

function modelInputModalities(item: OmniRoute.RemoteModel): string[] {
  const modalities = new Set<string>(["text"])
  if (item.capabilities?.vision) modalities.add("image")
  for (const mod of item.input_modalities ?? []) {
    if (mod === "text" || mod === "image" || mod === "pdf" || mod === "audio" || mod === "video") {
      modalities.add(mod)
    }
  }
  return Array.from(modalities)
}

export const OmniRoutePlugin = define({
  id: "opencode.provider.omniroute",
  effect: Effect.fn(function* (ctx) {
    const omniroute = yield* OmniRoute.Service
    const bus = yield* Bus.Service
    const state = {
      settings: yield* omniroute.settings(),
      models: yield* omniroute.models(),
    }

    yield* ctx.integration.transform((integrations) => {
      integrations.remove(OmniRoute.PROVIDER_ID)
    })

    yield* ctx.provider.transform((providers) => {
      for (const existing of providers.get(OmniRoute.PROVIDER_ID)?.models.values() ?? []) {
        providers.models.remove(OmniRoute.PROVIDER_ID, existing.id)
      }
      providers.update(OmniRoute.PROVIDER_ID, (provider) => {
        provider.name = "OmniRoute"
        provider.activation = "enabled"
        provider.package = "@opencode/ai/providers/openai-compatible"
        provider.integrationID = undefined
        provider.settings = {
          baseURL: state.settings.baseURL,
          provider: OmniRoute.PROVIDER_ID,
          apiKey: state.settings.apiKey || false,
          ...(state.settings.timeout !== undefined ? { timeout: state.settings.timeout } : {}),
        }
      })

      for (const item of state.models) {
        providers.models.update(OmniRoute.PROVIDER_ID, item.id, (model) => {
          const family = inferFamily(item)
          const reasoning = Boolean(
            item.thinking ||
              item.supportsThinking ||
              item.capabilities?.thinking ||
              item.capabilities?.supportsThinking ||
              item.capabilities?.reasoning,
          )
          model.modelID = Model.ID.make(item.id)
          model.name = item.name || item.id
          model.family = family ? Model.Family.make(family) : undefined
          model.capabilities = {
            tools: item.capabilities?.tool_calling ?? true,
            input: modelInputModalities(item),
            output: ["text"],
          }
          if (reasoning) {
            model.compatibility = {
              ...model.compatibility,
              reasoningField: "reasoning_content",
            }
          }
          const context = item.context_length ?? item.max_input_tokens
          if (typeof context === "number" && context > 0) model.limit.context = context
          if (typeof item.max_input_tokens === "number" && item.max_input_tokens > 0)
            model.limit.input = item.max_input_tokens
          if (typeof item.max_output_tokens === "number" && item.max_output_tokens > 0)
            model.limit.output = item.max_output_tokens
          if (item.pricing && (item.pricing.input !== undefined || item.pricing.output !== undefined)) {
            model.cost = [
              {
                input: Money.USDPerMillionTokens.make(item.pricing.input ?? 0),
                output: Money.USDPerMillionTokens.make(item.pricing.output ?? 0),
                cache: {
                  read: Money.USDPerMillionTokens.make(item.pricing.cached ?? 0),
                  write: Money.USDPerMillionTokens.make(item.pricing.cache_creation ?? 0),
                },
              },
            ]
          }
        })
      }
    })

    const syncSnapshot = Effect.fn("OmniRoutePlugin.syncSnapshot")(function* () {
      const nextSettings = yield* omniroute.settings()
      const nextModels = yield* omniroute.models()
      const settingsChanged =
        nextSettings.baseURL !== state.settings.baseURL ||
        nextSettings.apiKey !== state.settings.apiKey ||
        nextSettings.timeout !== state.settings.timeout
      const modelsChanged = nextModels !== state.models
      if (!settingsChanged && !modelsChanged) return
      state.settings = nextSettings
      state.models = nextModels
      yield* ctx.provider.reload()
    })

    yield* bus.subscribe(OmniRoute.Event.Refreshed).pipe(
      Stream.runForEach(() => syncSnapshot()),
      Effect.forkScoped({ startImmediately: true }),
    )

    yield* ctx.event.subscribe({ types: ["config.updated"] }).pipe(
      Stream.runForEach(() => omniroute.refresh().pipe(Effect.andThen(syncSnapshot()), Effect.ignore)),
      Effect.forkScoped({ startImmediately: true }),
    )

    const polling = yield* FiberHandle.make<void, never>()
    yield* FiberHandle.run(
      polling,
      omniroute.refresh().pipe(Effect.ignore, Effect.repeat(Schedule.spaced(POLL_INTERVAL))),
      { onlyIfMissing: true },
    )
  }),
} satisfies PluginInternal.InternalPlugin)

export const OmniRouteOnlyPlugin = define({
  id: "opencode.provider.omniroute.only",
  effect: Effect.fn(function* (ctx) {
    if (process.env.OPENCODE_ALLOW_ALL_PROVIDERS === "1") return

    yield* ctx.integration.transform((integrations) => {
      for (const item of integrations.list()) {
        if (item.id !== OmniRoute.PROVIDER_ID) integrations.remove(item.id)
      }
    })

    yield* ctx.provider.transform((providers) => {
      for (const record of providers.list()) {
        if (record.provider.id !== OmniRoute.PROVIDER_ID) {
          providers.update(record.provider.id, (provider) => {
            provider.activation = "disabled"
          })
        }
      }
    })
  }),
} satisfies PluginInternal.InternalPlugin)
