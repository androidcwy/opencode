import type { SessionInfo } from "@opencode/client/promise"
import { Lead } from "@opencode/schema/lead"
import { Model } from "@opencode/schema/model"
import { Badge } from "@opencode/ui/badge"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Keybind } from "@opencode/ui/keybind"
import { Popover } from "@opencode/ui/popover"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { TextInput } from "@opencode/ui/text-input"
import { Tooltip } from "@opencode/ui/tooltip"
import { makeEventListener } from "@solid-primitives/event-listener"
import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Component } from "solid-js"
import { useProviders } from "@/providers/catalog/providers"
import {
  clearLeadDraftModels,
  collectStageModelOptions,
  getLeadDraft,
  readSessionLeadState,
  setLeadDraftAutoMode,
  setLeadDraftPreset,
  setLeadDraftStageModel,
  shortLeadModelLabel,
  summarizeLeadTelemetry,
} from "@/providers/models/lead-state"
import { LeadModelSelect } from "@/providers/models/omniroute-select"
import { useLocal } from "@/providers/models/selection"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import { formatServerError } from "@/runtime/server/errors"
import { showToast } from "@/shell/notifications/toast"

const STAGES: readonly Lead.Stage[] = ["plan", "exec", "review"]

function stageLabelKey(stage: Lead.Stage) {
  if (stage === "plan") return "lead.mode.stage.plan" as const

  if (stage === "exec") return "lead.mode.stage.exec" as const

  return "lead.mode.stage.review" as const
}

function statusLabelKey(status: Lead.Status) {
  if (status === "running_plan") return "lead.mode.status.planning" as const

  if (status === "awaiting_plan_confirm") return "lead.mode.status.awaitingPlanConfirm" as const

  if (status === "running_exec") return "lead.mode.status.executing" as const

  if (status === "running_review") return "lead.mode.status.reviewing" as const

  if (status === "awaiting_review_action") return "lead.mode.status.awaitingReviewAction" as const

  if (status === "completed") return "lead.mode.status.completed" as const

  if (status === "stopped") return "lead.mode.status.stopped" as const

  if (status === "failed") return "lead.mode.status.failed" as const

  return "lead.mode.status.idle" as const
}

function stageStepState(lead: Lead.SessionState | undefined, stage: Lead.Stage) {
  if (!lead) return "pending" as const

  if (lead.skippedStages?.includes(stage)) return "skipped" as const

  const preset = lead.preset ?? "standard"

  if (preset === "fast" && stage === "review") return "skipped" as const

  if (preset === "direct" && stage === "plan") return "skipped" as const

  const index = STAGES.indexOf(stage)
  const current = lead.currentStage
  const currentIndex = current ? STAGES.indexOf(current) : -1

  if (lead.status === "completed") return "done" as const

  if (lead.status === "failed" && (lead.failedStage ?? current) === stage) return "failed" as const

  if (
    (lead.status === "running_plan" && stage === "plan") ||
    (lead.status === "running_exec" && stage === "exec") ||
    (lead.status === "running_review" && stage === "review") ||
    (lead.status === "awaiting_plan_confirm" && stage === "plan") ||
    (lead.status === "awaiting_review_action" && stage === "review")
  ) {
    return "active" as const
  }

  if (currentIndex > index) return "done" as const

  return "pending" as const
}

function formatDuration(ms: number) {
  const sec = Math.max(0, Math.round(ms / 1000))

  if (sec < 60) return `${sec}s`

  const min = Math.floor(sec / 60)
  const rem = sec % 60

  return rem > 0 ? `${min}m${rem}s` : `${min}m`
}

function formatTimer(ms: number) {
  const sec = Math.max(0, Math.floor(ms / 1000))
  const min = Math.floor(sec / 60)
  const rem = sec % 60

  return `${String(min).padStart(2, "0")}:${String(rem).padStart(2, "0")}`
}

function formatCost(cost: number) {
  if (cost <= 0) return "$0"

  if (cost < 0.01) return `$${cost.toFixed(4)}`

  return `$${cost.toFixed(2)}`
}

