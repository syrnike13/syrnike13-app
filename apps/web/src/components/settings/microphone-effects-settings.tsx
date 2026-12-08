import { useMemo, useState } from 'react'
import {
  AUDIO_EFFECT_BUILTIN_KINDS,
  AUDIO_EFFECT_BUILTINS,
  AUDIO_EFFECTS_MAX_PRESETS,
  AUDIO_EFFECTS_MAX_SLOTS,
  type AudioEffectBuiltinKind,
  type AudioEffectParameterDefinition,
  type AudioEffectPresetSummary,
  type AudioEffectSlot,
  type AudioEffectSlotStatus,
  type AudioEffectSlotUpdate,
  type AudioEffectsStats,
  type AudioPluginCatalog,
  type AudioPluginInfo,
} from '@syrnike13/platform'
import { useTranslations } from '@syrnike13/ui/i18n'
import { Badge } from '@syrnike13/ui/primitives/badge'
import { Button } from '@syrnike13/ui/primitives/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@syrnike13/ui/primitives/command'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@syrnike13/ui/primitives/dialog'
import { Empty, EmptyDescription } from '@syrnike13/ui/primitives/empty'
import { Input } from '@syrnike13/ui/primitives/input'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemTitle,
} from '@syrnike13/ui/primitives/item'
import { Separator } from '@syrnike13/ui/primitives/separator'
import { Switch } from '@syrnike13/ui/primitives/switch'
import { Tabs, TabsList, TabsTrigger } from '@syrnike13/ui/primitives/tabs'

import {
  ChevronDownIcon,
  ChevronUpIcon,
  ExternalLinkIcon,
  FolderPlusIcon,
  PlusIcon,
  RefreshIcon,
  Trash2Icon,
  TriangleAlertIcon,
  XIcon,
} from '#/components/icons'
import { SettingsBlock } from '#/components/settings/settings-panels'
import { PresetSlider } from '#/components/ui/preset-slider'
import { useAudioEffects } from '#/features/voice/use-audio-effects'

const PERCENT_STOPS = [{ value: 0 }, { value: 100 }] as const

type PickerFilter = 'all' | 'builtin' | 'vst3'

function newSlotId() {
  return crypto.randomUUID()
}

function formatNumber(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(Math.abs(value) < 10 ? 1 : 0)
}

function primaryCategory(subCategories: string): string | null {
  const parts = subCategories
    .split('|')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part.toLowerCase() !== 'fx')
  return parts[0] ?? null
}

function ParameterSlider({
  definition,
  label,
  value,
  onChange,
}: {
  definition: AudioEffectParameterDefinition
  label: string
  value: number
  onChange: (value: number) => void
}) {
  const t = useTranslations('settings.voice.effects')
  const percent = definition.unit === 'percent'
  const display = (next: number) => t(`unit.${definition.unit}`, {
    value: percent ? Math.round(next * 100) : formatNumber(next),
  })
  return (
    <div className="space-y-1">
      <p className="text-sm text-muted-foreground">{label}</p>
      <PresetSlider
        stops={[{ value: definition.minimum }, { value: definition.maximum }]}
        value={value}
        mode="continuous"
        step={definition.step}
        showLabels={false}
        showMarks={false}
        onValueChange={onChange}
        formatValue={display}
        aria-label={label}
      />
    </div>
  )
}

