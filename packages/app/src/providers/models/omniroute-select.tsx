import type { Lead } from "@opencode/schema/lead"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Badge } from "@opencode/ui/badge"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Popover } from "@opencode/ui/popover"
import { TextInput } from "@opencode/ui/text-input"
import { createEffect, createMemo, createSignal, For, Show, type Component } from "solid-js"
import {
  formatContextWindow,
  formatCostTier,
  type StageModelOption,
} from "@/providers/models/lead-state"
import { useLanguage } from "@/runtime/i18n/language"

export type OmniRouteModelOption = {
  id: string
  name: string
  providerID?: string
  providerName?: string
  variants?: readonly string[]
  contextLimit?: number
  inputCost?: number
  toolcall?: boolean
  reasoning?: boolean
}

export const LeadModelSelect: Component<{
  models: readonly (StageModelOption | OmniRouteModelOption)[]
  value: Model.Ref | undefined
  onChange: (model: Model.Ref | undefined) => void
  stage?: Lead.Stage
  allowUnset?: boolean
  unsetLabel?: string
  placeholder?: string
  disabled?: boolean
  size?: "small" | "normal"
  class?: string
  triggerLabel?: string
}> = (props) => {
  const language = useLanguage()
  const [open, setOpen] = createSignal(false)
  const [query, setQuery] = createSignal("")
  let searchRef: HTMLInputElement | undefined

  createEffect(() => {
    if (!open()) {
      setQuery("")

      return
    }

    queueMicrotask(() => searchRef?.focus())
  })

  const normalized = createMemo<StageModelOption[]>(() =>
    props.models.map((item) => ({
      providerID: item.providerID ?? "omniroute",
      providerName: item.providerName ?? (item.providerID ?? "OmniRoute"),
      id: item.id,
      name: item.name,
      variants: [...(item.variants ?? [])],
      contextLimit: item.contextLimit,
      inputCost: item.inputCost,
      toolcall: item.toolcall,
      reasoning: item.reasoning,
    })),
  )

  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase()

    if (!q) return normalized()

    return normalized().filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.providerName.toLowerCase().includes(q),
    )
  })

  const grouped = createMemo(() => {
    const map = new Map<string, { providerName: string; items: StageModelOption[] }>()

    for (const item of filtered()) {
      const existing = map.get(item.providerID)

      if (existing) {
        existing.items.push(item)
        continue
      }

      map.set(item.providerID, { providerName: item.providerName, items: [item] })
    }

    return Array.from(map.entries()).map(([providerID, group]) => ({
      providerID,
      providerName: group.providerName,
      items: group.items,
    }))
  })

  const selectedOption = createMemo(() => {
    const selected = props.value

    if (!selected) return undefined

    return normalized().find((item) => item.providerID === selected.providerID && item.id === selected.id)
  })

  const currentLabel = createMemo(() => {
    if (props.triggerLabel) return props.triggerLabel

    const selected = props.value

    if (!selected) return props.unsetLabel ?? props.placeholder ?? language.t("lead.mode.unsetModel")

    const found = selectedOption()
    const name = found ? found.name : selected.id

    return selected.variant ? `${name} (${selected.variant})` : name
  })

  const execToolWarning = createMemo(() => props.stage === "exec" && selectedOption()?.toolcall === false)

  const selectModel = (item: StageModelOption, variant?: string) => {
    props.onChange(
      Model.Ref.make({
        providerID: Provider.ID.make(item.providerID),
        id: Model.ID.make(item.id),
        variant: variant ? Model.VariantID.make(variant) : undefined,
      }),
    )
    setOpen(false)
  }

  return (
    <Popover
      open={open()}
      onOpenChange={setOpen}
      placement="bottom-start"
      gutter={6}
      class="w-[360px] max-w-[92vw] p-0"
      triggerAs={Button}
      triggerProps={{
        size: props.size ?? "normal",
        variant: "outline",
        disabled: props.disabled,
        class: `justify-between min-w-[160px] max-w-full ${props.class ?? ""}`,
      }}
      trigger={
        <span class="flex w-full min-w-0 items-center justify-between gap-2">
          <span class="truncate text-left">{currentLabel()}</span>
          <Icon name="chevron-down" size="small" class="shrink-0 opacity-70" />
        </span>
      }
    >
      <div class="flex flex-col gap-1.5 p-2">
        <TextInput
          ref={searchRef}
          appearance="small"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          placeholder={language.t("lead.mode.searchModel")}
        />
        <Show when={execToolWarning()}>
          <div class="rounded-[6px] border border-[var(--v2-state-border-warning)] bg-[var(--v2-state-bg-warning-subtle)] px-2 py-1 text-11-regular text-[var(--v2-state-fg-warning)]">
            {language.t("lead.mode.toolsWarning")}
          </div>
        </Show>
        <div class="flex max-h-[300px] flex-col gap-1 overflow-y-auto">
          <Show when={props.allowUnset}>
            <button
              type="button"
              class="flex w-full items-center justify-between rounded-[6px] px-2 py-1.5 text-left text-12-regular text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
              onClick={() => {
                props.onChange(undefined)
                setOpen(false)
              }}
            >
              <span class="truncate">{props.unsetLabel ?? language.t("lead.mode.unsetModel")}</span>
              <Show when={!props.value}>
                <Icon name="check" size="small" class="shrink-0" />
              </Show>
            </button>
          </Show>
          <Show
            when={grouped().length > 0}
            fallback={
              <div class="px-2 py-3 text-center text-12-regular text-v2-text-text-muted">
                {language.t("lead.mode.noModels")}
              </div>
            }
          >
            <For each={grouped()}>
              {(group) => (
                <div class="flex flex-col gap-0.5">
                  <div class="px-2 pt-1.5 pb-0.5 text-10-medium uppercase tracking-wide text-v2-text-text-faint">
                    {group.providerName}
                  </div>
                  <For each={group.items}>
                    {(item) => {
                      const isModelSelected = () =>
                        props.value?.providerID === item.providerID && props.value?.id === item.id

                      const ctxLabel = formatContextWindow(item.contextLimit)
                      const costLabel = formatCostTier(item.inputCost)

                      return (
                        <div class="flex flex-col rounded-[6px] hover:bg-v2-overlay-simple-overlay-hover">
                          <button
                            type="button"
                            class="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-12-regular text-v2-text-text-base"
                            onClick={() => selectModel(item)}
                          >
                            <div class="flex min-w-0 flex-col">
                              <span class="truncate font-medium">{item.name}</span>
                              <span class="truncate text-11-regular text-v2-text-text-faint">{item.id}</span>
                            </div>
                            <div class="flex shrink-0 items-center gap-1">
                              <Show when={ctxLabel}>
                                {(ctx) => <Badge variant="neutral">{ctx()}</Badge>}
                              </Show>
                              <Show when={costLabel}>
                                {(tier) => <Badge variant="neutral">{tier()}</Badge>}
                              </Show>
                              <Show when={props.stage === "exec" && item.toolcall === false}>
                                <Icon name="warning" size="small" class="text-[var(--v2-state-fg-warning)]" />
                              </Show>
                              <Show when={isModelSelected() && !props.value?.variant}>
                                <Icon name="check" size="small" class="shrink-0" />
                              </Show>
                            </div>
                          </button>
                          <Show when={item.variants.length > 0}>
                            <div class="flex flex-wrap gap-1 px-2 pb-1.5">
                              <For each={item.variants}>
                                {(variant) => {
                                  const active = () => isModelSelected() && props.value?.variant === variant

                                  return (
                                    <button
                                      type="button"
                                      class="rounded-[4px] border px-1.5 py-0.5 text-10-medium transition-colors"
                                      classList={{
                                        "border-v2-border-strong bg-v2-surface-active text-v2-text-text-strong": active(),
                                        "border-v2-border-subtle text-v2-text-text-muted hover:text-v2-text-text-base":
                                          !active(),
                                      }}
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        selectModel(item, variant)
                                      }}
                                    >
                                      {variant}
                                    </button>
                                  )
                                }}
                              </For>
                            </div>
                          </Show>
                        </div>
                      )
                    }}
                  </For>
                </div>
              )}
            </For>
          </Show>
        </div>
      </div>
    </Popover>
  )
}

export const OmniRouteModelSelect = LeadModelSelect
