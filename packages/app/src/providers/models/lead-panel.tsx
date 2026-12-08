import type { Lead } from "@opencode/schema/lead"
import type { Model } from "@opencode/schema/model"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { useParams } from "@solidjs/router"
import { Predicate } from "effect"
import { createMemo, createSignal, onMount, type Component } from "solid-js"
import { useProviders } from "@/providers/catalog/providers"
import {
  getLeadDraft,
  readSessionLeadState,
  setLeadDraftAutoMode,
  setLeadDraftStageModel,
} from "@/providers/models/lead-state"
import { OmniRouteModelSelect } from "@/providers/models/omniroute-select"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import { globalConfigDocuments } from "@/settings/general/controllers"
import { useWorkspaceLocation } from "@/workspaces/location"

export const LeadModelPanel: Component = () => {
  const language = useLanguage()
  const data = useData()
  const params = useParams<{ id?: string }>()
  const serverSdk = useServerSDK()
  const location = useWorkspaceLocation()
  const providers = useProviders(() => location().directory)

  const [configDefaultAuto, setConfigDefaultAuto] = createSignal(false)
  const [configDefaultModels, setConfigDefaultModels] = createSignal<Partial<Record<Lead.Stage, string>>>({})

  onMount(() => {
    void serverSdk.api.config
      .get()
      .then((entries) => {
        for (const doc of globalConfigDocuments(entries)) {
          const lead = doc.info.lead

          if (!lead) continue

          if (lead.auto_mode !== undefined) setConfigDefaultAuto(lead.auto_mode)

          if (lead.models) {
            const next: Partial<Record<Lead.Stage, string>> = {}

            if (Predicate.isString(lead.models.plan)) next.plan = lead.models.plan

            if (Predicate.isString(lead.models.exec)) next.exec = lead.models.exec

            if (Predicate.isString(lead.models.review)) next.review = lead.models.review

            setConfigDefaultModels((prev) => ({ ...prev, ...next }))
          }
        }
      })
      .catch(() => undefined)
  })

  const omnirouteModels = createMemo(() => {
    const provider = providers.all().get("omniroute")

    if (!provider) return []

    return Object.values(provider.models)
      .map((item) => ({ id: item.id, name: item.name }))
      .sort((a, b) => a.name.localeCompare(b.name))
  })

  const sessionLead = createMemo(() => {
    if (!params.id) return undefined

    return readSessionLeadState(data.session.get(params.id)?.metadata)
  })

  const currentModel = (stage: Lead.Stage) => {
    const active = sessionLead()?.models?.[stage]

    if (active) return active

    return getLeadDraft().models[stage]
  }

  const currentAutoMode = () => sessionLead()?.autoMode ?? getLeadDraft().autoMode ?? configDefaultAuto()

  const defaultLabel = (stage: Lead.Stage) => {
    const raw = configDefaultModels()[stage]

    if (!raw) return language.t("lead.mode.unsetModel")

    const short = raw.includes("/") ? raw.slice(raw.indexOf("/") + 1) : raw

    return language.t("lead.mode.useDefault", { model: short })
  }

  const updateStageModel = (stage: Lead.Stage, model: Model.Ref | undefined) => {
    setLeadDraftStageModel(stage, model)

    if (!params.id) return

    void serverSdk.api.experimental.lead
      .action({
        sessionID: params.id,
        payload: {
          type: "update_state",
          enable: true,
          models: { [stage]: model ?? null },
        },
      })
      .catch(() => undefined)
  }

  const updateAutoMode = (autoMode: boolean) => {
    setLeadDraftAutoMode(autoMode)

    if (!params.id) return

    void serverSdk.api.experimental.lead
      .action({
        sessionID: params.id,
        payload: {
          type: "update_state",
          enable: true,
          autoMode,
        },
      })
      .catch(() => undefined)
  }

  return (
    <div class="flex flex-col gap-4 p-4">
      <div class="flex items-center justify-between gap-3">
        <div class="flex flex-col">
          <span class="text-13-medium text-v2-text-text-strong">{language.t("lead.mode.stage.plan")}</span>
          <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.lead.stage.planDescription")}</span>
        </div>
        <OmniRouteModelSelect
          models={omnirouteModels()}
          value={currentModel("plan")}
          allowUnset
          unsetLabel={defaultLabel("plan")}
          onChange={(model) => updateStageModel("plan", model)}
        />
      </div>

      <div class="flex items-center justify-between gap-3">
        <div class="flex flex-col">
          <span class="text-13-medium text-v2-text-text-strong">{language.t("lead.mode.stage.exec")}</span>
          <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.lead.stage.execDescription")}</span>
        </div>
        <OmniRouteModelSelect
          models={omnirouteModels()}
          value={currentModel("exec")}
          allowUnset
          unsetLabel={defaultLabel("exec")}
          onChange={(model) => updateStageModel("exec", model)}
        />
      </div>

      <div class="flex items-center justify-between gap-3">
        <div class="flex flex-col">
          <span class="text-13-medium text-v2-text-text-strong">{language.t("lead.mode.stage.review")}</span>
          <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.lead.stage.reviewDescription")}</span>
        </div>
        <OmniRouteModelSelect
          models={omnirouteModels()}
          value={currentModel("review")}
          allowUnset
          unsetLabel={defaultLabel("review")}
          onChange={(model) => updateStageModel("review", model)}
        />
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
    </div>
  )
}
