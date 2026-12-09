import type { ConfigEntry, ExperimentalConfigUpdateInput } from "@opencode/client/promise"
import { DEFAULT_MAX_RETRIES, DEFAULT_PROMPTS, type Lead } from "@opencode/schema/lead"
import type { Model } from "@opencode/schema/model"
import { Badge } from "@opencode/ui/badge"
import { Button } from "@opencode/ui/button"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { Switch } from "@opencode/ui/switch"
import { TextInput } from "@opencode/ui/text-input"
import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, type Component, type JSX } from "solid-js"
import { useProviders } from "@/providers/catalog/providers"
import {
  collectStageModelOptions,
  formatConfigModelString,
  parseConfigModelRef,
  recommendLeadPresetCombo,
} from "@/providers/models/lead-state"
import { LeadModelSelect } from "@/providers/models/omniroute-select"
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
  preset?: Lead.FlowPreset
  allow_plan_subagents?: boolean
  verify_commands?: string[]
}

function projectConfigDocuments(entries: readonly ConfigEntry[]) {
  const boundary = entries.findIndex((entry) => entry.type === "directory")

  if (boundary === -1) return []

  return entries
    .slice(boundary + 1)
    .filter((entry): entry is Extract<ConfigEntry, { type: "document" }> => entry.type === "document")
}

