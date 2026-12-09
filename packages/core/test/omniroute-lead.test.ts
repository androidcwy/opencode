import { describe, expect, test } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Lead } from "@opencode/core/lead"
import { Location } from "@opencode/core/location"
import { Model } from "@opencode/core/model"
import { OmniRoute } from "@opencode/core/omniroute"
import { PermissionPolicy } from "@opencode/core/permission/policy"
import { LeadPlugin } from "@opencode/core/plugin/lead"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath } from "@opencode/core/schema"
import { Money } from "@opencode/schema/money"
import { Session } from "@opencode/core/session"
import { Project } from "@opencode/core/project"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { httpClient } from "@opencode/util/effect/app-node-platform"
import { Global } from "@opencode/util/global"
import { DateTime, Effect, Layer, Stream } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"
import { agentHost, host } from "./plugin/host"

const testLocation = location({ directory: AbsolutePath.make("/project") })
const locationLayer = Layer.succeed(Location.Service, Location.Service.of(testLocation))
const global = Global.make({ data: "/data", config: "/config", tmp: "/tmp/opencode" })
const globalLayer = Layer.succeed(Global.Service, Global.Service.of(global))

function makeSession(overrides: Partial<Session.Info> = {}): Session.Info {
  return {
    id: Session.ID.make("ses_1"),
    projectID: Project.ID.global,
    location: { directory: AbsolutePath.make("/project") },
    agent: Agent.ID.make("lead"),
    model: Model.Ref.make({ providerID: Provider.ID.make("omniroute"), id: Model.ID.make("fallback") }),
    cost: Money.USD.make(0),
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: DateTime.makeUnsafe(1), updated: DateTime.makeUnsafe(1) },
    title: "Test Session",
    ...overrides,
  }
}

describe("Lead helpers", () => {
  test("parses review verdicts strictly and avoids silent approval", () => {
    expect(Lead.parseReviewVerdict("Looks solid.\nVERDICT: APPROVED\n")).toBe("APPROVED")
    expect(Lead.parseReviewVerdict("Issues found:\nVERDICT: CHANGES_REQUESTED\n1. Fix type.")).toBe("CHANGES_REQUESTED")
    expect(Lead.parseReviewVerdict("Please output APPROVED or CHANGES_REQUESTED in prose.")).toBeUndefined()
    expect(Lead.parseReviewVerdict("No explicit marker")).toBeUndefined()
  })

  test("renders stage prompt template variables", () => {
    const rendered = Lead.renderPromptTemplate(
      "Stage={{stage}} Retry={{retryCount}}/{{maxRetries}} Goal={{goal}}",
      { stage: "exec", retryCount: 1, maxRetries: 3, goal: "Ship Lead" },
    )
    expect(rendered).toBe("Stage=exec Retry=1/3 Goal=Ship Lead")
  })

  test("resolves stage agent and model from session metadata", () => {
    const planModel = Model.Ref.make({ providerID: Provider.ID.make("omniroute"), id: Model.ID.make("model-plan") })
    const execModel = Model.Ref.make({ providerID: Provider.ID.make("omniroute"), id: Model.ID.make("model-exec") })

    const planSession = makeSession({
      metadata: {
        lead: {
          enabled: true,
          autoMode: false,
          models: { plan: planModel, exec: execModel },
          status: "running_plan",
          currentStage: "plan",
          retryCount: 0,
          maxRetries: 2,
        },
      },
    })

    expect(Lead.resolveStageAgent(planSession)).toBe(Lead.PLAN_AGENT_ID)
    expect(Lead.resolveStageModel(planSession)).toEqual(planModel)

    const execSession = makeSession({
      metadata: {
        lead: {
          enabled: true,
          autoMode: false,
          models: { plan: planModel, exec: execModel },
          status: "running_exec",
          currentStage: "exec",
          retryCount: 0,
          maxRetries: 2,
        },
      },
    })

    expect(Lead.resolveStageAgent(execSession)).toBe(Lead.EXEC_AGENT_ID)
    expect(Lead.resolveStageModel(execSession)).toEqual(execModel)
  })

  test("merges incoming metadata while keeping existing stage models", () => {
    const planModel = Model.Ref.make({ providerID: Provider.ID.make("omniroute"), id: Model.ID.make("plan-1") })
    const execModel = Model.Ref.make({ providerID: Provider.ID.make("omniroute"), id: Model.ID.make("exec-2") })

    const next = Lead.mergeIncomingMetadata(
      {
        enabled: true,
        autoMode: false,
        models: { plan: planModel },
        status: "idle",
        retryCount: 0,
        maxRetries: 2,
      },
      {
        lead: {
          autoMode: true,
          models: { exec: execModel },
        },
      },
    )

    expect(next.enabled).toBe(true)
    expect(next.autoMode).toBe(true)
    expect(next.models.plan).toEqual(planModel)
    expect(next.models.exec).toEqual(execModel)
  })

  test("resolves preset initial stages", () => {
    expect(Lead.initialStageForPreset("standard")).toBe("plan")
    expect(Lead.initialStageForPreset("fast")).toBe("plan")
    expect(Lead.initialStageForPreset("direct")).toBe("exec")
    expect(Lead.initialStatusForPreset("direct")).toBe("running_exec")
  })
})

