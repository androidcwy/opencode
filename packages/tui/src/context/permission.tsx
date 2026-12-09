import { createSignal } from "solid-js"
import { Permission } from "@opencode/schema/permission"
import { useConfig } from "../config"
import { useArgs } from "./args"
import { createSimpleContext } from "./helper"

export type PermissionMode = "prompt" | "autoaccept"

export const { use: usePermission, provider: PermissionProvider } = createSimpleContext({
  name: "Permission",
  init: () => {
    const args = useArgs()
    const config = useConfig()
    const [draftPreset, setDraftPreset] = createSignal<Permission.Preset | undefined>(undefined)

    const mode = (): PermissionMode => (args.auto ? "autoaccept" : config.data.session.permissions)
    const defaultPreset = (): Permission.Preset => (mode() === "autoaccept" ? "auto" : "request-review")

    return {
      get mode(): PermissionMode {
        return mode()
      },
      get defaultPreset(): Permission.Preset {
        return defaultPreset()
      },
      presetFor(session?: { readonly metadata?: Record<string, unknown> }): Permission.Preset {
        return Permission.readPreset(session?.metadata) ?? (!session ? draftPreset() : undefined) ?? defaultPreset()
      },
      shouldAutoApprove(session?: { readonly metadata?: Record<string, unknown> }): boolean {
        if (Permission.readPreset(session?.metadata) !== undefined) return false
        return mode() === "autoaccept"
      },
      draftPreset,
      setDraftPreset,
    }
  },
})