function extractLeadConfig(entries: readonly ConfigEntry[], scope: "global" | "project"): LeadSettings {
  const docs = scope === "project" ? projectConfigDocuments(entries) : globalConfigDocuments(entries)
  const models: LeadSettings["models"] = {}
  const prompts: LeadSettings["prompts"] = {}
  let maxRetries: number | undefined
  let autoMode: boolean | undefined
  let preset: Lead.FlowPreset | undefined
  let allowPlanSubagents: boolean | undefined
  let verifyCommands: string[] | undefined

  for (const doc of docs) {
    const lead = doc.info.lead

    if (!lead) continue

    if (lead.models) {
      const plan = parseConfigModelRef(lead.models.plan)
      const exec = parseConfigModelRef(lead.models.exec)
      const review = parseConfigModelRef(lead.models.review)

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

    if (lead.preset !== undefined) preset = lead.preset

    if (lead.allow_plan_subagents !== undefined) allowPlanSubagents = lead.allow_plan_subagents

    if (lead.verify_commands !== undefined) verifyCommands = [...lead.verify_commands]
  }

  return {
    models,
    prompts,
    max_retries: maxRetries,
    auto_mode: autoMode,
    preset,
    allow_plan_subagents: allowPlanSubagents,
    verify_commands: verifyCommands,
  }
}

function renderSamplePrompt(template: string, stage: Lead.Stage, maxRetries: number) {
  return template
    .replaceAll("{{stage}}", stage)
    .replaceAll("{{goal}}", "Refactor auth refresh flow and add unit tests")
    .replaceAll("{{plan}}", "1. Update token refresh helper\n2. Add unit tests")
    .replaceAll("{{review}}", "1. Handle expired refresh token branch")
    .replaceAll("{{retryCount}}", "1")
    .replaceAll("{{maxRetries}}", String(maxRetries))
}

export const SettingsLead: Component<{
  directory: string | undefined
  headerAction?: JSX.Element
}> = (props) => {
  const language = useLanguage()
  const serverSdk = useServerSDK()
  const providers = useProviders(() => props.directory)

  const [scope, setScope] = createSignal<"global" | "project">("global")
  const [config, setConfig] = createSignal<LeadSettings>({ models: {}, prompts: {} })
  const [maxRetriesDraft, setMaxRetriesDraft] = createSignal(String(DEFAULT_MAX_RETRIES))
  const [verifyCommandsDraft, setVerifyCommandsDraft] = createSignal("")
  const [activePromptStage, setActivePromptStage] = createSignal<Lead.Stage>("plan")
  const [previewPrompt, setPreviewPrompt] = createSignal(false)
  const [planPrompt, setPlanPrompt] = createSignal<string>(DEFAULT_PROMPTS.plan)
  const [execPrompt, setExecPrompt] = createSignal<string>(DEFAULT_PROMPTS.exec)
  const [reviewPrompt, setReviewPrompt] = createSignal<string>(DEFAULT_PROMPTS.review)

  const stageModelOptions = createMemo(() => collectStageModelOptions(providers))

  const loadConfig = async (targetScope = scope()) => {
    const entries = await serverSdk.api.config.get().catch(() => [])
    const next = extractLeadConfig(entries, targetScope)

    setConfig(next)
    setMaxRetriesDraft(String(next.max_retries ?? DEFAULT_MAX_RETRIES))
    setVerifyCommandsDraft((next.verify_commands ?? []).join(", "))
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
    const failed = await serverSdk.api.experimental.config
      .update({
        scope: scope() === "project" && props.directory ? "project" : undefined,
        lead,
      })
      .then(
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
        [stage]: model ? formatConfigModelString(model) : null,
      },
    })
  }

  const applyRoleCombo = (kind: "quality" | "balanced" | "fast") => {
    const combo = recommendLeadPresetCombo(stageModelOptions(), kind)
    void patchLead({
      models: {
        plan: combo.plan ? formatConfigModelString(combo.plan) : null,
        exec: combo.exec ? formatConfigModelString(combo.exec) : null,
        review: combo.review ? formatConfigModelString(combo.review) : null,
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

  const commitVerifyCommands = () => {
    const list = verifyCommandsDraft()
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)

    const current = (config().verify_commands ?? []).join(", ")
    const nextText = list.join(", ")
    setVerifyCommandsDraft(nextText)

    if (nextText === current) return

    void patchLead({ verify_commands: list.length > 0 ? list : null })
  }

  const promptValue = (stage: Lead.Stage) => {
    if (stage === "plan") return planPrompt()

    if (stage === "exec") return execPrompt()

    return reviewPrompt()
  }

  const setPromptValue = (stage: Lead.Stage, value: string) => {
    if (stage === "plan") {
      setPlanPrompt(value)

      return
    }

    if (stage === "exec") {
      setExecPrompt(value)

      return
    }

    setReviewPrompt(value)
  }

  const isDirty = (stage: Lead.Stage, value: string) => {
    const saved = config().prompts[stage] ?? DEFAULT_PROMPTS[stage]

    return value.trim() !== saved.trim()
  }

  const commitPrompt = (stage: Lead.Stage, value: string) => {
    const trimmed = value.trim()

    if (!isDirty(stage, value)) return

    void patchLead({
      prompts: {
        [stage]: trimmed.length > 0 ? value : null,
      },
    })
  }

  const restoreStagePrompt = (stage: Lead.Stage) => {
    setPromptValue(stage, DEFAULT_PROMPTS[stage])
    void patchLead({ prompts: { [stage]: null } }, "settings.lead.toast.restored")
  }

  const restoreDefaultPrompts = () => {
    setPlanPrompt(DEFAULT_PROMPTS.plan)
    setExecPrompt(DEFAULT_PROMPTS.exec)
    setReviewPrompt(DEFAULT_PROMPTS.review)
    void patchLead({ prompts: { plan: null, exec: null, review: null } }, "settings.lead.toast.restored")
  }

  const copyJsoncConfig = async () => {
    const current = config()
    const models: Record<string, string> = {}

    if (current.models.plan) models.plan = formatConfigModelString(current.models.plan)

    if (current.models.exec) models.exec = formatConfigModelString(current.models.exec)

    if (current.models.review) models.review = formatConfigModelString(current.models.review)

    const snippet = JSON.stringify(
      {
        lead: {
          preset: current.preset ?? "standard",
          auto_mode: current.auto_mode ?? false,
          max_retries: current.max_retries ?? DEFAULT_MAX_RETRIES,
          allow_plan_subagents: current.allow_plan_subagents ?? true,
          models: Object.keys(models).length > 0 ? models : undefined,
          verify_commands: current.verify_commands?.length ? current.verify_commands : undefined,
        },
      },
      null,
      2,
    )

    if (typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(snippet).catch(() => undefined)
      showToast({ title: language.t("settings.lead.toast.copiedJsonc"), variant: "success" })
    }
  }

  const activeStage = () => activePromptStage()
  const activePrompt = () => promptValue(activeStage())

  return (
    <>
      <div class="settings-tab-header">
        <div class="settings-tab-header-row">
          <div class="flex min-w-0 flex-col gap-1">
            <h2 class="settings-tab-title">{language.t("settings.lead.title")}</h2>
            <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.lead.subtitle")}</span>
          </div>
          <div class="settings-tab-header-actions">
            <Button size="small" variant="outline" onClick={() => void copyJsoncConfig()}>
              {language.t("settings.lead.copyJsonc")}
            </Button>
            {props.headerAction}
          </div>
        </div>
      </div>

      <div class="settings-tab-body settings-tab-body--sectioned">
        <Show when={props.directory}>
          <div class="settings-section">
            <SettingsList>
              <SettingsRow
                title={language.t("settings.lead.scope.label")}
                description={language.t("settings.lead.scope.description")}
              >
                <SegmentedControl
                  value={scope()}
                  onChange={(value) => {
                    if (value !== "global" && value !== "project") return

                    setScope(value)
                    void loadConfig(value)
                  }}
                >
                  <SegmentedControlItem value="global">{language.t("settings.lead.scope.global")}</SegmentedControlItem>
                  <SegmentedControlItem value="project">{language.t("settings.lead.scope.project")}</SegmentedControlItem>
                </SegmentedControl>
              </SettingsRow>
            </SettingsList>
          </div>
        </Show>

        <div class="settings-section">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="settings-section-title">{language.t("settings.lead.modelsSection")}</h3>
            <Show when={stageModelOptions().length > 0}>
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
            </Show>
          </div>
          <SettingsList>
            <SettingsRow
              title={language.t("settings.lead.stage.plan")}
              description={language.t("settings.lead.stage.planDescription")}
            >
              <LeadModelSelect
                stage="plan"
                models={stageModelOptions()}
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
              <LeadModelSelect
                stage="exec"
                models={stageModelOptions()}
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
              <LeadModelSelect
                stage="review"
                models={stageModelOptions()}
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
              title={language.t("settings.lead.defaultPreset")}
              description={language.t("settings.lead.defaultPresetDescription")}
            >
              <SegmentedControl
                value={config().preset ?? "standard"}
                onChange={(value) => {
                  if (value === "standard" || value === "fast" || value === "direct") {
                    void patchLead({ preset: value })
                  }
                }}
              >
                <SegmentedControlItem value="standard">{language.t("lead.mode.preset.standard")}</SegmentedControlItem>
                <SegmentedControlItem value="fast">{language.t("lead.mode.preset.fast")}</SegmentedControlItem>
                <SegmentedControlItem value="direct">{language.t("lead.mode.preset.direct")}</SegmentedControlItem>
              </SegmentedControl>
            </SettingsRow>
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
          <h3 class="settings-section-title">{language.t("settings.lead.permissionsSection")}</h3>
          <SettingsList>
            <SettingsRow
              title={language.t("settings.lead.allowPlanSubagents")}
              description={language.t("settings.lead.allowPlanSubagentsDescription")}
            >
              <Switch
                checked={config().allow_plan_subagents ?? true}
                hideLabel
                onChange={(checked) => void patchLead({ allow_plan_subagents: checked })}
              >
                {language.t("settings.lead.allowPlanSubagents")}
              </Switch>
            </SettingsRow>
            <SettingsRow
              title={language.t("settings.lead.verifyCommands")}
              description={language.t("settings.lead.verifyCommandsDescription")}
            >
              <div class="w-[320px] max-w-full">
                <TextInput
                  value={verifyCommandsDraft()}
                  placeholder={language.t("settings.lead.verifyCommandsPlaceholder")}
                  onInput={(e) => setVerifyCommandsDraft(e.currentTarget.value)}
                  onBlur={commitVerifyCommands}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitVerifyCommands()
                  }}
                />
              </div>
            </SettingsRow>
          </SettingsList>
        </div>

        <div class="settings-section">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-col gap-0.5">
              <h3 class="settings-section-title">{language.t("settings.lead.promptsSection")}</h3>
              <span class="text-11-regular text-v2-text-text-faint">{language.t("settings.lead.promptsHint")}</span>
            </div>
            <Button size="small" variant="outline" onClick={restoreDefaultPrompts}>
              {language.t("settings.lead.restoreDefaults")}
            </Button>
          </div>
          <div class="flex flex-col gap-3 rounded-[10px] border border-[var(--v2-border-subtle)] bg-[var(--v2-surface-layer-1)] p-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                value={activeStage()}
                onChange={(value) => {
                  if (value === "plan" || value === "exec" || value === "review") setActivePromptStage(value)
                }}
              >
                <SegmentedControlItem value="plan">{language.t("lead.mode.stage.plan")}</SegmentedControlItem>
                <SegmentedControlItem value="exec">{language.t("lead.mode.stage.exec")}</SegmentedControlItem>
                <SegmentedControlItem value="review">{language.t("lead.mode.stage.review")}</SegmentedControlItem>
              </SegmentedControl>
              <Button size="small" variant="outline" onClick={() => setPreviewPrompt((prev) => !prev)}>
                {previewPrompt() ? language.t("settings.lead.editPrompt") : language.t("settings.lead.previewPrompt")}
              </Button>
            </div>

            <Show
              when={!previewPrompt()}
              fallback={
                <pre class="max-h-[280px] overflow-y-auto whitespace-pre-wrap break-words rounded-[6px] border border-[var(--v2-border-subtle)] bg-[var(--v2-surface-base)] p-3 font-mono text-12-regular leading-5 text-v2-text-text-base">
                  {renderSamplePrompt(activePrompt(), activeStage(), config().max_retries ?? DEFAULT_MAX_RETRIES)}
                </pre>
              }
            >
              <textarea
                rows={9}
                class="w-full resize-y rounded-[6px] border border-[var(--v2-border-base)] bg-[var(--v2-surface-base)] p-2.5 font-mono text-12-regular leading-5 text-v2-text-text-base"
                value={activePrompt()}
                onInput={(e) => setPromptValue(activeStage(), e.currentTarget.value)}
              />
            </Show>

            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <Show when={isDirty(activeStage(), activePrompt())}>
                  <Badge variant="accent">{language.t("settings.lead.unsaved")}</Badge>
                </Show>
              </div>
              <div class="flex items-center gap-2">
                <Button size="small" variant="ghost-muted" onClick={() => restoreStagePrompt(activeStage())}>
                  {language.t("settings.lead.restoreStage")}
                </Button>
                <Button
                  size="small"
                  variant="submit"
                  disabled={!isDirty(activeStage(), activePrompt())}
                  onClick={() => commitPrompt(activeStage(), activePrompt())}
                >
                  {language.t("settings.lead.savePrompt")}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
