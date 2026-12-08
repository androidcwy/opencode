import type { SessionInfo } from "@opencode/client/promise"
import { Lead } from "@opencode/schema/lead"
import { Model } from "@opencode/schema/model"
import { Badge } from "@opencode/ui/badge"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { createMemo, createSignal, For, Show, type Component } from "solid-js"
import { useProviders } from "@/providers/catalog/providers"
import { getLeadDraft, readSessionLeadState, shortLeadModelLabel } from "@/providers/models/lead-state"
import { OmniRouteModelSelect } from "@/providers/models/omniroute-select"
import { useLocal } from "@/providers/models/selection"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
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

export const SessionLeadBar: Component<{
  sessionID: string | undefined
  info: SessionInfo | undefined
  working: boolean
  onFocusPrompt: () => void
}> = (props) => {
  const language = useLanguage()
  const local = useLocal()
  const serverSdk = useServerSDK()
  const providers = useProviders(() => props.info?.location.directory)
  const [busy, setBusy] = createSignal(false)

  const leadState = createMemo(() => readSessionLeadState(props.info?.metadata))

  const visible = createMemo(() => !!leadState()?.enabled || local.agent.current()?.name === "lead")

  const omnirouteModels = createMemo(() => {
    const provider = providers.all().get("omniroute")

    if (!provider) return []

    return Object.values(provider.models)
      .map((item) => ({ id: item.id, name: item.name }))
      .sort((a, b) => a.name.localeCompare(b.name))
  })

  const effectiveAutoMode = () => leadState()?.autoMode ?? getLeadDraft().autoMode ?? false
  const effectiveModels = () => leadState()?.models ?? getLeadDraft().models

  const sendAction = async (
    payload:
      | { type: "confirm_plan" }
      | { type: "send_back_exec"; feedback?: string }
      | { type: "retry_stage"; model?: Model.Ref }
      | { type: "stop" }
      | { type: "update_state"; autoMode?: boolean },
  ) => {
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

  const currentStatus = () => leadState()?.status ?? "idle"
  const activeStage = (): Lead.Stage => leadState()?.failedStage ?? leadState()?.currentStage ?? "plan"

  return (
    <Show when={visible()}>
      <div class="mb-2 flex flex-col gap-2 rounded-[10px] border border-[var(--v2-border-subtle)] bg-[var(--v2-surface-layer-1)] px-3 py-2.5 text-12-regular">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <For each={STAGES}>
              {(stage, idx) => {
                const state = () => stageStepState(leadState(), stage)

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
                      class="flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-11-medium"
                      classList={{
                        "bg-[var(--v2-surface-active)] text-v2-text-text-strong": state() === "active",
                        "bg-[var(--v2-state-bg-critical-subtle)] text-[var(--v2-state-fg-critical)]":
                          state() === "failed",
                        "text-v2-text-text-base": state() === "done",
                        "text-v2-text-text-muted": state() === "pending",
                      }}
                    >
                      <Show when={state() === "done"}>
                        <Icon name="check" size="small" />
                      </Show>
                      <span>{language.t(stageLabelKey(stage))}</span>
                      <span class="max-w-[120px] truncate text-11-regular opacity-75">({modelName()})</span>
                    </div>
                  </>
                )
              }}
            </For>
          </div>

          <div class="flex flex-wrap items-center gap-2">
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

            <SegmentedControl
              value={effectiveAutoMode() ? "auto" : "manual"}
              onChange={(value) => {
                if (!value) return

                void sendAction({ type: "update_state", autoMode: value === "auto" })
              }}
            >
              <SegmentedControlItem value="manual">{language.t("lead.mode.flow.manual")}</SegmentedControlItem>
              <SegmentedControlItem value="auto">{language.t("lead.mode.flow.auto")}</SegmentedControlItem>
            </SegmentedControl>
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
            props.working ||
            currentStatus() === "running_plan" ||
            currentStatus() === "running_exec" ||
            currentStatus() === "running_review"
          }
        >
          <div class="flex flex-wrap items-center gap-2 pt-0.5">
            <Show when={currentStatus() === "awaiting_plan_confirm"}>
              <Button size="small" variant="submit" disabled={busy()} onClick={() => void sendAction({ type: "confirm_plan" })}>
                {language.t("lead.mode.action.confirmExec")}
              </Button>
              <Button
                size="small"
                variant="outline"
                disabled={busy()}
                onClick={() => {
                  props.onFocusPrompt()
                  showToast({
                    title: language.t("lead.mode.revisePlaceholder"),
                  })
                }}
              >
                {language.t("lead.mode.action.revisePlan")}
              </Button>
              <Button size="small" variant="ghost-muted" disabled={busy()} onClick={() => void sendAction({ type: "stop" })}>
                {language.t("lead.mode.action.stop")}
              </Button>
            </Show>

            <Show when={currentStatus() === "awaiting_review_action"}>
              <Button
                size="small"
                variant="submit"
                disabled={busy()}
                onClick={() => void sendAction({ type: "send_back_exec" })}
              >
                {language.t("lead.mode.action.sendBackExec")}
              </Button>
              <Button size="small" variant="ghost-muted" disabled={busy()} onClick={() => void sendAction({ type: "stop" })}>
                {language.t("lead.mode.action.stop")}
              </Button>
            </Show>

            <Show when={currentStatus() === "failed"}>
              <Button size="small" variant="submit" disabled={busy()} onClick={() => void sendAction({ type: "retry_stage" })}>
                {language.t("lead.mode.action.retryStage", { stage: language.t(stageLabelKey(activeStage())) })}
              </Button>
              <OmniRouteModelSelect
                size="small"
                models={omnirouteModels()}
                value={effectiveModels()[activeStage()]}
                placeholder={language.t("lead.mode.action.switchModel", {
                  stage: language.t(stageLabelKey(activeStage())),
                })}
                onChange={(model) => {
                  if (!model) return

                  void sendAction({ type: "retry_stage", model })
                }}
              />
            </Show>

            <Show
              when={
                props.working ||
                currentStatus() === "running_plan" ||
                currentStatus() === "running_exec" ||
                currentStatus() === "running_review"
              }
            >
              <Button size="small" variant="ghost-muted" disabled={busy()} onClick={() => void sendAction({ type: "stop" })}>
                {language.t("lead.mode.action.stop")}
              </Button>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  )
}
