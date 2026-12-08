import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Popover } from "@opencode/ui/popover"
import { TextInput } from "@opencode/ui/text-input"
import { createEffect, createMemo, createSignal, For, Show, type Component } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"

export type OmniRouteModelOption = {
  id: string
  name: string
}

export const OmniRouteModelSelect: Component<{
  models: readonly OmniRouteModelOption[]
  value: Model.Ref | undefined
  onChange: (model: Model.Ref | undefined) => void
  allowUnset?: boolean
  unsetLabel?: string
  placeholder?: string
  disabled?: boolean
  size?: "small" | "normal"
  class?: string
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

  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase()

    if (!q) return props.models

    return props.models.filter((item) => item.name.toLowerCase().includes(q) || item.id.toLowerCase().includes(q))
  })

  const currentLabel = createMemo(() => {
    const selected = props.value

    if (!selected) return props.unsetLabel ?? props.placeholder ?? language.t("lead.mode.unsetModel")

    const found = props.models.find((item) => item.id === selected.id)

    return found ? found.name : selected.id
  })

  return (
    <Popover
      open={open()}
      onOpenChange={setOpen}
      placement="bottom-start"
      gutter={6}
      class="w-[320px] max-w-[90vw] p-0"
      triggerAs={Button}
      triggerProps={{
        size: props.size ?? "normal",
        variant: "outline",
        disabled: props.disabled,
        class: `justify-between min-w-[200px] max-w-full ${props.class ?? ""}`,
      }}
      trigger={
        <span class="flex w-full items-center justify-between gap-2 min-w-0">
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
        <div class="flex max-h-[260px] flex-col overflow-y-auto">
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
            when={filtered().length > 0}
            fallback={
              <div class="px-2 py-3 text-center text-12-regular text-v2-text-text-muted">
                {language.t("lead.mode.noModels")}
              </div>
            }
          >
            <For each={filtered()}>
              {(item) => {
                const selected = () => props.value?.id === item.id

                return (
                  <button
                    type="button"
                    class="flex w-full items-center justify-between gap-2 rounded-[6px] px-2 py-1.5 text-left text-12-regular text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                    onClick={() => {
                      props.onChange({ providerID: Provider.ID.make("omniroute"), id: Model.ID.make(item.id) })
                      setOpen(false)
                    }}
                  >
                    <div class="flex min-w-0 flex-col">
                      <span class="truncate font-medium">{item.name}</span>
                      <span class="truncate text-11-regular text-v2-text-text-faint">{item.id}</span>
                    </div>
                    <Show when={selected()}>
                      <Icon name="check" size="small" class="shrink-0" />
                    </Show>
                  </button>
                )
              }}
            </For>
          </Show>
        </div>
      </div>
    </Popover>
  )
}
