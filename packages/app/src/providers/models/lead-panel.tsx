import type { Lead } from "@opencode/schema/lead"
import type { Model } from "@opencode/schema/model"
import { Badge } from "@opencode/ui/badge"
import { Button } from "@opencode/ui/button"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { useParams } from "@solidjs/router"
import { createMemo, createSignal, onMount, Show, type Component } from "solid-js"
import { useProviders } from "@/providers/catalog/providers"
import {
  clearLeadDraftModels,
  collectStageModelOptions,
  getLeadDraft,
  parseConfigModelRef,
  readSessionLeadState,
  recommendLeadPresetCombo,
  setLeadDraftAutoMode,
  setLeadDraftPreset,
  setLeadDraftStageModel,
  shortLeadModelLabel,
} from "@/providers/models/lead-state"
import { LeadModelSelect } from "@/providers/models/omniroute-select"
import { useLocal } from "@/providers/models/selection"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import { globalConfigDocuments } from "@/settings/general/controllers"
import { useWorkspaceLocation } from "@/workspaces/location"

export const LeadModelPanel: Component<{
  onActivateLead?: () => void
}> = (props) => {
  const language = useLanguage()
  const data = useData()
  const local = useLocal()
  const params = useParams<{ id?: string }>()
  const serverSdk = useServerSDK()
  const location = useWorkspaceLocation()
  const providers = useProviders(() => location().directory)

  const [configDefaultAuto, setConfigDefaultAuto] = createSignal(false)
  const [configDefaultPreset, setConfigDefaultPreset] = createSignal<Lead.FlowPreset>("standard")
  const [configDefaultModels, setConfigDefaultModels] = createSignal<Partial<Record<Lead.Stage, Model.Ref>>>({})

  onMount(() => {
    void serverSdk.api.config
      .get()
      .then((entries) => {
        for (const doc of globalConfigDocuments(entries)) {
          const lead = doc.info.lead

          if (!lead) continue

          if (lead.auto_mode !== undefined) setConfigDefaultAuto(lead.auto_mode)

          if (lead.preset !== undefined) setConfigDefaultPreset(lead.preset)

          if (lead.models) {
            const next: Partial<Record<Lead.Stage, Model.Ref>> = {}
            const plan = parseConfigModelRef(lead.models.plan)
            const exec = parseConfigModelRef(lead.models.exec)
            const review = parseConfigModelRef(lead.models.review)

            if (plan) next.plan = plan

            if (exec) next.exec = exec

            if (review) next.review = review

            setConfigDefaultModels((prev) => ({ ...prev, ...next }))
          }
        }
      })
      .catch(() => undefined)
  })

  const stageModelOptions = createMemo(() => collectStageModelOptions(providers))

  const sessionLead = createMemo(() => {
    if (!params.id) return undefined

    return readSessionLeadState(data.session.get(params.id)?.metadata)
  })

  const isLeadActive = createMemo(() => local.agent.current()?.name === "lead" || !!sessionLead()?.enabled)

  const explicitOverride = (stage: Lead.Stage) => {
    const draftModel = getLeadDraft().models[stage]

    if (draftModel) return draftModel

    const sessionModel = sessionLead()?.models?.[stage]
    const defaultModel = configDefaultModels()[stage]

    if (!sessionModel) return undefined

    if (
      defaultModel &&
      sessionModel.providerID === defaultModel.providerID &&
      sessionModel.id === defaultModel.id &&
      sessionModel.variant === defaultModel.variant
    ) {
      return undefined
    }

    return sessionModel
  }

  const currentModel = (stage: Lead.Stage) => {
    const active = sessionLead()?.models?.[stage]

    if (active) return active

    return getLeadDraft().models[stage]
  }

  const currentAutoMode = () => sessionLead()?.autoMode ?? getLeadDraft().autoMode ?? configDefaultAuto()
  const currentPreset = (): Lead.FlowPreset => sessionLead()?.preset ?? getLeadDraft().preset ?? configDefaultPreset()

  const defaultLabel = (stage: Lead.Stage) => {
    const ref = configDefaultModels()[stage]

    if (!ref) return language.t("lead.mode.unsetModel")

    return language.t("lead.mode.effectiveDefault", {
      model: shortLeadModelLabel(ref, providers.all(), ref.id),
    })
  }

  const updateAllStageModels = (models: Partial<Record<Lead.Stage, Model.Ref | null>>) => {
    if (models.plan !== undefined) setLeadDraftStageModel("plan", models.plan ?? undefined)

    if (models.exec !== undefined) setLeadDraftStageModel("exec", models.exec ?? undefined)

    if (models.review !== undefined) setLeadDraftStageModel("review", models.review ?? undefined)

    if (!params.id || !isLeadActive()) return

    void serverSdk.api.experimental.lead
      .action({
        sessionID: params.id,
        payload: {
          type: "update_state",
          models,
        },
      })
      .catch(() => undefined)
  }

  const updateStageModel = (stage: Lead.Stage, model: Model.Ref | undefined) => {
    updateAllStageModels({ [stage]: model ?? null })
  }

  const updateAutoMode = (autoMode: boolean) => {
    setLeadDraftAutoMode(autoMode)

    if (!params.id || !isLeadActive()) return

    void serverSdk.api.experimental.lead
      .action({
        sessionID: params.id,
        payload: {
          type: "update_state",
          autoMode,
        },
      })
      .catch(() => undefined)
  }

  const updatePreset = (preset: Lead.FlowPreset) => {
    setLeadDraftPreset(preset)

    if (!params.id || !isLeadActive()) return

    void serverSdk.api.experimental.lead
      .action({
        sessionID: params.id,
        payload: {
          type: "update_state",
          preset,
        },
      })
      .catch(() => undefined)
  }

  const applyRoleCombo = (kind: "quality" | "balanced" | "fast") => {
    const combo = recommendLeadPresetCombo(stageModelOptions(), kind)
    updateAllStageModels({
      plan: combo.plan ?? null,
      exec: combo.exec ?? null,
      review: combo.review ?? null,
    })
  }

  const syncExecToAll = () => {
    const execModel = currentModel("exec") ?? configDefaultModels().exec

    if (!execModel) return

    updateAllStageModels({ plan: execModel, exec: execModel, review: execModel })
  }

  const swapPlanReview = () => {
    const plan = currentModel("plan") ?? configDefaultModels().plan ?? null
    const review = currentModel("review") ?? configDefaultModels().review ?? null
    updateAllStageModels({ plan: review, review: plan })
  }

  const resetOverrides = () => {
    clearLeadDraftModels()
    updateAllStageModels({
      plan: configDefaultModels().plan ?? null,
      exec: configDefaultModels().exec ?? null,
      review: configDefaultModels().review ?? null,
    })
  }

  const stageRow = (
    stage: Lead.Stage,
    titleKey: "lead.mode.stage.plan" | "lead.mode.stage.exec" | "lead.mode.stage.review",
    descKey:
      | "settings.lead.stage.planDescription"
      | "settings.lead.stage.execDescription"
      | "settings.lead.stage.reviewDescription",
  ) => (
    <div class="flex items-center justify-between gap-3">
      <div class="flex min-w-0 flex-col">
        <div class="flex items-center gap-1.5">
          <span class="text-13-medium text-v2-text-text-strong">{language.t(titleKey)}</span>
          <Badge variant={explicitOverride(stage) ? "accent" : "neutral"}>
            {explicitOverride(stage)
              ? language.t("lead.mode.source.override")
              : language.t("lead.mode.source.default")}
          </Badge>
        </div>
        <span class="text-11-regular text-v2-text-text-muted">{language.t(descKey)}</span>
      </div>
      <LeadModelSelect
        stage={stage}
        models={stageModelOptions()}
        value={currentModel(stage)}
        allowUnset
        unsetLabel={defaultLabel(stage)}
        onChange={(model) => updateStageModel(stage, model)}
      />
    </div>
  )

  return (
    <div class="flex flex-col gap-3.5 p-4">
      <Show when={stageModelOptions().length > 0}>
        <div class="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--v2-border-subtle)] bg-[var(--v2-surface-layer-1)] px-2.5 py-2">
          <span class="text-11-medium text-v2-text-text-muted">{language.t("lead.mode.rolePresets")}</span>
          <div class="flex flex-wrap items-center gap-1.5">
            <Button size="small" variant="outline" onClick={() => applyRoleCombo("quality")}>
              {language.t("lead.mode.presetCombo.quality")}
            </Button>
            <Button size="small" variant="outline" onClick={() => applyRoleCombo("balanced")}>
              {language.t("lead.mode.presetCombo.balanced")}
            </Button>
            <Button size="small" variant="outline" onClick={() => applyRoleCombo("fast")}>
              {language.t("lead.mode.presetCombo.fast")}
            </Button>
          </div>
        </div>
      </Show>

      {stageRow("plan", "lead.mode.stage.plan", "settings.lead.stage.planDescription")}
      {stageRow("exec", "lead.mode.stage.exec", "settings.lead.stage.execDescription")}
      {stageRow("review", "lead.mode.stage.review", "settings.lead.stage.reviewDescription")}

      <div class="flex flex-wrap items-center gap-1.5 border-t border-[var(--v2-border-subtle)] pt-2.5">
        <Button size="small" variant="ghost-muted" onClick={syncExecToAll}>
          {language.t("lead.mode.syncExecAll")}
        </Button>
        <Button size="small" variant="ghost-muted" onClick={swapPlanReview}>
          {language.t("lead.mode.swapPlanReview")}
        </Button>
        <Button size="small" variant="ghost-muted" onClick={resetOverrides}>
          {language.t("lead.mode.resetOverrides")}
        </Button>
      </div>

      <div class="flex items-center justify-between gap-3 border-t border-[var(--v2-border-subtle)] pt-3">
        <div class="flex flex-col">
          <span class="text-13-medium text-v2-text-text-strong">{language.t("lead.mode.flow.label")}</span>
          <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.lead.defaultFlowDescription")}</span>
        </div>
        <SegmentedControl
          value={currentAutoMode() ? "auto" : "manual"}
          onChange={(value) => {
            if (!value) return

            updateAutoMode(value === "auto")
          }}
        >
          <SegmentedControlItem value="manual">{language.t("lead.mode.flow.manual")}</SegmentedControlItem>
          <SegmentedControlItem value="auto">{language.t("lead.mode.flow.auto")}</SegmentedControlItem>
        </SegmentedControl>
      </div>

      <div class="flex items-center justify-between gap-3">
        <div class="flex flex-col">
          <span class="text-13-medium text-v2-text-text-strong">{language.t("lead.mode.preset.label")}</span>
          <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.lead.defaultPresetDescription")}</span>
        </div>
        <SegmentedControl
          value={currentPreset()}
          onChange={(value) => {
            if (value === "standard" || value === "fast" || value === "direct") updatePreset(value)
          }}
        >
          <SegmentedControlItem value="standard">{language.t("lead.mode.preset.standard")}</SegmentedControlItem>
          <SegmentedControlItem value="fast">{language.t("lead.mode.preset.fast")}</SegmentedControlItem>
          <SegmentedControlItem value="direct">{language.t("lead.mode.preset.direct")}</SegmentedControlItem>
        </SegmentedControl>
      </div>

      <Show when={!isLeadActive() && props.onActivateLead}>
        <div class="flex items-center justify-end border-t border-[var(--v2-border-subtle)] pt-3">
          <Button size="normal" variant="submit" onClick={() => props.onActivateLead?.()}>
            {language.t("lead.mode.activate")}
          </Button>
        </div>
      </Show>
    </div>
  )
}
