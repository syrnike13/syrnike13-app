import { useEffect, useMemo, useState } from 'react'
import {
  AUDIO_EFFECTS_MAX_PRESETS,
  type AudioEffectsState,
  type AudioEffectSlot,
  type AudioEffectSlotUpdate,
} from '@syrnike13/platform'
import { useTranslations, type Translator } from '@syrnike13/ui/i18n'
import { Badge } from '@syrnike13/ui/primitives/badge'
import { Button } from '@syrnike13/ui/primitives/button'
import { Empty, EmptyDescription } from '@syrnike13/ui/primitives/empty'
import { Input } from '@syrnike13/ui/primitives/input'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from '@syrnike13/ui/primitives/item'
import { Kbd } from '@syrnike13/ui/primitives/kbd'
import { Separator } from '@syrnike13/ui/primitives/separator'
import { Switch } from '@syrnike13/ui/primitives/switch'

import {
  ExternalLinkIcon,
  PlusIcon,
  Settings2Icon,
} from '#/components/icons'
import { VoicePopoverRow } from '#/components/voice/voice-popover-rows'
import { comboDisplayLabel } from '#/features/hotkeys/hotkey-combo'
import { useSettingsModal } from '#/features/settings/settings-modal-context'
import { getSyrnikeDesktop } from '#/platform/runtime'

export function effectsSummaryLabel(
  state: AudioEffectsState | null,
  tVoice: Translator,
) {
  if (!state || state.slots.length === 0) return tVoice('actions.effectsEmpty')
  if (state.bypassed) return tVoice('actions.effectsOff')
  const activeCount = state.slots.filter((slot) => slot.enabled).length
  if (activeCount === 0) return tVoice('actions.effectsOff')
  return tVoice('actions.effectsActiveSummary', { count: activeCount })
}

export function isEffectsChainActive(state: AudioEffectsState | null) {
  return Boolean(
    state && !state.bypassed && state.slots.some((slot) => slot.enabled),
  )
}

function slotDisplayName(slot: AudioEffectSlot, tEffects: Translator) {
  return slot.kind === 'builtin'
    ? tEffects(`builtin.${slot.builtin}`)
    : slot.name
}

