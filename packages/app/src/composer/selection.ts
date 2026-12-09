import { batch, createEffect, createMemo, createSignal, on } from "solid-js"
import { createStore } from "solid-js/store"
import { Permission } from "@opencode/schema/permission"
import type { ComposerControls } from "./adapter"
import { useLocal, type ModelKey, type ModelSelection } from "@/providers/models/selection"
import { useWorkspaceLocation } from "@/workspaces/location"
import { useProviders } from "@/providers/catalog/providers"
import { useData } from "@/runtime/server/current"
import { normalizeAgentList, normalizeProviderList } from "@/runtime/server/global-sync/utils"
import { isFreeModel, useModels } from "@/providers/models/models"
import { modelBadge } from "@/usage/limits"
import { createUsageLimits } from "@/usage/model"
import {
  cycleModelVariant,
  durableVariantSelection,
  getConfiguredAgentVariant,
  INHERIT_VARIANT,
  resolveModelVariant,
  variantSelectionFrom,
} from "@/providers/models/variant"
import type { AgentChoices } from "@/providers/models/selection-machine"
import { useComposerState } from "./persistence"
import { useConfiguredModel } from "@/providers/models/configured"
import { useGlobal } from "@/runtime/server/runtime"
import { useLanguage } from "@/runtime/i18n/language"
import { getLeadDraft, readSessionLeadState, shortLeadModelLabel } from "@/providers/models/lead-state"
import {
  defaultPermissionPreset,
  getPermissionPresetDraft,
  setPermissionPresetDraft,
} from "./permission-preset"
import { useServerSDK } from "@/runtime/server/client"
import { projectSettingsKey, useSettings } from "@/settings/model"
import { showToast } from "@/shell/notifications/toast"
import { composerModelLabelKey, composerModelLabels, composerProviderName } from "./model-label"

