import type { Lead } from "@opencode/schema/lead"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { createMemo } from "solid-js"
import { useClient } from "../context/client"
import { useData } from "../context/data"
import { useLocal } from "../context/local"
import { useLocation } from "../context/location"
import { useDialog } from "../ui/dialog"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { useToast } from "../ui/toast"
import { errorMessage } from "../util/error"
import {
  getTuiLeadDraft,
  leadPresetTitle,
  leadStageTitle,
  readTuiSessionLeadState,
  setTuiLeadDraftAutoMode,
  setTuiLeadDraftModel,
  setTuiLeadDraftPreset,
  shortTuiLeadModel,
} from "./lead-state"

const STAGES: readonly Lead.Stage[] = ["plan", "exec", "review"]
const PRESETS: readonly Lead.FlowPreset[] = ["standard", "fast", "direct"]

export function DialogLead(props: { sessionID?: string }) {
  const client = useClient()
  const data = useData()
  const local = useLocal()
  const location = useLocation()
  const dialog = useDialog()
  const toast = useToast()

  const models = createMemo(() => data.location.model.list(location.ref) ?? [])
  const providers = createMemo(
    () => new Map((data.location.provider.list(location.ref) ?? []).map((item) => [item.id, item])),
  )
  const sessionLead = createMemo(() =>
    props.sessionID ? readTuiSessionLeadState(data.session.get(props.sessionID)?.metadata) : undefined,
  )

  const currentModel = (stage: Lead.Stage) => sessionLead()?.models?.[stage] ?? getTuiLeadDraft().models[stage]
  const currentAutoMode = () => sessionLead()?.autoMode ?? getTuiLeadDraft().autoMode ?? false
  const currentPreset = (): Lead.FlowPreset => sessionLead()?.preset ?? getTuiLeadDraft().preset ?? "standard"

  const runAction = async (
    payload: Parameters<typeof client.api.experimental.lead.action>[0]["payload"],
    successMessage?: string,
  ) => {
    if (!props.sessionID) return
    const failed = await client.api.experimental.lead
      .action({ sessionID: props.sessionID, payload })
      .then(
        () => undefined,
        (err) => err,
      )
    if (failed) {
      toast.show({ message: errorMessage(failed), variant: "error" })
      return
    }
    if (successMessage) toast.show({ message: successMessage, variant: "success" })
  }

  const applyStageModel = (stage: Lead.Stage, model: Model.Ref | undefined) => {
    setTuiLeadDraftModel(stage, model)
    if (props.sessionID) {
      void runAction(
        {
          type: "update_state",
          enable: true,
          models: { [stage]: model ?? null },
        },
        `${leadStageTitle(stage)} model updated`,
      )
    }
  }

  const openVariantSelect = (stage: Lead.Stage, providerID: string, modelID: string, variants: readonly string[]) => {
    const options: DialogSelectOption<string | undefined>[] = [
      {
        value: undefined,
        title: "Default",
        description: "Provider default reasoning",
        onSelect() {
          applyStageModel(stage, Model.Ref.make({ providerID: Provider.ID.make(providerID), id: Model.ID.make(modelID) }))
          dialog.replace(() => <DialogLead sessionID={props.sessionID} />)
        },
      },
      ...variants.map((variant) => ({
        value: variant,
        title: variant,
        onSelect() {
          applyStageModel(
            stage,
            Model.Ref.make({
              providerID: Provider.ID.make(providerID),
              id: Model.ID.make(modelID),
              variant: Model.VariantID.make(variant),
            }),
          )
          dialog.replace(() => <DialogLead sessionID={props.sessionID} />)
        },
      })),
    ]
    dialog.replace(() => (
      <DialogSelect
        title={`${leadStageTitle(stage)} · Variant`}
        options={options}
        current={currentModel(stage)?.variant}
      />
    ))
  }

  const openStageModelPicker = (stage: Lead.Stage) => {
    const modelList = models()
      .filter((item) => item.status !== "deprecated")
      .toSorted((a, b) => a.name.localeCompare(b.name))
    const options: DialogSelectOption<string>[] = [
      {
        value: "__unset__",
        title: "Use Lead default",
        description: "Inherit from config / agent default",
        onSelect() {
          applyStageModel(stage, undefined)
          dialog.replace(() => <DialogLead sessionID={props.sessionID} />)
        },
      },
      ...modelList.map((item) => {
        const provider = providers().get(item.providerID)
        const variantKeys = Object.keys(item.variants ?? {})
        return {
          value: `${item.providerID}/${item.id}`,
          title: item.name,
          description: provider?.name ?? item.providerID,
          category: provider?.name ?? item.providerID,
          footer: variantKeys.length > 0 ? `${variantKeys.length} variants` : undefined,
          onSelect() {
            if (variantKeys.length > 0) {
              openVariantSelect(stage, item.providerID, item.id, variantKeys)
              return
            }
            applyStageModel(
              stage,
              Model.Ref.make({ providerID: Provider.ID.make(item.providerID), id: Model.ID.make(item.id) }),
            )
            dialog.replace(() => <DialogLead sessionID={props.sessionID} />)
          },
        }
      }),
    ]
    const selected = currentModel(stage)
    dialog.replace(() => (
      <DialogSelect
        title={`${leadStageTitle(stage)} Stage Model`}
        placeholder="Search models across all providers"
        options={options}
        current={selected ? `${selected.providerID}/${selected.id}` : "__unset__"}
      />
    ))
  }

  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const status = sessionLead()?.status
    const items: DialogSelectOption<string>[] = []

    if (props.sessionID && status === "awaiting_plan_confirm") {
      items.push({
        value: "action:confirm_plan",
        title: "Confirm Plan & Start Exec",
        category: "Stage Actions",
        onSelect() {
          dialog.clear()
          void runAction({ type: "confirm_plan" })
        },
      })
    }
    if (props.sessionID && status === "awaiting_review_action") {
      items.push(
        {
          value: "action:send_back_exec",
          title: "Send Back to Exec",
          category: "Stage Actions",
          onSelect() {
            dialog.clear()
            void runAction({ type: "send_back_exec" })
          },
        },
        {
          value: "action:accept_review",
          title: "Accept & Complete",
          category: "Stage Actions",
          onSelect() {
            dialog.clear()
            void runAction({ type: "accept_review" })
          },
        },
        {
          value: "action:back_to_plan",
          title: "Return to Plan",
          category: "Stage Actions",
          onSelect() {
            dialog.clear()
            void runAction({ type: "back_to_plan" })
          },
        },
      )
    }
    if (props.sessionID && status === "stopped") {
      items.push({
        value: "action:resume",
        title: "Resume Stopped Stage",
        category: "Stage Actions",
        onSelect() {
          dialog.clear()
          void runAction({ type: "resume" })
        },
      })
    }
    if (props.sessionID && status === "failed") {
      items.push({
        value: "action:retry",
        title: "Retry Failed Stage",
        category: "Stage Actions",
        onSelect() {
          dialog.clear()
          void runAction({ type: "retry_stage" })
        },
      })
    }
    if (props.sessionID && (status === "running_plan" || status === "running_exec" || status === "running_review")) {
      items.push({
        value: "action:stop",
        title: "Stop Current Stage",
        category: "Stage Actions",
        onSelect() {
          dialog.clear()
          void runAction({ type: "stop" })
        },
      })
    }

    for (const stage of STAGES) {
      items.push({
        value: `model:${stage}`,
        title: `${leadStageTitle(stage)} Model`,
        description: shortTuiLeadModel(currentModel(stage), models(), "Default"),
        category: "Stage Models",
        onSelect() {
          openStageModelPicker(stage)
        },
      })
    }

    items.push({
      value: "flow:auto",
      title: "Flow Mode",
      description: currentAutoMode() ? "Auto (No pause after Plan)" : "Manual (Confirm after Plan)",
      category: "Orchestration",
      onSelect() {
        const nextAuto = !currentAutoMode()
        setTuiLeadDraftAutoMode(nextAuto)
        if (props.sessionID) void runAction({ type: "update_state", enable: true, autoMode: nextAuto })
      },
    })

    for (const preset of PRESETS) {
      items.push({
        value: `preset:${preset}`,
        title: `Preset: ${leadPresetTitle(preset)}`,
        description: currentPreset() === preset ? "Active" : undefined,
        category: "Orchestration",
        onSelect() {
          setTuiLeadDraftPreset(preset)
          if (props.sessionID) void runAction({ type: "update_state", enable: true, preset })
        },
      })
    }

    if (local.agent.current()?.id !== "lead") {
      items.push({
        value: "agent:enable",
        title: "Switch Agent to Lead",
        category: "Agent",
        onSelect() {
          local.agent.set("lead")
          if (props.sessionID) void runAction({ type: "update_state", enable: true })
          dialog.clear()
        },
      })
    }

    return items
  })

  return <DialogSelect title="Lead Mode Configuration" options={options()} flat />
}
