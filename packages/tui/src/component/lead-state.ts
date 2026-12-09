import { Lead } from "@opencode/schema/lead"
import { Model } from "@opencode/schema/model"
import type { ModelInfo } from "@opencode/client"
import { Option, Schema } from "effect"
import { createStore } from "solid-js/store"

type TuiLeadDraft = {
  autoMode?: boolean
  preset?: Lead.FlowPreset
  models: Partial<Record<Lead.Stage, Model.Ref>>
}

const [draft, setDraft] = createStore<TuiLeadDraft>({
  models: {},
})

export function getTuiLeadDraft() {
  return {
    autoMode: draft.autoMode,
    preset: draft.preset,
    models: { ...draft.models },
  }
}

export function setTuiLeadDraftModel(stage: Lead.Stage, model: Model.Ref | undefined) {
  setDraft("models", stage, model)
}

export function setTuiLeadDraftAutoMode(autoMode: boolean) {
  setDraft("autoMode", autoMode)
}

export function setTuiLeadDraftPreset(preset: Lead.FlowPreset) {
  setDraft("preset", preset)
}

export function readTuiSessionLeadState(metadata: unknown): Lead.SessionState | undefined {
  if (typeof metadata !== "object" || metadata === null || !("lead" in metadata)) return undefined
  const decoded = Schema.decodeUnknownOption(Lead.SessionState)((metadata as Record<string, unknown>).lead)
  return Option.isSome(decoded) ? decoded.value : undefined
}

export function buildTuiLeadMetadata(metadata: unknown) {
  const existing = readTuiSessionLeadState(metadata)
  const currentDraft = getTuiLeadDraft()
  const models: Record<string, { providerID: string; id: string; variant?: string }> = {}
  const stages: readonly Lead.Stage[] = ["plan", "exec", "review"]
  for (const stage of stages) {
    const selected = existing?.models?.[stage] ?? currentDraft.models[stage]
    if (!selected) continue
    models[stage] = {
      providerID: selected.providerID,
      id: selected.id,
      ...(selected.variant ? { variant: selected.variant } : {}),
    }
  }
  const autoMode = existing?.autoMode ?? currentDraft.autoMode
  const preset = existing?.preset ?? currentDraft.preset
  return {
    enabled: true,
    ...(autoMode !== undefined ? { autoMode } : {}),
    ...(preset !== undefined ? { preset } : {}),
    models,
  }
}

export function shortTuiLeadModel(ref: Model.Ref | undefined, models: readonly ModelInfo[], fallback = "unset") {
  if (!ref) return fallback
  const found = models.find((item) => item.providerID === ref.providerID && item.id === ref.id)
  const base = (found?.name ?? ref.id).replace("(latest)", "").trim()
  return ref.variant ? `${base} (${ref.variant})` : base
}

export function leadStageTitle(stage: Lead.Stage) {
  if (stage === "plan") return "Plan"
  if (stage === "exec") return "Exec"
  return "Review"
}

export function leadPresetTitle(preset: Lead.FlowPreset) {
  if (preset === "fast") return "Fast (Skip Review)"
  if (preset === "direct") return "Direct (Skip Plan)"
  return "Standard (Plan → Exec → Review)"
}

export function leadStatusLabel(status: Lead.Status) {
  if (status === "running_plan") return "Planning…"
  if (status === "awaiting_plan_confirm") return "Awaiting Plan Confirm"
  if (status === "running_exec") return "Executing…"
  if (status === "running_review") return "Reviewing…"
  if (status === "awaiting_review_action") return "Review Action Needed"
  if (status === "completed") return "Completed"
  if (status === "failed") return "Failed"
  if (status === "stopped") return "Stopped"
  return "Idle"
}
