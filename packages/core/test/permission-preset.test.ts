import { describe, expect, test } from "bun:test"
import { Agent } from "@opencode/schema/agent"
import { Permission } from "@opencode/core/permission"
import { PermissionPolicy } from "@opencode/core/permission/policy"

const buildRules = [
  ...Agent.Info.default(Agent.ID.make("build")).permissions,
  { action: "question", resource: "*", effect: "allow" as const },
]

const leadPlanRules = [
  ...buildRules,
  { action: "edit", resource: "*", effect: "deny" as const },
  { action: "subagent", resource: "*", effect: "deny" as const },
  { action: "shell", resource: "*", effect: "deny" as const },
  { action: "shell", resource: "git status *", effect: "allow" as const },
]

describe("Permission presets", () => {
  test("request-review allows safe reads and asks for edits, non-readonly shell, external dirs, web, and mcp", () => {
    const policy = Permission.sessionPolicy(buildRules, {
      metadata: Permission.writePresetMetadata(undefined, "request-review"),
    })

    expect(PermissionPolicy.evaluate(policy, "read", "src/index.ts").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "read", ".env").effect).toBe("ask")
    expect(PermissionPolicy.evaluate(policy, "read", ".env.example").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "glob", "**/*.ts").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "shell", "git status").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "shell", "find . -delete").effect).toBe("ask")
    expect(PermissionPolicy.evaluate(policy, "shell", "bun test").effect).toBe("ask")
    expect(PermissionPolicy.evaluate(policy, "edit", "src/index.ts").effect).toBe("ask")
    expect(PermissionPolicy.evaluate(policy, "external_directory", "/tmp/other").effect).toBe("ask")
    expect(PermissionPolicy.evaluate(policy, "webfetch", "https://example.com").effect).toBe("ask")
    expect(PermissionPolicy.evaluate(policy, "github_create_issue", "*").effect).toBe("ask")
  })

  test("auto allows workspace edits and routine shell while asking for risky shell, external dirs, web, and mcp", () => {
    const policy = Permission.sessionPolicy(buildRules, {
      metadata: Permission.writePresetMetadata(undefined, "auto"),
    })

    expect(PermissionPolicy.evaluate(policy, "edit", "src/index.ts").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "shell", "bun test").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "shell", "git commit -m wip").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "shell", "rm -rf ./dist").effect).toBe("ask")
    expect(PermissionPolicy.evaluate(policy, "shell", "git push --force origin main").effect).toBe("ask")
    expect(PermissionPolicy.evaluate(policy, "shell", "sudo apt update").effect).toBe("ask")
    expect(PermissionPolicy.evaluate(policy, "external_directory", "/tmp/other").effect).toBe("ask")
    expect(PermissionPolicy.evaluate(policy, "read", ".env").effect).toBe("ask")
    expect(PermissionPolicy.evaluate(policy, "webfetch", "https://example.com").effect).toBe("ask")
    expect(PermissionPolicy.evaluate(policy, "github_create_issue", "*").effect).toBe("ask")
  })

  test("turbo allows non-denied operations across filesystem, shell, web, mcp, and artifacts", () => {
    const policy = Permission.sessionPolicy(buildRules, {
      metadata: Permission.writePresetMetadata(undefined, "turbo"),
    })

    expect(PermissionPolicy.evaluate(policy, "edit", "src/index.ts").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "shell", "rm -rf ./dist").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "external_directory", "/tmp/other").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "read", ".env").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "webfetch", "https://example.com").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "github_create_issue", "*").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(policy, "artifact_publish", "*").effect).toBe("allow")
  })

  test("explicit deny rules on read-only agents (Lead Plan/Review, Explore) cannot be bypassed by turbo or auto", () => {
    const turboPlan = Permission.sessionPolicy(leadPlanRules, {
      metadata: Permission.writePresetMetadata(undefined, "turbo"),
    })

    expect(PermissionPolicy.isActionDenied(turboPlan, "edit")).toBe(true)
    expect(PermissionPolicy.isActionDenied(turboPlan, "subagent")).toBe(true)
    expect(PermissionPolicy.evaluate(turboPlan, "edit", "src/index.ts").effect).toBe("deny")
    expect(PermissionPolicy.evaluate(turboPlan, "shell", "rm -rf ./dist").effect).toBe("deny")
    expect(PermissionPolicy.evaluate(turboPlan, "shell", "git status --short").effect).toBe("allow")
  })

  test("preserves existing behavior when no preset is set and layers explicit session rules on top", () => {
    const plain = Permission.sessionPolicy(buildRules, {})
    expect(PermissionPolicy.evaluate(plain, "edit", "src/index.ts").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(plain, "read", ".env").effect).toBe("ask")

    const withOverride = Permission.sessionPolicy(buildRules, {
      metadata: Permission.writePresetMetadata(undefined, "request-review"),
      permissions: [{ action: "mcp_custom_output", resource: "*", effect: "allow" }],
    })
    expect(PermissionPolicy.evaluate(withOverride, "mcp_custom_output", "*").effect).toBe("allow")
    expect(PermissionPolicy.evaluate(withOverride, "edit", "src/index.ts").effect).toBe("ask")
  })
})
