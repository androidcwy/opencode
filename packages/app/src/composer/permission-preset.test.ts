import { describe, expect, test } from "bun:test"
import { Permission } from "@opencode/schema/permission"
import {
  defaultPermissionPreset,
  effectivePermissionPreset,
  shouldAutoApproveSessionRequest,
} from "./permission-preset"

describe("composer permission presets", () => {
  test("derives default and effective preset from metadata and legacy setting", () => {
    expect(defaultPermissionPreset(false)).toBe("request-review")
    expect(defaultPermissionPreset(true)).toBe("auto")

    expect(effectivePermissionPreset(undefined, false)).toBe("request-review")
    expect(effectivePermissionPreset(undefined, true)).toBe("auto")
    expect(effectivePermissionPreset({ [Permission.PRESET_METADATA_KEY]: "turbo" }, false)).toBe("turbo")
    expect(effectivePermissionPreset({ [Permission.PRESET_METADATA_KEY]: "request-review" }, true)).toBe(
      "request-review",
    )
  })

  test("disables client legacy auto-approve once a session carries an explicit Antigravity preset", () => {
    expect(shouldAutoApproveSessionRequest(undefined, true)).toBe(true)
    expect(shouldAutoApproveSessionRequest(undefined, false)).toBe(false)
    expect(shouldAutoApproveSessionRequest({ metadata: { lead: { enabled: true } } }, true)).toBe(true)
    expect(
      shouldAutoApproveSessionRequest({ metadata: { [Permission.PRESET_METADATA_KEY]: "request-review" } }, true),
    ).toBe(false)
    expect(shouldAutoApproveSessionRequest({ metadata: { [Permission.PRESET_METADATA_KEY]: "auto" } }, true)).toBe(
      false,
    )
  })
})