function SlotRow({
  slot,
  status,
  index,
  count,
  bypassed,
  onMove,
  onRemove,
  updateSlot,
  openEditor,
  load,
}: {
  slot: AudioEffectSlot
  status: AudioEffectSlotStatus | undefined
  load: AudioEffectsStats['slots'][number] | undefined
  index: number
  count: number
  bypassed: boolean
  onMove: (from: number, to: number) => void
  onRemove: (slotId: string) => void
  updateSlot: (update: AudioEffectSlotUpdate) => void
  openEditor: (slotId: string) => void
}) {
  const t = useTranslations('settings.voice.effects')
  const name = slot.kind === 'builtin' ? t(`builtin.${slot.builtin}`) : slot.name
  const failed = status?.state === 'failed'
  const latencyMs = status?.latencySamples ? status.latencySamples / 48 : 0
  // A 10 ms frame is the whole budget of the realtime voice path.
  const loadText = load && load.averageUs > 0 && slot.enabled && !bypassed
    ? t('load', { ms: (load.averageUs / 1000).toFixed(2), percent: (load.averageUs / 100).toFixed(1) })
    : null

  return (
    <Item variant="outline">
      <ItemContent className="min-w-0">
        <ItemTitle className="min-w-0">
          <Badge variant="secondary">{index + 1}</Badge>
          <span className="truncate">{name}</span>
          {status?.state === 'loading' ? <Badge variant="secondary">{t('loading')}</Badge> : null}
          {failed ? (
            <Badge variant="destructive">
              <TriangleAlertIcon />
              {t('failed')}
            </Badge>
          ) : null}
        </ItemTitle>
        {slot.kind === 'vst3' || failed || latencyMs >= 1 || loadText ? (
          <ItemDescription className="truncate">
            {[
              slot.kind === 'vst3' ? slot.vendor : null,
              loadText,
              latencyMs >= 1 ? t('latency', { value: Math.round(latencyMs) }) : null,
              failed && !status?.crashed ? status?.error : null,
            ].filter(Boolean).join(' · ')}
          </ItemDescription>
        ) : null}
        {status?.crashed ? <ItemDescription className="text-destructive">{t('crashed')}</ItemDescription> : null}
        {load && load.overDeadline > 0 ? (
          <ItemDescription className="text-destructive">{t('overDeadline', { count: load.overDeadline })}</ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions>
        {slot.kind === 'vst3' && status?.hasEditor ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-label={t('openEditor')}
            onClick={() => openEditor(slot.slotId)}
          >
            <ExternalLinkIcon data-icon="inline-start" />
            {t('openEditorShort')}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" size="icon-sm" disabled={index === 0}
          onClick={() => onMove(index, index - 1)}>
          <ChevronUpIcon />
          <span className="sr-only">{t('moveUp')}</span>
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" disabled={index === count - 1}
          onClick={() => onMove(index, index + 1)}>
          <ChevronDownIcon />
          <span className="sr-only">{t('moveDown')}</span>
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" onClick={() => onRemove(slot.slotId)}>
          <Trash2Icon />
          <span className="sr-only">{t('remove')}</span>
        </Button>
        <Switch
          checked={slot.enabled}
          aria-label={t('enabledAria', { name })}
          onCheckedChange={(enabled) => updateSlot({ slotId: slot.slotId, enabled })}
        />
      </ItemActions>
      <ItemFooter className="flex-col items-stretch gap-3">
        <div className="space-y-1">
          <p className="text-sm text-muted-foreground">{t('mix')}</p>
          <PresetSlider
            stops={PERCENT_STOPS}
            value={Math.round(slot.mix * 100)}
            mode="continuous"
            step={1}
            showLabels={false}
            showMarks={false}
            disabled={!slot.enabled}
            onValueChange={(value) => updateSlot({ slotId: slot.slotId, mix: value / 100 })}
            formatValue={(value) => `${value}%`}
            aria-label={t('mixAria', { name })}
          />
        </div>
        {slot.kind === 'builtin' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {AUDIO_EFFECT_BUILTINS[slot.builtin].parameters.map((definition) => (
              <ParameterSlider
                key={definition.id}
                definition={definition}
                label={t(`param.${definition.id}`)}
                value={slot.params[definition.id] ?? definition.initial}
                onChange={(value) => updateSlot({ slotId: slot.slotId, params: { [definition.id]: value } })}
              />
            ))}
          </div>
        ) : null}
      </ItemFooter>
    </Item>
  )
}

function PluginFoldersDialog({
  open,
  onOpenChange,
  catalog,
  onAddFolder,
  onRemoveFolder,
  onRescan,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  catalog: AudioPluginCatalog | null
  onAddFolder: () => void
  onRemoveFolder: (dirPath: string) => void
  onRescan: () => void
}) {
  const t = useTranslations('settings.voice.effects')
  const defaultDirs = catalog?.defaultScanDirs ?? []
  const customDirs = catalog?.scanDirs ?? []
  const failures = catalog?.failures ?? []
  const scanning = catalog?.scanning ?? false

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('foldersTitle')}</DialogTitle>
          <DialogDescription>{t('foldersDescription')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <ItemGroup className="gap-2">
            {defaultDirs.map((dir) => (
              <Item key={dir} variant="outline" size="sm">
                <ItemContent className="min-w-0">
                  <ItemTitle className="min-w-0">
                    <span className="truncate font-mono text-xs">{dir}</span>
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Badge variant="secondary">{t('systemFolder')}</Badge>
                </ItemActions>
              </Item>
            ))}
            {customDirs.map((dir) => (
              <Item key={dir} variant="outline" size="sm">
                <ItemContent className="min-w-0">
                  <ItemTitle className="min-w-0">
                    <span className="truncate font-mono text-xs">{dir}</span>
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Badge variant="outline">{t('customFolder')}</Badge>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={scanning}
                    onClick={() => onRemoveFolder(dir)}
                  >
                    <Trash2Icon />
                    <span className="sr-only">{t('removeFolder')}</span>
                  </Button>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>

          {customDirs.length === 0 ? (
            <Empty size="inline">
              <EmptyDescription>{t('noCustomFolders')}</EmptyDescription>
            </Empty>
          ) : null}

          {failures.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-medium text-destructive">
                {t('scanFailuresTitle', { count: failures.length })}
              </p>
              <ItemGroup className="max-h-36 gap-1.5 overflow-y-auto">
                {failures.map((failure) => (
                  <Item key={failure.path} variant="outline" size="xs">
                    <ItemContent className="min-w-0">
                      <ItemTitle className="min-w-0">
                        <span className="truncate font-mono text-xs">{failure.path}</span>
                      </ItemTitle>
                      <ItemDescription className="truncate text-destructive">
                        {failure.error}
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                ))}
              </ItemGroup>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" size="sm" disabled={scanning} onClick={onRescan}>
            <RefreshIcon data-icon="inline-start" />
            {scanning ? t('scanning') : t('rescan')}
          </Button>
          <Button type="button" size="sm" disabled={scanning} onClick={onAddFolder}>
            <FolderPlusIcon data-icon="inline-start" />
            {t('addFolder')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PluginPickerDialog({
  open,
  onOpenChange,
  slots,
  catalog,
  onAddBuiltin,
  onAddPlugin,
  onRescan,
  onOpenFolders,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  slots: readonly AudioEffectSlot[]
  catalog: AudioPluginCatalog | null
  onAddBuiltin: (kind: AudioEffectBuiltinKind) => void
  onAddPlugin: (plugin: AudioPluginInfo) => void
  onRescan: () => void
  onOpenFolders: () => void
}) {
  const t = useTranslations('settings.voice.effects')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<PickerFilter>('all')
  const plugins = catalog?.plugins ?? []
  const scanning = catalog?.scanning ?? false
  const folderCount = (catalog?.defaultScanDirs.length ?? 0) + (catalog?.scanDirs.length ?? 0)

  const inChainBuiltins = useMemo(
    () => new Set(slots.filter((slot) => slot.kind === 'builtin').map((slot) => slot.builtin)),
    [slots],
  )
  const inChainPlugins = useMemo(
    () => new Set(slots.filter((slot) => slot.kind === 'vst3').map((slot) => `${slot.path}|${slot.classId}`)),
    [slots],
  )

  const needle = query.trim().toLocaleLowerCase()
  const matches = (text: string) => needle.length === 0 || text.toLocaleLowerCase().includes(needle)

  const builtins = filter === 'vst3'
    ? []
    : AUDIO_EFFECT_BUILTIN_KINDS.filter((kind) =>
        matches(`${t(`builtin.${kind}`)} ${t(`builtinDescription.${kind}`)}`),
      )
  const foundPlugins = filter === 'builtin'
    ? []
    : plugins.filter((plugin) => matches(`${plugin.name} ${plugin.vendor} ${plugin.subCategories}`))

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setQuery('')
          setFilter('all')
        }
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('pickerTitle')}</DialogTitle>
          <DialogDescription>{t('pickerDescription')}</DialogDescription>
        </DialogHeader>

        <Tabs
          value={filter}
          onValueChange={(value) => {
            if (value === 'all' || value === 'builtin' || value === 'vst3') setFilter(value)
          }}
        >
          <TabsList>
            <TabsTrigger value="all">
              {t('filterAll', { count: AUDIO_EFFECT_BUILTIN_KINDS.length + plugins.length })}
            </TabsTrigger>
            <TabsTrigger value="builtin">
              {t('filterBuiltin', { count: AUDIO_EFFECT_BUILTIN_KINDS.length })}
            </TabsTrigger>
            <TabsTrigger value="vst3">
              {t('filterVst3', { count: plugins.length })}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <Command shouldFilter={false}>
          <CommandInput value={query} onValueChange={setQuery} placeholder={t('search')} />
          <CommandList className="max-h-80">
            <CommandEmpty>{scanning ? t('scanning') : t('noPlugins')}</CommandEmpty>
            {builtins.length > 0 ? (
              <CommandGroup heading={t('builtinGroup')}>
                {builtins.map((kind) => (
                  <CommandItem
                    key={kind}
                    value={`builtin:${kind}`}
                    onSelect={() => {
                      onAddBuiltin(kind)
                      onOpenChange(false)
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium">{t(`builtin.${kind}`)}</span>
                        {inChainBuiltins.has(kind) ? (
                          <Badge variant="secondary">{t('inChain')}</Badge>
                        ) : null}
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        {t(`builtinDescription.${kind}`)}
                      </p>
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {foundPlugins.length > 0 ? (
              <CommandGroup heading={t('pluginsGroup')}>
                {foundPlugins.map((plugin) => {
                  const key = `${plugin.path}|${plugin.classId}`
                  const category = primaryCategory(plugin.subCategories)
                  return (
                    <CommandItem
                      key={key}
                      value={key}
                      onSelect={() => {
                        onAddPlugin(plugin)
                        onOpenChange(false)
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-medium">{plugin.name}</span>
                          {category ? <Badge variant="outline">{category}</Badge> : null}
                          {inChainPlugins.has(key) ? (
                            <Badge variant="secondary">{t('inChain')}</Badge>
                          ) : null}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">{plugin.vendor}</p>
                      </div>
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>

        <DialogFooter className="sm:items-center sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {t('foundSummary', { plugins: plugins.length, folders: folderCount })}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onOpenFolders}>
              <FolderPlusIcon data-icon="inline-start" />
              {t('folders')}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={scanning} onClick={onRescan}>
              <RefreshIcon data-icon="inline-start" />
              {scanning ? t('scanning') : t('rescan')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PresetsBar({
  presets,
  activePresetId,
  disabled,
  canSave,
  onSave,
  onApply,
  onDelete,
}: {
  presets: readonly AudioEffectPresetSummary[]
  activePresetId: string | null
  disabled: boolean
  canSave: boolean
  onSave: (name: string) => void
  onApply: (presetId: string) => void
  onDelete: (presetId: string) => void
}) {
  const t = useTranslations('settings.voice.effects')
  const [name, setName] = useState('')

  const handleSave = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    onSave(trimmed)
    setName('')
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={name}
          maxLength={80}
          placeholder={t('presetPlaceholder')}
          aria-label={t('presetPlaceholder')}
          className="max-w-56"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              handleSave()
            }
          }}
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={disabled || !canSave || name.trim().length === 0}
          onClick={handleSave}
        >
          {t('savePreset')}
        </Button>
      </div>
      {presets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {presets.map((preset) => (
            <div key={preset.id} className="inline-flex items-center gap-0.5">
              <Button
                type="button"
                size="sm"
                variant={preset.id === activePresetId ? 'default' : 'outline'}
                onClick={() => onApply(preset.id)}
              >
                {preset.name}
                <Badge variant="secondary">
                  {t('presetSlotsCount', { count: preset.slotCount })}
                </Badge>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => onDelete(preset.id)}
              >
                <XIcon />
                <span className="sr-only">{t('deletePreset')}</span>
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** Microphone effect chain of the Windows desktop app. */
export function MicrophoneEffectsSettings() {
  const t = useTranslations('settings.voice.effects')
  const {
    state,
    catalog,
    stats,
    setChain,
    updateSlot,
    setBypassed,
    savePreset,
    applyPreset,
    deletePreset,
    openEditor,
    scanPlugins,
    addScanDirectory,
    removeScanDirectory,
    ensureCatalog,
  } = useAudioEffects()
  const [pickerOpen, setPickerOpen] = useState(false)
  const [foldersOpen, setFoldersOpen] = useState(false)

  const slots = state?.slots ?? []
  const bypassed = state?.bypassed ?? false
  const presets = state?.presets ?? []
  const activePresetId = state?.activePresetId ?? null
  const statuses = useMemo(
    () => new Map(state?.statuses.map((status) => [status.slotId, status])),
    [state?.statuses],
  )

  const add = (slot: AudioEffectSlot) => setChain([...slots, slot])
  const move = (from: number, to: number) => {
    const next = [...slots]
    const [slot] = next.splice(from, 1)
    if (slot) next.splice(to, 0, slot)
    setChain(next)
  }

  const openPicker = () => {
    setPickerOpen(true)
    ensureCatalog()
  }

  return (
    <SettingsBlock
      title={t('title')}
      description={t('description')}
      action={
        state ? (
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {bypassed ? t('masterBypassed') : t('masterEnable')}
            </span>
            <Switch
              checked={!bypassed}
              aria-label={t('masterToggleAria')}
              onCheckedChange={(enabled) => setBypassed(!enabled)}
            />
          </div>
        ) : null
      }
    >
      <div className="space-y-3">
        {state?.host === 'failed' ? (
          <p className="flex items-start gap-2 text-sm text-destructive">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
            {t('hostFailed')}
          </p>
        ) : null}
        {state?.host === 'starting' ? (
          <p className="text-sm text-muted-foreground">{t('hostStarting')}</p>
        ) : null}

        {state ? (
          <PresetsBar
            presets={presets}
            activePresetId={activePresetId}
            disabled={state === null}
            canSave={slots.length > 0 && presets.length < AUDIO_EFFECTS_MAX_PRESETS}
            onSave={savePreset}
            onApply={applyPreset}
            onDelete={deletePreset}
          />
        ) : null}

        {presets.length > 0 || slots.length > 0 ? <Separator /> : null}

        {slots.length === 0 ? (
          <Empty size="inline">
            <EmptyDescription>{t('empty')}</EmptyDescription>
          </Empty>
        ) : (
          <ItemGroup className="gap-2">
            {slots.map((slot, index) => (
              <SlotRow
                key={slot.slotId}
                slot={slot}
                status={statuses.get(slot.slotId)}
                index={index}
                count={slots.length}
                bypassed={bypassed}
                onMove={move}
                updateSlot={updateSlot}
                openEditor={openEditor}
                load={stats?.slots.find((value) => value.slotId === slot.slotId)}
                onRemove={(slotId) => setChain(slots.filter((value) => value.slotId !== slotId))}
              />
            ))}
          </ItemGroup>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={state === null || slots.length >= AUDIO_EFFECTS_MAX_SLOTS}
            onClick={openPicker}
          >
            <PlusIcon data-icon="inline-start" />
            {t('add')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={state === null}
            onClick={() => setFoldersOpen(true)}
          >
            <FolderPlusIcon data-icon="inline-start" />
            {t('folders')}
          </Button>
          {stats ? (
            <span className="text-sm text-muted-foreground">
              {t('hostLoad', { cpu: stats.processCpuPercent.toFixed(1), memory: Math.round(stats.privateMegabytes) })}
            </span>
          ) : null}
          {catalog && catalog.failures.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              onClick={() => setFoldersOpen(true)}
            >
              {t('scanFailures', { count: catalog.failures.length })}
            </Button>
          ) : null}
        </div>
      </div>

      <PluginPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        slots={slots}
        catalog={catalog}
        onAddBuiltin={(kind) => add({
          slotId: newSlotId(), kind: 'builtin', builtin: kind,
          mix: AUDIO_EFFECT_BUILTINS[kind].initialMix, enabled: true,
          params: Object.fromEntries(AUDIO_EFFECT_BUILTINS[kind].parameters.map((value) => [value.id, value.initial])),
        })}
        onAddPlugin={(plugin) => add({
          slotId: newSlotId(), kind: 'vst3', path: plugin.path, classId: plugin.classId,
          name: plugin.name, vendor: plugin.vendor, mix: 1, enabled: true,
        })}
        onRescan={scanPlugins}
        onOpenFolders={() => {
          setPickerOpen(false)
          setFoldersOpen(true)
        }}
      />

      <PluginFoldersDialog
        open={foldersOpen}
        onOpenChange={setFoldersOpen}
        catalog={catalog}
        onAddFolder={addScanDirectory}
        onRemoveFolder={removeScanDirectory}
        onRescan={scanPlugins}
      />
    </SettingsBlock>
  )
}