export function createComposerControls(input: { model?: ModelSelection; sessionID?: () => string | undefined } = {}) {
  const local = useLocal()
  const language = useLanguage()
  const sdk = useWorkspaceLocation()
  const data = useData()
  const serverSDK = useServerSDK()
  const settings = useSettings()
  const providers = useProviders(() => sdk().directory)
  const models = useGlobal().models
  const usage = createUsageLimits({ model: () => (input.model ?? local.model).current(), sessionID: input.sessionID })

  const [pendingPreset, setPendingPreset] = createSignal<{ sessionID: string; preset: Permission.Preset } | undefined>(
    undefined,
  )

  const selectPermissionPreset = (preset: Permission.Preset) => {
    const sessionID = input.sessionID?.()

    if (!sessionID) {
      setPermissionPresetDraft(preset)

      return
    }

    const target = data.session.get(sessionID)

    setPendingPreset({ sessionID, preset })
    void serverSDK.api.session
      .update({
        sessionID,
        metadata: { ...(target?.metadata ?? {}), [Permission.PRESET_METADATA_KEY]: preset },
      })
      .then(
        () => {
          if (pendingPreset()?.sessionID === sessionID && pendingPreset()?.preset === preset) setPendingPreset(undefined)
        },
        () => {
          if (pendingPreset()?.sessionID === sessionID && pendingPreset()?.preset === preset) setPendingPreset(undefined)
          showToast({ title: language.t("common.requestFailed") })
        },
      )
  }

  const modelLabels = createMemo(() =>
    composerModelLabels(
      providers.all(),
      providers.connected().map((provider) => provider.id),
    ),
  )

  const loading = () => {
    const selection = input.model ?? local.model

    return (
      !selection.ready() || data.location.agent.list({ directory: sdk().directory }) === undefined || !providers.ready()
    )
  }

  // Until this Location's catalog loads, the default Location's or one visited earlier nearly always lists the same
  // model, so it names the chips; the loaded names then replace them in place.
  const preview = createMemo(() => {
    if (!loading()) return
    const expected = (input.model ?? local.model).preview?.()

    if (!expected) return

    const catalogs = providers.ready()
      ? [
          {
            all: providers.all(),
            connected: providers.connected().map((provider) => provider.id),
          },
        ]
      : [undefined, ...data.session.list().map((item) => item.location)].map((location) => {
          const provider = data.location.provider.list(location)
          const catalog = data.location.model.list(location)

          if (!provider || !catalog) return
          const normalized = normalizeProviderList(provider, catalog)

          return { all: normalized.all, connected: normalized.connected }
        })

    const match = catalogs
      .map(
        (catalog) =>
          catalog && {
            ...catalog,
            model: catalog.all.get(expected.model.providerID)?.models[expected.model.modelID],
          },
      )
      .find((item) => !!item?.model)

    if (!match?.model) return
    const variants = Object.keys(match.model.variants ?? {})

    return {
      provider: composerProviderName(expected.model.providerID, match.all, match.connected),
      model: match.model.name.replace("(latest)", "").trim(),
      label: composerModelLabels(match.all, match.connected).get(
        composerModelLabelKey(expected.model.providerID, expected.model.modelID),
      ),
      // Usage limits aren't known yet, but a free model reads as free from the first frame.
      badge: isFreeModel({ provider: { id: expected.model.providerID }, cost: match.model.cost })
        ? ({ kind: "free" } as const)
        : undefined,
      variants,
      variant:
        resolveModelVariant({
          variants,
          selected: expected.selected,
          configured: undefined,
          preferred: models.store.variant?.[`${expected.model.providerID}/${expected.model.modelID}`],
        }) ?? "default",
    }
  })

  return createMemo<ComposerControls>(() => {
    const selection = input.model ?? local.model
    const key = selection.key()
    const current = selection.current()
    const agentName = local.agent.current()?.name ?? ""
    const sessionID = input.sessionID?.()

    const sessionLead = sessionID ? readSessionLeadState(data.session.get(sessionID)?.metadata) : undefined
    const session = sessionID ? data.session.get(sessionID) : undefined
    const projectID = session?.projectID ?? data.location.info({ directory: sdk().directory })?.project.id

    const defaultPreset = defaultPermissionPreset(
      settings.permissions.autoApproves(projectSettingsKey(serverSDK.scope, projectID)),
    )

    const storedPreset = sessionID ? Permission.readPreset(session?.metadata) : getPermissionPresetDraft()

    const optimisticPreset = pendingPreset()?.sessionID === sessionID ? pendingPreset()?.preset : undefined
    const currentPreset = optimisticPreset ?? storedPreset ?? defaultPreset
    const inheritedPreset = optimisticPreset === undefined && storedPreset === undefined

    const leadReadOnlyStage =
      agentName === "lead" && (sessionLead?.status === "running_plan" || sessionLead?.status === "running_review")

    const leadModels = sessionLead?.models ?? getLeadDraft().models
    const leadPreset = sessionLead?.preset ?? getLeadDraft().preset ?? "standard"
    const unset = language.t("lead.mode.unsetModel")
    const stageCount = leadPreset === "standard" ? 3 : 2

    const leadSummary =
      agentName === "lead" ? language.t("lead.mode.summary", { count: stageCount }) : undefined

    const leadDots =
      agentName === "lead"
        ? {
            plan: leadPreset !== "direct",
            exec: true,
            review: leadPreset !== "fast",
          }
        : undefined

    const leadDetails =
      agentName === "lead"
        ? [
            leadPreset !== "direct"
              ? `${language.t("lead.mode.stage.plan")}: ${shortLeadModelLabel(leadModels.plan, providers.all(), unset)}${
                  sessionLead?.models?.plan ? ` (${language.t("lead.mode.source.override")})` : ""
                }`
              : undefined,
            `${language.t("lead.mode.stage.exec")}: ${shortLeadModelLabel(leadModels.exec, providers.all(), unset)}${
              sessionLead?.models?.exec ? ` (${language.t("lead.mode.source.override")})` : ""
            }`,
            leadPreset !== "fast"
              ? `${language.t("lead.mode.stage.review")}: ${shortLeadModelLabel(leadModels.review, providers.all(), unset)}${
                  sessionLead?.models?.review ? ` (${language.t("lead.mode.source.override")})` : ""
                }`
              : undefined,
          ]
            .filter(Boolean)
            .join(" · ")
        : undefined

    return {
      agents: {
        available: normalizeAgentList(data.location.agent.list({ directory: sdk().directory }) ?? []),
        options: local.agent.list().map((agent) => agent.name),
        current: agentName,
        visible: local.agent.visible(),
        select: local.agent.set,
      },
      model: {
        selection,
        providerName:
          key &&
          composerProviderName(
            key.providerID,
            providers.all(),
            providers.connected().map((provider) => provider.id),
          ),
        label: key && modelLabels().get(composerModelLabelKey(key.providerID, key.modelID)),
        leadSummary,
        leadDetails,
        leadDots,
        paid: providers.paid().length > 0,
        badge: modelBadge(current, { free: !!current && isFreeModel(current), info: usage() }),
        // The session's model applies only to its agent, so resolve agents before showing a model.
        loading: loading(),
        preview: preview(),
      },
      permission: {
        current: currentPreset,
        defaultPreset,
        inherited: inheritedPreset,
        leadReadOnlyStage,
        select: selectPermissionPreset,
      },
    }
  })
}