describe("LeadPlugin permissions", () => {
  // SAFETY: AppNodeBuilder.build composes the concrete core service graph for this test fixture.
  const it = testEffect(
    AppNodeBuilder.build(LayerNode.group([Agent.node, Bus.node, Config.node, Location.node, Session.node]), [
      Global.node.replace(globalLayer),
      Location.node.replace(locationLayer),
    ]) as unknown as Layer.Layer<unknown, never>,
  )

  it.effect("enforces read-only permissions on lead-plan and lead-review and full access on lead-exec", () =>
    Effect.gen(function* () {
      const agent = yield* Agent.Service
      yield* LeadPlugin.Plugin.effect(
        host({
          agent: agentHost(agent),
          location: testLocation,
          session: { hook: () => Effect.succeed({ dispose: Effect.void }) },
          event: { subscribe: () => Stream.empty },
        }),
      )

      const plan = yield* agent.get(Lead.PLAN_AGENT_ID)
      const exec = yield* agent.get(Lead.EXEC_AGENT_ID)
      const review = yield* agent.get(Lead.REVIEW_AGENT_ID)

      expect(plan).toBeDefined()
      expect(exec).toBeDefined()
      expect(review).toBeDefined()

      const planPolicy = { _tag: "rules" as const, rules: plan!.permissions }
      expect(PermissionPolicy.evaluate(planPolicy, "edit", "src/app.ts").effect).toBe("deny")
      expect(PermissionPolicy.evaluate(planPolicy, "shell", "rm -rf /tmp/x").effect).toBe("deny")
      expect(PermissionPolicy.evaluate(planPolicy, "shell", "find . -delete").effect).toBe("deny")
      expect(PermissionPolicy.evaluate(planPolicy, "shell", "git status").effect).toBe("allow")
      expect(PermissionPolicy.evaluate(planPolicy, "subagent", "explore").effect).toBe("allow")
      expect(PermissionPolicy.evaluate(planPolicy, "subagent", "general").effect).toBe("deny")

      const reviewPolicy = { _tag: "rules" as const, rules: review!.permissions }
      expect(PermissionPolicy.evaluate(reviewPolicy, "edit", "src/app.ts").effect).toBe("deny")
      expect(PermissionPolicy.evaluate(reviewPolicy, "shell", "git diff --stat").effect).toBe("allow")
      expect(PermissionPolicy.evaluate(reviewPolicy, "shell", "bun run check").effect).toBe("allow")
      expect(PermissionPolicy.evaluate(reviewPolicy, "shell", "touch foo.txt").effect).toBe("deny")

      const execPolicy = { _tag: "rules" as const, rules: exec!.permissions }
      expect(PermissionPolicy.evaluate(execPolicy, "edit", "src/app.ts").effect).not.toBe("deny")
      expect(PermissionPolicy.evaluate(execPolicy, "shell", "bun test").effect).not.toBe("deny")
    }),
  )
})

describe("OmniRoute service", () => {
  let seenUrl = ""
  let seenAuth: unknown

  const http = HttpClient.make((request) => {
    seenUrl = request.url
    seenAuth = request.headers.authorization
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        Response.json({
          object: "list",
          data: [
            { id: "omni/claude-sonnet-4", name: "Claude Sonnet 4", context_length: 200000, max_output_tokens: 16384 },
            { id: "omni/gpt-5", owned_by: "openai" },
          ],
        }),
      ),
    )
  })

  // SAFETY: AppNodeBuilder.build composes the concrete OmniRoute + Config layer for this isolated HTTP test.
  const itHttp = testEffect(
    AppNodeBuilder.build(LayerNode.group([Bus.node, Config.node, Location.node, OmniRoute.node]), [
      Global.node.replace(globalLayer),
      Location.node.replace(locationLayer),
      httpClient.replace(Layer.succeed(HttpClient.HttpClient, http)),
    ]) as unknown as Layer.Layer<unknown, never>,
  )

  itHttp.effect("discovers models from OpenAI-compatible /v1/models endpoint", () =>
    Effect.gen(function* () {
      const service = yield* OmniRoute.Service
      const refresh = yield* service.refresh({
        baseURL: "http://localhost:20128/v1/",
        apiKey: "test-token",
        save: false,
      })
      const models = yield* service.models()

      expect(seenUrl).toBe("http://localhost:20128/v1/models")
      expect(seenAuth).toBe("Bearer test-token")
      expect(refresh).toMatchObject({ ok: true, modelCount: 2 })
      expect(models.map((m) => m.id)).toEqual(["omni/claude-sonnet-4", "omni/gpt-5"])
    }),
  )
})
