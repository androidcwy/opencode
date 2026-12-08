import type { ConfigEntry, ExperimentalConfigUpdateInput } from "@opencode/client/promise"
import { DEFAULT_MAX_RETRIES, DEFAULT_PROMPTS } from "@opencode/schema/lead"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Button } from "@opencode/ui/button"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { TextInput } from "@opencode/ui/text-input"
import { Predicate } from "effect"
import { createEffect, createMemo, createSignal, onCleanup, onMount, type Component, type JSX } from "solid-js"
import { useProviders } from "@/providers/catalog/providers"
import { OmniRouteModelSelect } from "@/providers/models/omniroute-select"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { formatServerError } from "@/runtime/server/errors"
import { globalConfigDocuments } from "@/settings/general/controllers"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"
import { showToast } from "@/shell/notifications/toast"
import "@/settings/settings.css"

type LeadSettings = {
  models: {
    plan?: Model.Ref
    exec?: Model.Ref
    review?: Model.Ref
  }
  prompts: {
    plan?: string
    exec?: string
    review?: string
  }
  max_retries?: number
  auto_mode?: boolean
}

type ModelSelectionInput = string | { providerID: string; model: string } | undefined

function parseModelSelection(value: ModelSelectionInput): Model.Ref | undefined {
  if (Predicate.isString(value)) {
    const slash = value.indexOf("/")

    if (slash <= 0) return undefined

    const providerID = value.slice(0, slash)
    const modelID = value.slice(slash + 1)

    return modelID ? { providerID: Provider.ID.make(providerID), id: Model.ID.make(modelID) } : undefined
  }

  if (Predicate.isObject(value)) {
    return { providerID: Provider.ID.make(value.providerID), id: Model.ID.make(value.model) }
  }

  return undefined
}

function extractLeadConfig(entries: readonly ConfigEntry[]): LeadSettings {
  const docs = globalConfigDocuments(entries)
  const models: LeadSettings["models"] = {}
  const prompts: LeadSettings["prompts"] = {}
  let maxRetries: number | undefined
  let autoMode: boolean | undefined

  for (const doc of docs) {
    const lead = doc.info.lead

    if (!lead) continue

    if (lead.models) {
      const plan = parseModelSelection(lead.models.plan)
      const exec = parseModelSelection(lead.models.exec)
      const review = parseModelSelection(lead.models.review)

      if (plan) models.plan = plan

      if (exec) models.exec = exec

      if (review) models.review = review
    }

    if (lead.prompts) {
      if (lead.prompts.plan !== undefined) prompts.plan = lead.prompts.plan

      if (lead.prompts.exec !== undefined) prompts.exec = lead.prompts.exec

      if (lead.prompts.review !== undefined) prompts.review = lead.prompts.review
    }

    if (lead.max_retries !== undefined) maxRetries = lead.max_retries

    if (lead.auto_mode !== undefined) autoMode = lead.auto_mode
  }

  return {
    models,
    prompts,
    max_retries: maxRetries,
    auto_mode: autoMode,
  }
}

