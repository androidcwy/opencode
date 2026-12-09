import { Permission } from "@opencode/schema/permission"
import { createMemo } from "solid-js"
import { useClient } from "../context/client"
import { useData } from "../context/data"
import { useLocal } from "../context/local"
import { useRoute } from "../context/route"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { useDialog } from "../ui/dialog"
import { useToast } from "../ui/toast"
import { errorMessage } from "../util/error"

const PRESET_META: Record<
  Permission.Preset,
  { readonly title: string; readonly description: string }
> = {
  "request-review": {
    title: "Request Review",
    description: "Read-only tools proceed; edits, shell commands, external dirs, and web/MCP ask",
  },
  auto: {
    title: "Auto",
    description: "Workspace edits & safe commands proceed; risky shell, external dirs, and web/MCP ask",
  },
  turbo: {
    title: "Turbo",
    description: "Run all commands, file writes, external dirs, and web/MCP without prompting",
  },
}

export function DialogPermissionPreset(props: { sessionID?: string }) {
  const client = useClient()
  const data = useData()
  const local = useLocal()
  const route = useRoute()
  const dialog = useDialog()
  const toast = useToast()

  const activeSessionID = () => props.sessionID ?? (route.data.type === "session" ? route.data.sessionID : undefined)
  const activeSession = createMemo(() => {
    const id = activeSessionID()
    return id ? data.session.get(id) : undefined
  })
  const current = createMemo(() => local.permission.presetFor(activeSession()))

  const options = createMemo<DialogSelectOption<Permission.Preset>[]>(() =>
    Permission.PRESETS.map((preset) => {
      const meta = PRESET_META[preset]
      const isDefault = preset === local.permission.defaultPreset
      return {
        value: preset,
        title: meta.title,
        description: meta.description,
        footer: isDefault ? "Default" : undefined,
      }
    }),
  )

  return (
    <DialogSelect
      title="Session permission preset"
      current={current()}
      options={options()}
      onSelect={async (option) => {
        const sessionID = activeSessionID()
        const preset = option.value
        if (!sessionID) {
          local.permission.setDraftPreset(preset)
          toast.show({ message: `Permission preset: ${PRESET_META[preset].title}`, variant: "success" })
          dialog.clear()
          return
        }
        const session = activeSession()
        const metadata = { ...(session?.metadata ?? {}), [Permission.PRESET_METADATA_KEY]: preset }
        const failed = await client.api.session.update({ sessionID, metadata }).then(
          () => undefined,
          (error) => error,
        )
        if (failed) {
          toast.show({ message: errorMessage(failed), variant: "error" })
          return
        }
        toast.show({ message: `Permission preset: ${PRESET_META[preset].title}`, variant: "success" })
        dialog.clear()
      }}
    />
  )
}