export function createComposerModelSelection(input: {
  agent: () => { name: string; model?: ModelKey; variant?: string } | undefined
}) {
  const sdk = useWorkspaceLocation()
  const models = useModels()
  const local = useLocal()
  const prompt = useComposerState()
  const configuredModel = useConfiguredModel()
  const [remembered, setRemembered] = createStore<Record<string, ModelKey | undefined>>({})
  createEffect(
    on(
      () => input.agent()?.name,
      (name, previous) => {
        if (!name || !previous || name === previous) return
        batch(() => {
          const model = prompt.model.current()
          setRemembered(previous, model ? { providerID: model.providerID, modelID: model.modelID } : undefined)
          prompt.model.set(remembered[name] ? { ...remembered[name] } : undefined)
        })
      },
    ),
  )
  const providers = useProviders(() => sdk().directory)
  const connected = createMemo(() => new Set(providers.connected().map((item) => item.id)))

  const valid = (model: Pick<ModelKey, "providerID" | "modelID">) => {
    const provider = providers.all().get(model.providerID)

    return !!provider?.models[model.modelID] && connected().has(model.providerID)
  }

  const recent = () => models.recent.list().find(valid)

  const fallback = () =>
    providers.connected().flatMap((provider) => {
      const modelID = Object.values(provider.models)[0]?.id

      return modelID ? [{ providerID: provider.id, modelID }] : []
    })[0]

  const key = () => {
    if (!configuredModel.ready()) return

    return [prompt.model.current(), input.agent()?.model, configuredModel(), recent(), fallback()].find(
      (item): item is ModelKey => !!item && valid(item),
    )
  }

  const current = () => {
    const item = key()

    return item ? models.find(item) : undefined
  }

  const recentModels = createMemo(() =>
    models.recent
      .list()
      .map(models.find)
      .filter((item): item is NonNullable<typeof item> => !!item),
  )

  const favoriteModels = createMemo(() =>
    models.favorite
      .list()
      .map(models.find)
      .filter((item): item is NonNullable<typeof item> => !!item),
  )

  const selection = {
    trackSessionCommit: local.model.trackSessionCommit,
    remembered: (): AgentChoices =>
      Object.fromEntries(
        Object.entries(remembered).flatMap(([name, model]) =>
          model ? [[name, { providerID: model.providerID, modelID: model.modelID, variant: INHERIT_VARIANT }]] : [],
        ),
      ),
    ready: Object.assign(() => models.ready() && configuredModel.ready(), { promise: models.ready.promise }),
    key,
    current,
    recent: recentModels,
    favorite: { list: favoriteModels, toggle: models.favorite.toggle },
    list: models.list,
    cycle(direction: 1 | -1) {
      const items = recentModels()
      const item = current()

      if (!item) return
      const index = items.findIndex((entry) => entry.provider.id === item.provider.id && entry.id === item.id)

      const next =
        items[
          index === -1 ? (direction === 1 ? 0 : items.length - 1) : (index + direction + items.length) % items.length
        ]

      if (next) selection.set({ providerID: next.provider.id, modelID: next.id })
    },
    set(item: ModelKey | undefined, options?: { recent?: boolean }) {
      batch(() => {
        if (item && !valid(item)) return
        const previous = current()
        const same = item && previous?.provider.id === item.providerID && previous.id === item.modelID

        prompt.model.set(
          item ? { ...item, variant: same ? (selection.variant.current() ?? null) : undefined } : undefined,
        )

        if (!item) return
        models.setVisibility(item, true)

        if (options?.recent) models.recent.push(item)
      })
    },
    visible: models.visible,
    setVisibility: models.setVisibility,
    variant: {
      configured(model = current()) {
        const item = input.agent()

        if (!item || !model) return
        const global = configuredModel()

        return (
          getConfiguredAgentVariant({
            agent: { model: item.model, variant: item.variant },
            model: { providerID: model.provider.id, modelID: model.id, variants: model.variants },
          }) ??
          getConfiguredAgentVariant({
            agent: { model: global, variant: global?.variant },
            model: { providerID: model.provider.id, modelID: model.id, variants: model.variants },
          })
        )
      },
      current(item?: ModelKey) {
        const model = item ? models.find(item) : current()
        const same = !item || (current()?.provider.id === item.providerID && current()?.id === item.modelID)
        const prompted = prompt.model.current()

        return resolveModelVariant({
          variants: Object.keys(model?.variants ?? {}),
          selected: same && prompted && valid(prompted) ? variantSelectionFrom(prompted.variant) : INHERIT_VARIANT,
          configured: this.configured(model),
          preferred: model ? models.variant.get({ providerID: model.provider.id, modelID: model.id }) : undefined,
        })
      },
      list() {
        return Object.keys(current()?.variants ?? {})
      },
      set(value: string | undefined) {
        batch(() => {
          const model = current()

          if (!model) return
          prompt.model.set({ providerID: model.provider.id, modelID: model.id, variant: value ?? null })
          models.variant.set({ providerID: model.provider.id, modelID: model.id }, value)
        })
      },
      cycle() {
        const variants = this.list()

        if (variants.length === 0) return
        this.set(
          cycleModelVariant({
            variants,
            selected: durableVariantSelection(this.current()),
            configured: undefined,
          }),
        )
      },
    },
  }

  return selection satisfies ModelSelection
}
