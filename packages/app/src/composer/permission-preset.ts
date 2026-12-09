import { createSignal } from "solid-js"
import type { SessionInfo } from "@opencode/client/promise"
import { Permission } from "@opencode/schema/permission"

const [draftPreset, setDraftPreset] = createSignal<Permission.Preset | undefined>(undefined)

export function getPermissionPresetDraft(): Permission.Preset | undefined {
  return draftPreset()
}

export function setPermissionPresetDraft(preset: Permission.Preset | undefined) {
  setDraftPreset(preset)
}

export function defaultPermissionPreset(legacyAutoApprove: boolean): Permission.Preset {
  return legacyAutoApprove ? "auto" : "request-review"
}

export function effectivePermissionPreset(
  metadata: SessionInfo["metadata"] | undefined,
  legacyAutoApprove: boolean,
): Permission.Preset {
  return Permission.readPreset(metadata) ?? defaultPermissionPreset(legacyAutoApprove)
}

/**
 * Legacy client auto-approval applies only while a session has not opted into an explicit Antigravity preset.
 * Once a preset is set, server policy resolves routine tools and remaining `permission.asked` prompts need review.
 */
export function shouldAutoApproveSessionRequest(
  session: { readonly metadata?: SessionInfo["metadata"] } | undefined,
  legacyProjectAutoApprove: boolean,
) {
  if (Permission.readPreset(session?.metadata) !== undefined) return false

  return legacyProjectAutoApprove
}
