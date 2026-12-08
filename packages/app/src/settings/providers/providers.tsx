import type { OmniRouteStatus } from "@opencode/client/promise"
import { Badge } from "@opencode/ui/badge"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { TextInput } from "@opencode/ui/text-input"
import { createEffect, createMemo, createSignal, For, onMount, Show, type Component, type JSX } from "solid-js"
import { useProviders } from "@/providers/catalog/providers"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import { formatServerError } from "@/runtime/server/errors"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"
import { showToast } from "@/shell/notifications/toast"
import "@/settings/settings.css"

type OmniRouteSettingsPatch = {
  baseURL: string
  apiKey?: string | null
  timeout: number | null
}

export const SettingsProviders: Component<{
  directory: string | undefined
  onSelectProvider?: (providerID: string) => void
  headerAction?: JSX.Element
}> = (props) => {
  const language = useLanguage()
  const serverSdk = useServerSDK()
  const data = useData()
  const providers = useProviders(() => props.directory)

  const [baseURL, setBaseURL] = createSignal("http://localhost:20128/v1")
  const [apiKeyDraft, setApiKeyDraft] = createSignal("")
  const [clearApiKey, setClearApiKey] = createSignal(false)
  const [showApiKey, setShowApiKey] = createSignal(false)
  const [timeoutDraft, setTimeoutDraft] = createSignal("")
  const [status, setStatus] = createSignal<OmniRouteStatus | undefined>(undefined)
  const [testing, setTesting] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [initialized, setInitialized] = createSignal(false)

  const syncCatalog = async () => {
    const resolved = props.directory ? { directory: props.directory } : data.location.default()

    await Promise.all([data.location.provider.sync(resolved), data.location.model.sync(resolved)])
  }

  const loadStatus = async () => {
    const result = await serverSdk.api.experimental.omniroute.status().catch(() => undefined)

    if (!result) return

    setStatus(result)

    if (!initialized()) {
      setBaseURL(result.baseURL || "http://localhost:20128/v1")
      setTimeoutDraft(result.timeout !== undefined ? String(result.timeout) : "")
      setInitialized(true)
    }
  }

  onMount(() => {
    void loadStatus()
  })

  createEffect(() => {
    if (serverSdk.connection.status() === "connected") void loadStatus()
  })

  const syncedModels = createMemo(() => {
    const omniroute = providers.all().get("omniroute")

    if (!omniroute) return []

    return Object.values(omniroute.models).sort((a, b) => a.name.localeCompare(b.name))
  })

  const parsedTimeout = () => {
    const trimmed = timeoutDraft().trim()

    if (!trimmed) return undefined

    const parsed = Number(trimmed)

    if (!Number.isFinite(parsed) || parsed <= 0) return undefined

    return Math.round(parsed)
  }

  const resolvedApiKeyPayload = () => {
    if (clearApiKey()) return ""

    const draft = apiKeyDraft().trim()

    return draft.length > 0 ? draft : undefined
  }

  const testAndRefresh = async () => {
    if (testing()) return

    setTesting(true)

    let failed: unknown

    const result = await serverSdk.api.experimental.omniroute
      .refresh({
        baseURL: baseURL().trim() || "http://localhost:20128/v1",
        apiKey: resolvedApiKeyPayload(),
        timeout: parsedTimeout(),
        save: true,
      })
      .then(
        (res) => res,
        (err: Error) => {
          failed = err

          return undefined
        },
      )

    setTesting(false)

    if (failed !== undefined || !result) {
      showToast({
        title: language.t("settings.omniroute.toast.failed"),
        description: formatServerError(failed, language.t),
        variant: "error",
      })

      return
    }

    setApiKeyDraft("")
    setClearApiKey(false)
    await syncCatalog()
    await loadStatus()

    if (result.ok) {
      showToast({
        title: language.t("settings.omniroute.toast.connected", { count: result.modelCount }),
        variant: "success",
      })

      return
    }

    showToast({
      title: language.t("settings.omniroute.toast.failed"),
      description: result.error,
      variant: "error",
    })
  }

  const saveSettings = async () => {
    if (saving()) return

    setSaving(true)

    const nextApiKey = clearApiKey() ? null : apiKeyDraft().trim() || undefined
    const nextTimeout = timeoutDraft().trim() ? parsedTimeout() ?? null : null

    const settingsPayload: OmniRouteSettingsPatch = {
      baseURL: baseURL().trim() || "http://localhost:20128/v1",
      timeout: nextTimeout,
    }

    if (nextApiKey !== undefined) settingsPayload.apiKey = nextApiKey

    const failed = await serverSdk.api.experimental.config
      .update({
        providers: {
          omniroute: {
            settings: settingsPayload,
          },
        },
      })
      .then(
        () => undefined,
        (err: Error) => err,
      )

    setSaving(false)

    if (failed !== undefined) {
      showToast({
        title: language.t("settings.omniroute.toast.failed"),
        description: formatServerError(failed, language.t),
        variant: "error",
      })

      return
    }

    setApiKeyDraft("")
    setClearApiKey(false)
    await loadStatus()
    showToast({
      title: language.t("settings.omniroute.toast.saved"),
      variant: "success",
    })
  }

  return (
    <>
      <div class="settings-tab-header">
        <div class="settings-tab-header-row">
          <div class="flex min-w-0 flex-col gap-1">
            <div class="flex items-center gap-2">
              <h2 class="settings-tab-title">{language.t("settings.omniroute.title")}</h2>
              <Show when={status()}>
                {(current) => (
                  <Badge variant={current().connected ? "accent" : "neutral"}>
                    {current().connected
                      ? language.t("settings.omniroute.status.connected", { count: current().modelCount })
                      : language.t("settings.omniroute.status.disconnected")}
                  </Badge>
                )}
              </Show>
            </div>
            <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.omniroute.subtitle")}</span>
          </div>
          <div class="settings-tab-header-actions">{props.headerAction}</div>
        </div>
      </div>

      <div class="settings-tab-body settings-tab-body--sectioned settings-providers">
        <div class="settings-section">
          <SettingsList>
            <SettingsRow
              title={language.t("settings.omniroute.baseUrl")}
              description={language.t("settings.omniroute.baseUrlDescription")}
            >
              <div class="w-[320px]">
                <TextInput
                  value={baseURL()}
                  onInput={(e) => setBaseURL(e.currentTarget.value)}
                  placeholder={language.t("settings.omniroute.baseUrlPlaceholder")}
                />
              </div>
            </SettingsRow>

            <SettingsRow
              title={language.t("settings.omniroute.apiKey")}
              description={
                status()?.hasApiKey && !clearApiKey()
                  ? language.t("settings.omniroute.apiKeyConfigured")
                  : language.t("settings.omniroute.apiKeyDescription")
              }
            >
              <div class="flex items-center gap-2">
                <div class="w-[260px]">
                  <TextInput
                    type={showApiKey() ? "text" : "password"}
                    value={apiKeyDraft()}
                    onInput={(e) => {
                      setClearApiKey(false)
                      setApiKeyDraft(e.currentTarget.value)
                    }}
                    placeholder={
                      status()?.hasApiKey && !clearApiKey()
                        ? "••••••••"
                        : language.t("settings.omniroute.apiKeyPlaceholder")
                    }
                  />
                </div>
                <IconButton
                  type="button"
                  size="normal"
                  variant="ghost"
                  icon={showApiKey() ? "outline-eye-slash" : "eye"}
                  aria-label={
                    showApiKey() ? language.t("settings.omniroute.hideApiKey") : language.t("settings.omniroute.showApiKey")
                  }
                  onClick={() => setShowApiKey((prev) => !prev)}
                />
                <Show when={status()?.hasApiKey && !clearApiKey()}>
                  <Button
                    size="normal"
                    variant="ghost-muted"
                    onClick={() => {
                      setClearApiKey(true)
                      setApiKeyDraft("")
                    }}
                  >
                    {language.t("common.clear")}
                  </Button>
                </Show>
              </div>
            </SettingsRow>

            <SettingsRow
              title={language.t("settings.omniroute.timeout")}
              description={language.t("settings.omniroute.timeoutDescription")}
            >
              <div class="w-[180px]">
                <TextInput
                  value={timeoutDraft()}
                  onInput={(e) => setTimeoutDraft(e.currentTarget.value)}
                  placeholder={language.t("settings.omniroute.timeoutPlaceholder")}
                />
              </div>
            </SettingsRow>
          </SettingsList>

          <div class="flex flex-wrap items-center gap-3 pt-2">
            <Button size="normal" variant="submit" disabled={testing() || saving()} onClick={() => void testAndRefresh()}>
              <Icon name="refresh" />
              {testing() ? language.t("settings.omniroute.testing") : language.t("settings.omniroute.testAndRefresh")}
            </Button>
            <Button size="normal" variant="outline" disabled={testing() || saving()} onClick={() => void saveSettings()}>
              {language.t("settings.omniroute.saveSettings")}
            </Button>
            <Show when={props.onSelectProvider}>
              {(select) => (
                <Button size="normal" variant="ghost-muted" onClick={() => select()("omniroute")}>
                  {language.t("settings.models.title")}
                </Button>
              )}
            </Show>
          </div>

          <Show when={status()?.lastError}>
            {(error) => (
              <div class="mt-2 rounded-[6px] border border-[var(--v2-state-border-critical)] bg-[var(--v2-state-bg-critical-subtle)] px-3 py-2 text-12-regular text-[var(--v2-state-fg-critical)]">
                {error()}
              </div>
            )}
          </Show>
        </div>

        <div class="settings-section">
          <h3 class="settings-section-title">
            {language.t("settings.omniroute.modelsTitle", { count: syncedModels().length })}
          </h3>
          <Show
            when={syncedModels().length > 0}
            fallback={<div class="settings-provider-empty">{language.t("settings.omniroute.modelsEmpty")}</div>}
          >
            <SettingsList variant="catalog">
              <For each={syncedModels().slice(0, 100)}>
                {(model) => (
                  <div class="settings-provider-row">
                    <div class="settings-provider-lead">
                      <div class="settings-provider-main">
                        <span class="settings-provider-name truncate">{model.name}</span>
                        <span class="text-11-regular text-v2-text-text-faint truncate">{model.id}</span>
                      </div>
                    </div>
                  </div>
                )}
              </For>
            </SettingsList>
          </Show>
        </div>
      </div>
    </>
  )
}
