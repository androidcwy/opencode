import type { SessionInfo } from "@opencode/client/promise"
import { Lead } from "@opencode/schema/lead"
import { Model } from "@opencode/schema/model"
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
  models: LeadDraftModels
}

export type MetadataValue = SessionInfo["metadata"]

type PersistedLeadDraft = {
  autoMode?: boolean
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
        models: Lead.StageModels.pipe(Schema.optional),
      }),
    ),
  )(raw)

  if (Option.isNone(decoded)) return { models: {} }

  return {
    autoMode: decoded.value.autoMode,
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

  localStorage.setItem(LEAD_DRAFT_STORAGE_KEY, JSON.stringify(payload))
}

export function getLeadDraft(): LeadDraftState {
  return {
    autoMode: draftStore.autoMode,
    models: { ...draftStore.models },
  }
}

export function setLeadDraftAutoMode(autoMode: boolean) {
  setDraftStore("autoMode", autoMode)
  persistDraft()
}

export function setLeadDraftStageModel(stage: Lead.Stage, model: Model.Ref | undefined) {
  setDraftStore("models", stage, model)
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
}

export function buildLeadPromptMetadata(sessionMetadata: MetadataValue) {
  const existing = readSessionLeadState(sessionMetadata)
  const draft = getLeadDraft()
  const models: Record<string, JsonModelRef> = {}

  const plan = existing?.models?.plan ?? draft.models.plan
  const exec = existing?.models?.exec ?? draft.models.exec
  const review = existing?.models?.review ?? draft.models.review

  if (plan) models.plan = { providerID: plan.providerID, id: plan.id }

  if (exec) models.exec = { providerID: exec.providerID, id: exec.id }

  if (review) models.review = { providerID: review.providerID, id: review.id }

  const autoMode = existing?.autoMode ?? draft.autoMode ?? null

  return {
    enabled: true,
    autoMode,
    models,
  }
}

export function shortLeadModelLabel(
  model: Model.Ref | undefined,
  catalog: ReadonlyMap<string, { models: Record<string, { name: string }> }>,
  fallback: string,
) {
  if (!model) return fallback

  const found = catalog.get(model.providerID)?.models[model.id]

  return (found?.name ?? model.id).replace("(latest)", "").trim()
}