export const SessionLeadBar: Component<{
  sessionID: string | undefined
  info: SessionInfo | undefined
  working: boolean
  onFocusPrompt: () => void
  onRevealMessage?: (messageID: string) => void
}> = (props) => {
  const language = useLanguage()
  const local = useLocal()
  const data = useData()
  const serverSdk = useServerSDK()
  const providers = useProviders(() => props.info?.location.directory)
  const [busy, setBusy] = createSignal(false)
  const [now, setNow] = createSignal(Date.now())
  const [configOpen, setConfigOpen] = createSignal(false)
  const [planFeedback, setPlanFeedback] = createSignal("")
  const [reviseOpen, setReviseOpen] = createSignal(false)
  const [reviewFeedback, setReviewFeedback] = createSignal("")
  let reviseInputRef: HTMLInputElement | undefined

  const leadState = createMemo(() => readSessionLeadState(props.info?.metadata))

  const visible = createMemo(() => !!leadState()?.enabled || local.agent.current()?.name === "lead")

  const stageModelOptions = createMemo(() => collectStageModelOptions(providers))

  const effectiveAutoMode = () => leadState()?.autoMode ?? getLeadDraft().autoMode ?? false
  const effectivePreset = (): Lead.FlowPreset => leadState()?.preset ?? getLeadDraft().preset ?? "standard"
  const effectiveModels = () => leadState()?.models ?? getLeadDraft().models
  const telemetry = createMemo(() => summarizeLeadTelemetry(leadState()))
  const currentStatus = () => leadState()?.status ?? "idle"

  const isRunning = () =>
    currentStatus() === "running_plan" || currentStatus() === "running_exec" || currentStatus() === "running_review"

  createEffect(() => {
    if (!isRunning()) return

    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    onCleanup(() => clearInterval(timer))
  })

  const liveElapsed = createMemo(() => {
    if (!isRunning()) return undefined

    const startedAt = leadState()?.stageStartedAt

    if (!startedAt) return undefined

    return formatTimer(now() - startedAt)
  })

  const liveToolActivity = createMemo(() => {
    if (!isRunning() || !props.sessionID) return undefined

    const messages = data.session.message.list(props.sessionID)
    const latest = messages.findLast((item) => item.type === "assistant")

    if (!latest || latest.type !== "assistant") return undefined

    const runningTool = latest.content.findLast((part) => part.type === "tool" && part.state.status === "running")

    if (!runningTool || runningTool.type !== "tool") return undefined

    return `${runningTool.name}…`
  })

  type LeadActionPayload = Parameters<typeof serverSdk.api.experimental.lead.action>[0]["payload"]

  const sendAction = async (payload: LeadActionPayload) => {
    const id = props.sessionID

    if (!id || busy()) return

    setBusy(true)

    const failed = await serverSdk.api.experimental.lead
      .action({ sessionID: id, payload })
      .then(
        () => undefined,
        (err: Error) => err,
      )

    setBusy(false)

    if (failed !== undefined) {
      showToast({
        title: formatServerError(failed, language.t),
        variant: "error",
      })
    }
  }

  const updateAllModels = (models: Partial<Record<Lead.Stage, Model.Ref | null>>) => {
    if (models.plan !== undefined) setLeadDraftStageModel("plan", models.plan ?? undefined)

    if (models.exec !== undefined) setLeadDraftStageModel("exec", models.exec ?? undefined)

    if (models.review !== undefined) setLeadDraftStageModel("review", models.review ?? undefined)

    if (!props.sessionID) return

    void sendAction({
      type: "update_state",
      enable: true,
      models,
    })
  }

  const updateStageModel = (stage: Lead.Stage, model: Model.Ref | undefined) => {
    updateAllModels({ [stage]: model ?? null })
  }

  const updateFlowMode = (autoMode: boolean) => {
    setLeadDraftAutoMode(autoMode)

    if (!props.sessionID) return

    void sendAction({ type: "update_state", autoMode })
  }

  const updatePreset = (preset: Lead.FlowPreset) => {
    setLeadDraftPreset(preset)

    if (!props.sessionID) return

    void sendAction({ type: "update_state", preset })
  }

  const syncExecToAll = () => {
    const execModel = effectiveModels().exec

    if (!execModel) return

    updateAllModels({ plan: execModel, exec: execModel, review: execModel })
    setConfigOpen(false)
  }

  const swapPlanReview = () => {
    const plan = effectiveModels().plan ?? null
    const review = effectiveModels().review ?? null
    updateAllModels({ plan: review, review: plan })
    setConfigOpen(false)
  }

  const resetOverrides = () => {
    clearLeadDraftModels()
    updateAllModels({ plan: null, exec: null, review: null })
    setConfigOpen(false)
  }

  const submitPlanRevision = () => {
    const feedback = planFeedback().trim()

    if (!feedback) {
      props.onFocusPrompt()

      return
    }

    setPlanFeedback("")
    setReviseOpen(false)
    void sendAction({ type: "revise_plan", feedback })
  }

  const submitSendBackExec = () => {
    const feedback = reviewFeedback().trim()
    setReviewFeedback("")
    void sendAction({ type: "send_back_exec", feedback: feedback || undefined })
  }

  // Keyboard shortcuts for Lead checkpoints and stage jumping (Alt+1/2/3, Mod+Enter).
  makeEventListener(window, "keydown", (event: KeyboardEvent) => {
    if (!visible() || busy()) return

    if (event.altKey && !event.metaKey && !event.ctrlKey) {
      const stageIndex = ["1", "2", "3"].indexOf(event.key)

      if (stageIndex >= 0) {
        const targetStage = STAGES[stageIndex]
        const msgId = leadState()?.stageMessageIDs?.[targetStage]

        if (msgId && props.onRevealMessage) {
          event.preventDefault()
          props.onRevealMessage(msgId)
        }
      }

      return
    }

    const active = document.activeElement

    const typingInOtherField =
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      (active instanceof HTMLElement && active.isContentEditable && (active.textContent?.trim().length ?? 0) > 0)

    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !typingInOtherField) {
      if (currentStatus() === "awaiting_plan_confirm") {
        event.preventDefault()
        void sendAction({ type: "confirm_plan" })
      } else if (currentStatus() === "awaiting_review_action") {
        event.preventDefault()
        void sendAction({ type: "accept_review" })
      }
    }
  })

  const activeStage = (): Lead.Stage => leadState()?.failedStage ?? leadState()?.currentStage ?? "plan"

  const telemetryTooltip = createMemo(() => {
    const summary = telemetry()

    if (!summary) return ""

    return summary.records
      .map(
        (rec) =>
          `${language.t(stageLabelKey(rec.stage))}: ${formatDuration(rec.durationMs ?? 0)}${
            rec.cost ? ` · ${formatCost(rec.cost)}` : ""
          }`,
      )
      .join(" | ")
  })

  return (
    <Show when={visible()}>
      <div class="@container mb-2 flex flex-col gap-2 rounded-[10px] border border-[var(--v2-border-subtle)] bg-[var(--v2-surface-layer-1)] px-3 py-2 text-12-regular">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex min-w-0 flex-wrap items-center gap-1.5">
            <For each={STAGES}>
              {(stage, idx) => {
                const state = () => stageStepState(leadState(), stage)
                const messageID = () => leadState()?.stageMessageIDs?.[stage]

                const modelName = () =>
                  shortLeadModelLabel(
                    effectiveModels()[stage],
                    providers.all(),
                    language.t("lead.mode.unsetModel"),
                  )

                return (
                  <>
                    <Show when={idx() > 0}>
                      <Icon name="chevron-right" size="small" class="opacity-40" />
                    </Show>
                    <div
                      class="flex items-center gap-1 rounded-[7px] border px-1.5 py-0.5 text-11-medium transition-colors"
                      classList={{
                        "border-[var(--v2-border-strong)] bg-[var(--v2-surface-active)] text-v2-text-text-strong":
                          state() === "active",
                        "border-[var(--v2-state-border-critical)] bg-[var(--v2-state-bg-critical-subtle)] text-[var(--v2-state-fg-critical)]":
                          state() === "failed",
                        "border-[var(--v2-border-subtle)] text-v2-text-text-base": state() === "done",
                        "border-transparent text-v2-text-text-muted": state() === "pending",
                        "border-transparent text-v2-text-text-faint opacity-60 line-through": state() === "skipped",
                      }}
                    >
                      <Show when={state() === "active" && isRunning()}>
                        <span class="size-1.5 shrink-0 animate-pulse rounded-full bg-current" />
                      </Show>
                      <Show
                        when={props.onRevealMessage ? messageID() : undefined}
                        fallback={
                          <span class="flex items-center gap-1">
                            <Show when={state() === "done"}>
                              <Icon name="check" size="small" />
                            </Show>
                            <span>{language.t(stageLabelKey(stage))}</span>
                          </span>
                        }
                      >
                        {(id) => (
                          <Tooltip
                            placement="top"
                            value={language.t("lead.mode.action.jumpStage", {
                              stage: language.t(stageLabelKey(stage)),
                            })}
                          >
                            <button
                              type="button"
                              class="flex items-center gap-1 hover:underline"
                              onClick={() => props.onRevealMessage?.(id())}
                            >
                              <Show when={state() === "done"}>
                                <Icon name="check" size="small" />
                              </Show>
                              <span>{language.t(stageLabelKey(stage))}</span>
                            </button>
                          </Tooltip>
                        )}
                      </Show>
                      <Show when={state() !== "skipped"}>
                        <span
                          classList={{
                            "hidden @[560px]:inline": state() !== "active",
                            inline: state() === "active",
                          }}
                        >
                          <LeadModelSelect
                            stage={stage}
                            size="small"
                            models={stageModelOptions()}
                            value={effectiveModels()[stage]}
                            allowUnset
                            triggerLabel={modelName()}
                            class="!h-5 !min-w-0 !border-transparent !bg-transparent !px-1 !py-0 !text-11-regular opacity-80 hover:opacity-100"
                            onChange={(model) => updateStageModel(stage, model)}
                          />
                        </span>
                      </Show>
                    </div>
                  </>
                )
              }}
            </For>

            <Show when={liveElapsed()}>
              {(elapsed) => (
                <span class="tabular-nums text-11-medium text-v2-text-text-muted">
                  {elapsed()}
                  <Show when={liveToolActivity()}>
                    {(tool) => <span class="hidden @[560px]:inline"> · {tool()}</span>}
                  </Show>
                </span>
              )}
            </Show>
          </div>

          <div class="flex shrink-0 items-center gap-1.5">
            <Show when={telemetry()}>
              {(summary) => (
                <Tooltip placement="top" value={telemetryTooltip()}>
                  <Badge variant="neutral" class="hidden @[480px]:inline-flex tabular-nums">
                    {language.t("lead.mode.metrics.summary", {
                      duration: formatDuration(summary().durationMs),
                      cost: formatCost(summary().cost),
                    })}
                  </Badge>
                </Tooltip>
              )}
            </Show>

            <Badge
              variant={
                currentStatus() === "failed"
                  ? "danger"
                  : currentStatus() === "completed" ||
                      currentStatus() === "awaiting_plan_confirm" ||
                      currentStatus() === "awaiting_review_action"
                    ? "accent"
                    : "neutral"
              }
            >
              {language.t(statusLabelKey(currentStatus()))}
            </Badge>

            <Show when={(leadState()?.retryCount ?? 0) > 0}>
              <Badge variant="neutral">
                {language.t("lead.mode.retryCount", {
                  count: leadState()?.retryCount ?? 0,
                  max: leadState()?.maxRetries ?? Lead.DEFAULT_MAX_RETRIES,
                })}
              </Badge>
            </Show>

            <Show when={leadState()?.reviewVerdict}>
              {(verdict) => (
                <Badge variant={verdict() === "APPROVED" ? "accent" : "danger"}>
                  {verdict() === "APPROVED"
                    ? language.t("lead.mode.verdict.approved")
                    : language.t("lead.mode.verdict.changesRequested")}
                </Badge>
              )}
            </Show>

            <Show when={props.working || isRunning()}>
              <Button size="small" variant="ghost-muted" disabled={busy()} onClick={() => void sendAction({ type: "stop" })}>
                {language.t("lead.mode.action.stop")}
              </Button>
            </Show>

            <Popover
              open={configOpen()}
              onOpenChange={setConfigOpen}
              placement="top-end"
              gutter={6}
              class="w-[310px] max-w-[90vw] p-3"
              triggerAs={Button}
              triggerProps={{
                size: "small",
                variant: "ghost-muted",
                "aria-label": language.t("lead.mode.settings"),
              }}
              trigger={<Icon name="sliders" size="small" />}
            >
              <div class="flex flex-col gap-3">
                <div class="flex flex-col gap-1.5">
                  <span class="text-11-medium text-v2-text-text-muted">{language.t("lead.mode.flow.label")}</span>
                  <SegmentedControl
                    value={effectiveAutoMode() ? "auto" : "manual"}
                    onChange={(value) => {
                      if (!value) return

                      updateFlowMode(value === "auto")
                    }}
                  >
                    <SegmentedControlItem value="manual">{language.t("lead.mode.flow.manual")}</SegmentedControlItem>
                    <SegmentedControlItem value="auto">{language.t("lead.mode.flow.auto")}</SegmentedControlItem>
                  </SegmentedControl>
                </div>

                <div class="flex flex-col gap-1.5">
                  <span class="text-11-medium text-v2-text-text-muted">{language.t("lead.mode.preset.label")}</span>
                  <SegmentedControl
                    value={effectivePreset()}
                    onChange={(value) => {
                      if (value === "standard" || value === "fast" || value === "direct") updatePreset(value)
                    }}
                  >
                    <SegmentedControlItem value="standard">{language.t("lead.mode.preset.standard")}</SegmentedControlItem>
                    <SegmentedControlItem value="fast">{language.t("lead.mode.preset.fast")}</SegmentedControlItem>
                    <SegmentedControlItem value="direct">{language.t("lead.mode.preset.direct")}</SegmentedControlItem>
                  </SegmentedControl>
                </div>

                <div class="flex flex-col gap-1 border-t border-[var(--v2-border-subtle)] pt-2">
                  <Button size="small" variant="ghost-muted" class="!justify-start" onClick={syncExecToAll}>
                    {language.t("lead.mode.syncExecAll")}
                  </Button>
                  <Button size="small" variant="ghost-muted" class="!justify-start" onClick={swapPlanReview}>
                    {language.t("lead.mode.swapPlanReview")}
                  </Button>
                  <Button size="small" variant="ghost-muted" class="!justify-start" onClick={resetOverrides}>
                    {language.t("lead.mode.resetOverrides")}
                  </Button>
                </div>
              </div>
            </Popover>
          </div>
        </div>

        <Show when={leadState()?.error && currentStatus() === "failed"}>
          <div class="rounded-[6px] border border-[var(--v2-state-border-critical)] bg-[var(--v2-state-bg-critical-subtle)] px-2.5 py-1.5 text-11-regular text-[var(--v2-state-fg-critical)]">
            {leadState()?.error}
          </div>
        </Show>

        <Show
          when={
            currentStatus() === "awaiting_plan_confirm" ||
            currentStatus() === "awaiting_review_action" ||
            currentStatus() === "failed" ||
            currentStatus() === "stopped"
          }
        >
          <div class="flex flex-col gap-2 border-t border-[var(--v2-border-subtle)] pt-2">
            <div class="flex flex-wrap items-center gap-2">
              <Show when={currentStatus() === "awaiting_plan_confirm"}>
                <Button size="small" variant="submit" disabled={busy()} onClick={() => void sendAction({ type: "confirm_plan" })}>
                  <span>{language.t("lead.mode.action.confirmExec")}</span>
                  <Keybind keys={["mod", "↵"]} variant="neutral" />
                </Button>
                <Button
                  size="small"
                  variant="outline"
                  disabled={busy()}
                  onClick={() => {
                    setReviseOpen((prev) => !prev)
                    queueMicrotask(() => reviseInputRef?.focus())
                  }}
                >
                  {language.t("lead.mode.action.revisePlan")}
                </Button>
                <Button size="small" variant="ghost-muted" disabled={busy()} onClick={() => void sendAction({ type: "stop" })}>
                  {language.t("lead.mode.action.stop")}
                </Button>
              </Show>

              <Show when={currentStatus() === "awaiting_review_action"}>
                <div class="min-w-[180px] flex-1">
                  <TextInput
                    appearance="small"
                    value={reviewFeedback()}
                    placeholder={language.t("lead.mode.reviewFeedbackPlaceholder")}
                    onInput={(e) => setReviewFeedback(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.isComposing) {
                        e.preventDefault()
                        submitSendBackExec()
                      }
                    }}
                  />
                </div>
                <Button size="small" variant="submit" disabled={busy()} onClick={submitSendBackExec}>
                  {language.t("lead.mode.action.sendBackExec")}
                </Button>
                <Button
                  size="small"
                  variant="outline"
                  disabled={busy()}
                  onClick={() => void sendAction({ type: "accept_review" })}
                >
                  <span>{language.t("lead.mode.action.acceptReview")}</span>
                  <Keybind keys={["mod", "↵"]} variant="neutral" />
                </Button>
                <Button
                  size="small"
                  variant="ghost-muted"
                  disabled={busy()}
                  onClick={() => void sendAction({ type: "back_to_plan" })}
                >
                  {language.t("lead.mode.action.backToPlan")}
                </Button>
              </Show>

              <Show when={currentStatus() === "stopped"}>
                <Button size="small" variant="submit" disabled={busy()} onClick={() => void sendAction({ type: "resume" })}>
                  {language.t("lead.mode.action.resume")}
                </Button>
                <Button size="small" variant="outline" disabled={busy()} onClick={() => void sendAction({ type: "retry_stage" })}>
                  {language.t("lead.mode.action.retryStage", { stage: language.t(stageLabelKey(activeStage())) })}
                </Button>
                <Button size="small" variant="ghost-muted" disabled={busy()} onClick={() => void sendAction({ type: "back_to_plan" })}>
                  {language.t("lead.mode.action.backToPlan")}
                </Button>
              </Show>

              <Show when={currentStatus() === "failed"}>
                <Button size="small" variant="submit" disabled={busy()} onClick={() => void sendAction({ type: "retry_stage" })}>
                  {language.t("lead.mode.action.retryStage", { stage: language.t(stageLabelKey(activeStage())) })}
                </Button>
                <LeadModelSelect
                  stage={activeStage()}
                  size="small"
                  models={stageModelOptions()}
                  value={effectiveModels()[activeStage()]}
                  placeholder={language.t("lead.mode.action.switchModel", {
                    stage: language.t(stageLabelKey(activeStage())),
                  })}
                  onChange={(model) => {
                    if (!model) return

                    void sendAction({ type: "retry_stage", model })
                  }}
                />
                <Button size="small" variant="ghost-muted" disabled={busy()} onClick={() => void sendAction({ type: "back_to_plan" })}>
                  {language.t("lead.mode.action.backToPlan")}
                </Button>
              </Show>
            </div>

            <Show when={currentStatus() === "awaiting_plan_confirm" && reviseOpen()}>
              <div class="flex items-center gap-2">
                <div class="min-w-0 flex-1">
                  <TextInput
                    ref={reviseInputRef}
                    appearance="small"
                    value={planFeedback()}
                    placeholder={language.t("lead.mode.revisePlaceholder")}
                    onInput={(e) => setPlanFeedback(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.isComposing) {
                        e.preventDefault()
                        submitPlanRevision()
                      }
                    }}
                  />
                </div>
                <Button size="small" variant="submit" disabled={busy()} onClick={submitPlanRevision}>
                  {language.t("lead.mode.action.submitRevision")}
                </Button>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  )
}