export const SettingsLead: Component<{
  directory: string | undefined
  headerAction?: JSX.Element
}> = (props) => {
  const language = useLanguage()
  const serverSdk = useServerSDK()
  const providers = useProviders(() => props.directory)

  const [config, setConfig] = createSignal<LeadSettings>({ models: {}, prompts: {} })
  const [maxRetriesDraft, setMaxRetriesDraft] = createSignal(String(DEFAULT_MAX_RETRIES))
  const [planPrompt, setPlanPrompt] = createSignal<string>(DEFAULT_PROMPTS.plan)
  const [execPrompt, setExecPrompt] = createSignal<string>(DEFAULT_PROMPTS.exec)
  const [reviewPrompt, setReviewPrompt] = createSignal<string>(DEFAULT_PROMPTS.review)

  const omnirouteModels = createMemo(() => {
    const provider = providers.all().get("omniroute")

    if (!provider) return []

    return Object.values(provider.models)
      .map((item) => ({ id: item.id, name: item.name }))
      .sort((a, b) => a.name.localeCompare(b.name))
  })

  const loadConfig = async () => {
    const entries = await serverSdk.api.config.get().catch(() => [])
    const next = extractLeadConfig(entries)

    setConfig(next)
    setMaxRetriesDraft(String(next.max_retries ?? DEFAULT_MAX_RETRIES))
    setPlanPrompt(next.prompts.plan ?? DEFAULT_PROMPTS.plan)
    setExecPrompt(next.prompts.exec ?? DEFAULT_PROMPTS.exec)
    setReviewPrompt(next.prompts.review ?? DEFAULT_PROMPTS.review)
  }

  onMount(() => {
    void loadConfig()
    onCleanup(serverSdk.event.on("config.updated", () => void loadConfig()))
  })

  createEffect(() => {
    if (serverSdk.connection.status() === "connected") void loadConfig()
  })

  const patchLead = async (
    lead: NonNullable<ExperimentalConfigUpdateInput["lead"]>,
    toastKey: "settings.lead.toast.saved" | "settings.lead.toast.restored" = "settings.lead.toast.saved",
  ) => {
    const failed = await serverSdk.api.experimental.config.update({ lead }).then(
      () => undefined,
      (err: Error) => err,
    )

    if (failed !== undefined) {
      showToast({
        title: formatServerError(failed, language.t),
        variant: "error",
      })

      return
    }

    await loadConfig()
    showToast({
      title: language.t(toastKey),
      variant: "success",
    })
  }

  const updateModel = (stage: "plan" | "exec" | "review", model: Model.Ref | undefined) => {
    void patchLead({
      models: {
        [stage]: model ? `${model.providerID}/${model.id}` : null,
      },
    })
  }

  const commitMaxRetries = () => {
    const parsed = Number(maxRetriesDraft().trim())
    const normalized = Number.isFinite(parsed) ? Math.min(10, Math.max(0, Math.round(parsed))) : DEFAULT_MAX_RETRIES

    setMaxRetriesDraft(String(normalized))

    if (normalized === (config().max_retries ?? DEFAULT_MAX_RETRIES)) return

    void patchLead({ max_retries: normalized })
  }

  const commitPrompt = (stage: "plan" | "exec" | "review", value: string) => {
    const trimmed = value.trim()
    const current = config().prompts[stage] ?? DEFAULT_PROMPTS[stage]

    if (trimmed === current.trim()) return

    void patchLead({
      prompts: {
        [stage]: trimmed.length > 0 ? value : null,
      },
    })
  }

  const restoreDefaultPrompts = () => {
    setPlanPrompt(DEFAULT_PROMPTS.plan)
    setExecPrompt(DEFAULT_PROMPTS.exec)
    setReviewPrompt(DEFAULT_PROMPTS.review)
    void patchLead(
      { prompts: { plan: null, exec: null, review: null } },
      "settings.lead.toast.restored",
    )
  }

  return (
    <>
      <div class="settings-tab-header">
        <div class="settings-tab-header-row">
          <div class="flex min-w-0 flex-col gap-1">
            <h2 class="settings-tab-title">{language.t("settings.lead.title")}</h2>
            <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.lead.subtitle")}</span>
          </div>
          <div class="settings-tab-header-actions">{props.headerAction}</div>
        </div>
      </div>

      <div class="settings-tab-body settings-tab-body--sectioned">
        <div class="settings-section">
          <h3 class="settings-section-title">{language.t("settings.lead.modelsSection")}</h3>
          <SettingsList>
            <SettingsRow
              title={language.t("settings.lead.stage.plan")}
              description={language.t("settings.lead.stage.planDescription")}
            >
              <OmniRouteModelSelect
                models={omnirouteModels()}
                value={config().models.plan}
                allowUnset
                placeholder={language.t("settings.lead.modelPlaceholder")}
                onChange={(model) => updateModel("plan", model)}
              />
            </SettingsRow>
            <SettingsRow
              title={language.t("settings.lead.stage.exec")}
              description={language.t("settings.lead.stage.execDescription")}
            >
              <OmniRouteModelSelect
                models={omnirouteModels()}
                value={config().models.exec}
                allowUnset
                placeholder={language.t("settings.lead.modelPlaceholder")}
                onChange={(model) => updateModel("exec", model)}
              />
            </SettingsRow>
            <SettingsRow
              title={language.t("settings.lead.stage.review")}
              description={language.t("settings.lead.stage.reviewDescription")}
            >
              <OmniRouteModelSelect
                models={omnirouteModels()}
                value={config().models.review}
                allowUnset
                placeholder={language.t("settings.lead.modelPlaceholder")}
                onChange={(model) => updateModel("review", model)}
              />
            </SettingsRow>
          </SettingsList>
        </div>

        <div class="settings-section">
          <h3 class="settings-section-title">{language.t("settings.lead.flowSection")}</h3>
          <SettingsList>
            <SettingsRow
              title={language.t("settings.lead.defaultFlow")}
              description={language.t("settings.lead.defaultFlowDescription")}
            >
              <SegmentedControl
                value={config().auto_mode ? "auto" : "manual"}
                onChange={(value) => {
                  if (!value) return

                  void patchLead({ auto_mode: value === "auto" })
                }}
              >
                <SegmentedControlItem value="manual">{language.t("settings.lead.flow.manual")}</SegmentedControlItem>
                <SegmentedControlItem value="auto">{language.t("settings.lead.flow.auto")}</SegmentedControlItem>
              </SegmentedControl>
            </SettingsRow>
            <SettingsRow
              title={language.t("settings.lead.maxRetries")}
              description={language.t("settings.lead.maxRetriesDescription")}
            >
              <div class="w-[120px]">
                <TextInput
                  numeric
                  value={maxRetriesDraft()}
                  onInput={(e) => setMaxRetriesDraft(e.currentTarget.value)}
                  onBlur={commitMaxRetries}
                />
              </div>
            </SettingsRow>
          </SettingsList>
        </div>

        <div class="settings-section">
          <div class="flex items-center justify-between gap-2">
            <h3 class="settings-section-title">{language.t("settings.lead.promptsSection")}</h3>
            <Button size="small" variant="outline" onClick={restoreDefaultPrompts}>
              {language.t("settings.lead.restoreDefaults")}
            </Button>
          </div>
          <SettingsList>
            <SettingsRow align="start" title={language.t("settings.lead.prompt.plan")} description="">
              <textarea
                rows={4}
                class="w-[420px] max-w-full rounded-[6px] border border-[var(--v2-border-base)] bg-[var(--v2-surface-base)] p-2 text-12-regular text-v2-text-text-base"
                value={planPrompt()}
                onInput={(e) => setPlanPrompt(e.currentTarget.value)}
                onBlur={() => commitPrompt("plan", planPrompt())}
              />
            </SettingsRow>
            <SettingsRow align="start" title={language.t("settings.lead.prompt.exec")} description="">
              <textarea
                rows={4}
                class="w-[420px] max-w-full rounded-[6px] border border-[var(--v2-border-base)] bg-[var(--v2-surface-base)] p-2 text-12-regular text-v2-text-text-base"
                value={execPrompt()}
                onInput={(e) => setExecPrompt(e.currentTarget.value)}
                onBlur={() => commitPrompt("exec", execPrompt())}
              />
            </SettingsRow>
            <SettingsRow align="start" title={language.t("settings.lead.prompt.review")} description="">
              <textarea
                rows={4}
                class="w-[420px] max-w-full rounded-[6px] border border-[var(--v2-border-base)] bg-[var(--v2-surface-base)] p-2 text-12-regular text-v2-text-text-base"
                value={reviewPrompt()}
                onInput={(e) => setReviewPrompt(e.currentTarget.value)}
                onBlur={() => commitPrompt("review", reviewPrompt())}
              />
            </SettingsRow>
          </SettingsList>
        </div>
      </div>
    </>
  )
}
