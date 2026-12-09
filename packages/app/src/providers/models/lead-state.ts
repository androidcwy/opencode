import type { SessionInfo } from "@opencode/client/promise"
import { Lead } from "@opencode/schema/lead"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Option, Predicate, Schema } from "effect"
import { createStore } from "solid-js/store"

const LEAD_DRAFT_STORAGE_KEY = "opencode.lead.draft.v1"

export type LeadDraftModels = {
  plan?: Model.Ref
  exec?: Model.Ref
  review?: Model.Ref
}

export type LeadDraftState = {
  autoMode?: boolean
  preset?: Lead.FlowPreset
  models: LeadDraftModels
}

export type MetadataValue = SessionInfo["metadata"]

export type StageModelOption = {
  providerID: string
  providerName: string
  id: string
  name: string
  variants: string[]
  contextLimit?: number
  inputCost?: number
  toolcall?: boolean
  reasoning?: boolean
}

type PersistedLeadDraft = {
  autoMode?: boolean
  preset?: Lead.FlowPreset
  models: LeadDraftModels
}

function readStoredDraft(): LeadDraftState {
  if (typeof localStorage === "undefined") return { models: {} }

  const raw = localStorage.getItem(LEAD_DRAFT_STORAGE_KEY)

  if (!raw) return { models: {} }

  const decoded = Schema.decodeUnknownOption(
    Schema.fromJsonString(
      Schema.Struct({
        autoMode: Schema.Boolean.pipe(Schema.optional),
        preset: Lead.FlowPreset.pipe(Schema.optional),
        models: Lead.StageModels.pipe(Schema.optional),
      }),
    ),
  )(raw)

  if (Option.isNone(decoded)) return { models: {} }

  return {
    autoMode: decoded.value.autoMode,
    preset: decoded.value.preset,
    models: { ...decoded.value.models },
  }
}

const [draftStore, setDraftStore] = createStore<LeadDraftState>(readStoredDraft())

function persistDraft() {
  if (typeof localStorage === "undefined") return

  const payload: PersistedLeadDraft = {
    models: draftStore.models,
  }

  if (draftStore.autoMode !== undefined) payload.autoMode = draftStore.autoMode

  if (draftStore.preset !== undefined) payload.preset = draftStore.preset

  localStorage.setItem(LEAD_DRAFT_STORAGE_KEY, JSON.stringify(payload))
}

export function getLeadDraft(): LeadDraftState {
  return {
    autoMode: draftStore.autoMode,
    preset: draftStore.preset,
    models: { ...draftStore.models },
  }
}

export function setLeadDraftAutoMode(autoMode: boolean) {
  setDraftStore("autoMode", autoMode)
  persistDraft()
}

export function setLeadDraftPreset(preset: Lead.FlowPreset) {
  setDraftStore("preset", preset)
  persistDraft()
}

export function setLeadDraftStageModel(stage: Lead.Stage, model: Model.Ref | undefined) {
  setDraftStore("models", stage, model)
  persistDraft()
}

export function clearLeadDraftModels() {
  setDraftStore("models", { plan: undefined, exec: undefined, review: undefined })
  persistDraft()
}

export function readSessionLeadState(metadata: MetadataValue): Lead.SessionState | undefined {
  if (!Predicate.isObject(metadata) || !("lead" in metadata)) return undefined

  const decoded = Schema.decodeUnknownOption(Lead.SessionState)(metadata.lead)

  return Option.isSome(decoded) ? decoded.value : undefined
}

type JsonModelRef = {
  providerID: string
  id: string
  variant?: string
}

function toJsonModelRef(ref: Model.Ref | undefined): JsonModelRef | undefined {
  if (!ref) return undefined

  const result: JsonModelRef = {
    providerID: ref.providerID,
    id: ref.id,
  }

  if (ref.variant) result.variant = ref.variant

  return result
}

type LeadPromptMetadataPayload = {
  enabled: boolean
  autoMode?: boolean
  preset?: Lead.FlowPreset
  models: Record<string, JsonModelRef>
}

export function buildLeadPromptMetadata(sessionMetadata: MetadataValue) {
  const existing = readSessionLeadState(sessionMetadata)
  const draft = getLeadDraft()
  const models: Record<string, JsonModelRef> = {}

  const plan = toJsonModelRef(existing?.models?.plan ?? draft.models.plan)
  const exec = toJsonModelRef(existing?.models?.exec ?? draft.models.exec)
  const review = toJsonModelRef(existing?.models?.review ?? draft.models.review)

  if (plan) models.plan = plan

  if (exec) models.exec = exec

  if (review) models.review = review

  const autoMode = existing?.autoMode ?? draft.autoMode
  const preset = existing?.preset ?? draft.preset

  const payload: LeadPromptMetadataPayload = {
    enabled: true,
    models,
  }

  if (autoMode !== undefined) payload.autoMode = autoMode

  if (preset !== undefined) payload.preset = preset

  return payload
}

export function shortLeadModelLabel(
  model: Model.Ref | undefined,
  catalog: ReadonlyMap<string, { models: Record<string, { name: string }> }>,
  fallback: string,
) {
  if (!model) return fallback

  const found = catalog.get(model.providerID)?.models[model.id]
  const base = (found?.name ?? model.id).replace("(latest)", "").trim()

  return model.variant ? `${base} (${model.variant})` : base
}

type CatalogModel = {
  id: string
  name: string
  status?: string
  variants?: object
  limit?: { context?: number }
  cost?: { input?: number }
  capabilities?: { toolcall?: boolean; reasoning?: boolean }
}