function useToggleEffectsHotkeyLabel() {
  const tHotkeys = useTranslations('settings.hotkeys')
  const [label, setLabel] = useState<string | null>(null)

  useEffect(() => {
    const desktop = getSyrnikeDesktop()
    if (!desktop) return
    let live = true
    void desktop.hotkeys.getBindings().then(
      (bindings) => {
        if (!live) return
        const match = bindings.find(
          (binding) =>
            binding.action === 'toggle-audio-effects' &&
            binding.enabled &&
            binding.combo !== null,
        )
        setLabel(match ? comboDisplayLabel(match.combo, tHotkeys) : null)
      },
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [tHotkeys])

  return label
}

/** Shared compact controls for microphone effects inside popovers and submenus. */
export function VoiceEffectsQuickMenuContent({
  state,
  onSetBypassed,
  onUpdateSlot,
  onOpenEditor,
  onApplyPreset,
  onSavePreset,
  allowSavePreset = false,
  onClose,
}: {
  state: AudioEffectsState | null
  onSetBypassed: (bypassed: boolean) => void
  onUpdateSlot: (update: AudioEffectSlotUpdate) => void
  onOpenEditor: (slotId: string) => void
  onApplyPreset: (presetId: string) => void
  onSavePreset?: (name: string) => void
  allowSavePreset?: boolean
  onClose?: () => void
}) {
  const tVoice = useTranslations('voice')
  const tEffects = useTranslations('settings.voice.effects')
  const { openSettings } = useSettingsModal()
  const hotkeyLabel = useToggleEffectsHotkeyLabel()
  const [presetName, setPresetName] = useState('')

  const slots = state?.slots ?? []
  const bypassed = state?.bypassed ?? false
  const presets = state?.presets ?? []
  const activePresetId = state?.activePresetId ?? null
  const statuses = useMemo(
    () => new Map(state?.statuses.map((status) => [status.slotId, status])),
    [state?.statuses],
  )

  const handleSavePreset = () => {
    const trimmed = presetName.trim()
    if (!trimmed || !onSavePreset) return
    onSavePreset(trimmed)
    setPresetName('')
  }

  return (
    <div className="flex flex-col gap-2">
      <Item size="xs" render={<label />}>
        <ItemContent className="min-w-0">
          <ItemTitle className="min-w-0">
            <span className="truncate">{tVoice('actions.effects')}</span>
            {hotkeyLabel ? <Kbd>{hotkeyLabel}</Kbd> : null}
          </ItemTitle>
          <ItemDescription className="truncate">
            {bypassed ? tEffects('masterBypassed') : tEffects('masterEnable')}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Switch
            checked={!bypassed}
            disabled={state === null}
            aria-label={tEffects('masterToggleAria')}
            onCheckedChange={(enabled) => onSetBypassed(!enabled)}
          />
        </ItemActions>
      </Item>

      {presets.length > 0 || (allowSavePreset && slots.length > 0) ? (
        <>
          <Separator />
          <div className="space-y-1.5 px-1">
            <p className="px-1 text-xs font-semibold text-muted-foreground">
              {tEffects('presetsTitle')}
            </p>
            {presets.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {presets.map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    size="xs"
                    variant={preset.id === activePresetId && !bypassed ? 'default' : 'outline'}
                    onClick={() => onApplyPreset(preset.id)}
                  >
                    <span className="max-w-32 truncate">{preset.name}</span>
                  </Button>
                ))}
              </div>
            ) : null}
            {allowSavePreset &&
            onSavePreset &&
            slots.length > 0 &&
            presets.length < AUDIO_EFFECTS_MAX_PRESETS ? (
              <div className="flex items-center gap-1.5 pt-0.5">
                <Input
                  value={presetName}
                  maxLength={80}
                  placeholder={tEffects('presetPlaceholder')}
                  aria-label={tEffects('presetPlaceholder')}
                  className="min-w-0 flex-1"
                  onChange={(event) => setPresetName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      handleSavePreset()
                    }
                  }}
                />
                <Button
                  type="button"
                  size="icon-xs"
                  variant="secondary"
                  disabled={presetName.trim().length === 0}
                  onClick={handleSavePreset}
                >
                  <PlusIcon />
                  <span className="sr-only">{tEffects('savePreset')}</span>
                </Button>
              </div>
            ) : null}
          </div>
        </>
      ) : null}

      <Separator />

      {slots.length === 0 ? (
        <Empty size="inline">
          <EmptyDescription>{tEffects('empty')}</EmptyDescription>
        </Empty>
      ) : (
        <div className="flex max-h-44 flex-col gap-0.5 overflow-y-auto">
          {slots.map((slot) => {
            const name = slotDisplayName(slot, tEffects)
            const status = statuses.get(slot.slotId)
            const latencyMs = status?.latencySamples
              ? Math.round(status.latencySamples / 48)
              : 0
            return (
              <Item key={slot.slotId} size="xs">
                <ItemContent className="min-w-0">
                  <ItemTitle className="min-w-0">
                    <span className="truncate">{name}</span>
                    {status?.state === 'failed' ? (
                      <Badge variant="destructive">{tEffects('failed')}</Badge>
                    ) : null}
                  </ItemTitle>
                  {slot.kind === 'vst3' || latencyMs >= 1 ? (
                    <ItemDescription className="truncate">
                      {[
                        slot.kind === 'vst3' ? slot.vendor : null,
                        latencyMs >= 1
                          ? tEffects('latency', { value: latencyMs })
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </ItemDescription>
                  ) : null}
                </ItemContent>
                <ItemActions>
                  {slot.kind === 'vst3' && status?.hasEditor ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => onOpenEditor(slot.slotId)}
                    >
                      <ExternalLinkIcon />
                      <span className="sr-only">{tEffects('openEditor')}</span>
                    </Button>
                  ) : null}
                  <Switch
                    size="sm"
                    checked={slot.enabled}
                    disabled={bypassed}
                    aria-label={tEffects('enabledAria', { name })}
                    onCheckedChange={(enabled) =>
                      onUpdateSlot({ slotId: slot.slotId, enabled })
                    }
                  />
                </ItemActions>
              </Item>
            )
          })}
        </div>
      )}

      <Separator />

      <VoicePopoverRow
        label={tVoice('actions.effectsConfigure')}
        trailing={<Settings2Icon />}
        onClick={() => {
          onClose?.()
          openSettings('voice')
        }}
      />
    </div>
  )
}
