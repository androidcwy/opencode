import type { Lead } from "@opencode/schema/lead"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { useClient } from "../../context/client"
import { useData } from "../../context/data"
import { useLocal } from "../../context/local"
import { useLocation } from "../../context/location"
import { useTheme } from "../../context/theme"
import { useDialog } from "../../ui/dialog"
import { useToast } from "../../ui/toast"
import { SplitBorder } from "../../ui/border"
import { errorMessage } from "../../util/error"
import { DialogLead } from "../../component/dialog-lead"
import {
  getTuiLeadDraft,
  leadStageTitle,
  leadStatusLabel,
  readTuiSessionLeadState,
  shortTuiLeadModel,
} from "../../component/lead-state"

const STAGES: readonly Lead.Stage[] = ["plan", "exec", "review"]

function stageMarker(lead: Lead.SessionState | undefined, stage: Lead.Stage) {
  if (!lead) return "○"

  if (lead.skippedStages?.includes(stage)) return "⊘"

  if (lead.status === "completed") return "✓"

  const current = lead.currentStage

  if (lead.status === "failed" && (lead.failedStage ?? current) === stage) return "✗"

  if (
    (lead.status === "running_plan" && stage === "plan") ||
    (lead.status === "running_exec" && stage === "exec") ||
    (lead.status === "running_review" && stage === "review") ||
    (lead.status === "awaiting_plan_confirm" && stage === "plan") ||
    (lead.status === "awaiting_review_action" && stage === "review")
  ) {
    return "●"
  }

  const index = STAGES.indexOf(stage)
  const currentIndex = current ? STAGES.indexOf(current) : -1

  return currentIndex > index ? "✓" : "○"
}

function formatTuiTimer(ms: number) {
  const sec = Math.max(0, Math.floor(ms / 1000))
  const min = Math.floor(sec / 60)
  const rem = sec % 60

  return `${String(min).padStart(2, "0")}:${String(rem).padStart(2, "0")}`
}

export function LeadBar(props: { sessionID: string }) {
  const client = useClient()
  const data = useData()
  const local = useLocal()
  const location = useLocation()
  const theme = useTheme()
  const dialog = useDialog()
  const toast = useToast()

  const [now, setNow] = createSignal(Date.now())

  const session = createMemo(() => data.session.get(props.sessionID))
  const leadState = createMemo(() => readTuiSessionLeadState(session()?.metadata))
  const visible = createMemo(
    () => !!leadState()?.enabled || session()?.agent === "lead" || local.agent.current()?.id === "lead",
  )
  const models = createMemo(() => data.location.model.list(location.ref) ?? [])

  const effectiveModels = () => leadState()?.models ?? getTuiLeadDraft().models
  const effectiveAuto = () => leadState()?.autoMode ?? getTuiLeadDraft().autoMode ?? false
  const effectivePreset = () => leadState()?.preset ?? getTuiLeadDraft().preset ?? "standard"
  const status = () => leadState()?.status ?? "idle"
  const isRunning = () => status() === "running_plan" || status() === "running_exec" || status() === "running_review"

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

    return formatTuiTimer(now() - startedAt)
  })

  const runAction = async (payload: Parameters<typeof client.api.experimental.lead.action>[0]["payload"]) => {
    const failed = await client.api.experimental.lead
      .action({ sessionID: props.sessionID, payload })
      .then(
        () => undefined,
        (err) => err,
      )

    if (failed) toast.show({ message: errorMessage(failed), variant: "error" })
  }

  return (
    <Show when={visible()}>
      <box
        {...SplitBorder}
        border={["left"]}
        borderColor={theme.border.base}
        backgroundColor={theme.background.raised.base}
        paddingLeft={1}
        paddingRight={1}
        flexShrink={0}
      >
        <box flexDirection="row" flexWrap="wrap" justifyContent="space-between" gap={1}>
          <box flexDirection="row" flexWrap="wrap" gap={1}>
            <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
              Lead
            </text>
            <For each={STAGES}>
              {(stage, idx) => {
                const marker = () => stageMarker(leadState(), stage)
                const color = () => {
                  const m = marker()

                  if (m === "✗") return theme.text.feedback.error.base

                  if (m === "✓") return theme.text.feedback.success.base

                  if (m === "●") return theme.text.base

                  return theme.text.muted
                }
                const modelLabel = () => shortTuiLeadModel(effectiveModels()[stage], models(), "default")

                return (
                  <>
                    <Show when={idx() > 0}>
                      <text fg={theme.text.muted}>→</text>
                    </Show>
                    <text
                      fg={color()}
                      onMouseUp={() => dialog.replace(() => <DialogLead sessionID={props.sessionID} />)}
                    >
                      {marker()} {leadStageTitle(stage)}({modelLabel()})
                    </text>
                  </>
                )
              }}
            </For>
            <Show when={liveElapsed()}>
              {(elapsed) => <text fg={theme.text.muted}>{elapsed()}</text>}
            </Show>
          </box>
          <box flexDirection="row" gap={1}>
            <text fg={status() === "failed" ? theme.text.feedback.error.base : theme.text.muted}>
              {leadStatusLabel(status())}
            </text>
            <text fg={theme.text.muted}>·</text>
            <text
              fg={theme.text.muted}
              onMouseUp={() =>
                void runAction({ type: "update_state", enable: true, autoMode: !effectiveAuto() })
              }
            >
              {effectiveAuto() ? "auto" : "manual"}
            </text>
            <Show when={effectivePreset() !== "standard"}>
              <text fg={theme.text.muted}>· {effectivePreset()}</text>
            </Show>
            <text
              fg={theme.text.base}
              onMouseUp={() => dialog.replace(() => <DialogLead sessionID={props.sessionID} />)}
            >
              [/lead]
            </text>
          </box>
        </box>
        <Show
          when={
            status() === "awaiting_plan_confirm" ||
            status() === "awaiting_review_action" ||
            status() === "failed" ||
            status() === "stopped"
          }
        >
          <box flexDirection="row" flexWrap="wrap" gap={2}>
            <Show when={status() === "awaiting_plan_confirm"}>
              <text fg={theme.text.feedback.success.base} onMouseUp={() => void runAction({ type: "confirm_plan" })}>
                [Confirm Exec · &lt;leader&gt;lc / /lead-confirm]
              </text>
              <text fg={theme.text.muted}>Type feedback below to revise plan</text>
            </Show>
            <Show when={status() === "awaiting_review_action"}>
              <text fg={theme.text.feedback.info.base} onMouseUp={() => void runAction({ type: "send_back_exec" })}>
                [Send Back Exec]
              </text>
              <text fg={theme.text.feedback.success.base} onMouseUp={() => void runAction({ type: "accept_review" })}>
                [Accept · &lt;leader&gt;la / /lead-accept]
              </text>
              <text fg={theme.text.muted} onMouseUp={() => void runAction({ type: "back_to_plan" })}>
                [Back to Plan]
              </text>
            </Show>
            <Show when={status() === "failed"}>
              <text fg={theme.text.feedback.warning.base} onMouseUp={() => void runAction({ type: "retry_stage" })}>
                [Retry Stage · &lt;leader&gt;lr / /lead-retry]
              </text>
              <text fg={theme.text.muted}>{leadState()?.error ?? ""}</text>
            </Show>
            <Show when={status() === "stopped"}>
              <text fg={theme.text.feedback.info.base} onMouseUp={() => void runAction({ type: "resume" })}>
                [Resume · &lt;leader&gt;lr / /lead-retry]
              </text>
            </Show>
          </box>
        </Show>
      </box>
    </Show>
  )
}