export function collectStageModelOptions(providers: {
  all: () => ReadonlyMap<
    string,
    {
      id: string
      name: string
      models: Record<string, CatalogModel>
    }
  >
  connected: () => ReadonlyArray<{ id: string }>
}): StageModelOption[] {
  const connectedIds = new Set(providers.connected().map((item) => item.id))
  const list: StageModelOption[] = []

  for (const [, provider] of providers.all()) {
    if (connectedIds.size > 0 && !connectedIds.has(provider.id)) continue

    for (const model of Object.values(provider.models)) {
      if (model.status === "deprecated") continue

      list.push({
        providerID: provider.id,
        providerName: provider.name,
        id: model.id,
        name: model.name.replace("(latest)", "").trim(),
        variants: Object.keys(model.variants ?? {}),
        contextLimit: model.limit?.context,
        inputCost: model.cost?.input,
        toolcall: model.capabilities?.toolcall,
        reasoning: model.capabilities?.reasoning,
      })
    }
  }

  return list.sort((a, b) => {
    if (a.providerID === "omniroute" && b.providerID !== "omniroute") return -1

    if (b.providerID === "omniroute" && a.providerID !== "omniroute") return 1

    const byProvider = a.providerName.localeCompare(b.providerName)

    return byProvider !== 0 ? byProvider : a.name.localeCompare(b.name)
  })
}

export function formatContextWindow(tokens: number | undefined): string | undefined {
  if (!tokens || tokens <= 0) return undefined

  if (tokens >= 1_000_000) return `${Math.round((tokens / 1_000_000) * 10) / 10}M`

  return `${Math.round(tokens / 1_000)}K`
}

export function formatCostTier(inputCost: number | undefined): string | undefined {
  if (inputCost === undefined) return undefined

  if (inputCost === 0) return "Free"

  if (inputCost <= 1) return "$"

  if (inputCost <= 5) return "$$"

  return "$$$"
}

function toRefWithVariant(option: StageModelOption, preferredVariant?: string): Model.Ref {
  const variant =
    preferredVariant && option.variants.includes(preferredVariant) ? Model.VariantID.make(preferredVariant) : undefined

  return Model.Ref.make({
    providerID: Provider.ID.make(option.providerID),
    id: Model.ID.make(option.id),
    variant,
  })
}

export function recommendLeadPresetCombo(
  options: readonly StageModelOption[],
  kind: "quality" | "balanced" | "fast",
): Partial<Record<Lead.Stage, Model.Ref>> {
  if (options.length === 0) return {}

  const toolCapable = options.filter((item) => item.toolcall !== false)
  const execPool = toolCapable.length > 0 ? toolCapable : options

  const byCostDesc = [...options].sort((a, b) => (b.inputCost ?? 0) - (a.inputCost ?? 0))
  const byCostAsc = [...options].sort((a, b) => (a.inputCost ?? 999) - (b.inputCost ?? 999))

  const reasoningFirst = [...options].sort((a, b) => {
    const ar = a.reasoning ? 1 : 0
    const br = b.reasoning ? 1 : 0

    if (ar !== br) return br - ar

    return (b.inputCost ?? 0) - (a.inputCost ?? 0)
  })

  if (kind === "quality") {
    const plan = reasoningFirst[0] ?? byCostDesc[0]
    const exec = execPool.find((m) => m.reasoning) ?? execPool[0]
    const review = [...options].sort((a, b) => (b.contextLimit ?? 0) - (a.contextLimit ?? 0))[0] ?? plan

    return {
      plan: toRefWithVariant(plan, "high"),
      exec: toRefWithVariant(exec, "high"),
      review: toRefWithVariant(review, "high"),
    }
  }

  if (kind === "fast") {
    const fastPool = byCostAsc.filter((m) => m.toolcall !== false)
    const fastPick = fastPool[0] ?? byCostAsc[0]

    return {
      plan: toRefWithVariant(fastPick, "low"),
      exec: toRefWithVariant(fastPick, "medium"),
      review: toRefWithVariant(fastPick, "low"),
    }
  }

  const balancedPlan = reasoningFirst[0] ?? options[0]

  const balancedExec =
    execPool.find((m) => (m.inputCost ?? 0) > 0 && (m.inputCost ?? 0) <= 5) ?? execPool[0]

  const balancedReview =
    options.find((m) => m.id !== balancedExec.id && (m.contextLimit ?? 0) >= 200_000) ?? balancedPlan

  return {
    plan: toRefWithVariant(balancedPlan, "high"),
    exec: toRefWithVariant(balancedExec, "medium"),
    review: toRefWithVariant(balancedReview, "medium"),
  }
}

export function parseConfigModelRef(
  value: string | { providerID: string; model: string; variant?: string } | undefined,
): Model.Ref | undefined {
  if (Predicate.isString(value)) {
    try {
      return Model.Ref.parse(value)
    } catch {
      return undefined
    }
  }

  if (Predicate.isObject(value)) {
    return Model.Ref.make({
      providerID: Provider.ID.make(value.providerID),
      id: Model.ID.make(value.model),
      variant: value.variant ? Model.VariantID.make(value.variant) : undefined,
    })
  }

  return undefined
}

export function formatConfigModelString(ref: Model.Ref): string {
  return ref.variant ? `${ref.providerID}/${ref.id}#${ref.variant}` : `${ref.providerID}/${ref.id}`
}

export function summarizeLeadTelemetry(state: Lead.SessionState | undefined) {
  const history = state?.stageHistory ?? []

  if (history.length === 0) return undefined

  let durationMs = 0
  let cost = 0
  let tokens = 0

  for (const item of history) {
    durationMs += item.durationMs ?? 0
    cost += item.cost ?? 0
    tokens += (item.tokens?.input ?? 0) + (item.tokens?.output ?? 0) + (item.tokens?.reasoning ?? 0)
  }

  return {
    durationMs,
    cost,
    tokens,
    records: history,
  }
}
