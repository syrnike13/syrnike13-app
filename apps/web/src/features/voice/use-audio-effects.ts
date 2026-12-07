import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AudioEffectSlot,
  AudioEffectSlotUpdate,
  AudioEffectsState,
  AudioEffectsStats,
  AudioPluginCatalog,
} from '@syrnike13/platform'

import { getSyrnikeDesktop } from '#/platform/runtime'

const STATS_INTERVAL_MS = 1_000

/** Desktop microphone effect chain; null state outside the Windows app. */
export function useAudioEffects(options?: {
  pollStats?: boolean
  loadCatalog?: boolean
}) {
  const pollStats = options?.pollStats ?? true
  const loadCatalog = options?.loadCatalog ?? true
  const effects = getSyrnikeDesktop()?.audioEffects ?? null
  const [state, setState] = useState<AudioEffectsState | null>(null)
  const [catalog, setCatalog] = useState<AudioPluginCatalog | null>(null)
  const [stats, setStats] = useState<AudioEffectsStats | null>(null)
  const stateRef = useRef<AudioEffectsState | null>(null)
  stateRef.current = state
  const hostRunning = state?.host === 'running'
  const catalogRequested = useRef(false)

  useEffect(() => {
    if (!effects) return
    let live = true
    const offState = effects.onStateChange(next => setState(next))
    void effects.getState().then(next => { if (live) setState(next) }, () => undefined)
    const offCatalog = loadCatalog
      ? effects.onCatalogChange(next => setCatalog(next))
      : undefined
    if (loadCatalog) {
      void effects.getCatalog().then(next => { if (live) setCatalog(next) }, () => undefined)
    }
    return () => {
      live = false
      offState()
      offCatalog?.()
    }
  }, [effects, loadCatalog])

  // Load is sampled only while the effects settings are on screen.
  useEffect(() => {
    if (!effects || !hostRunning || !pollStats) {
      setStats(null)
      return
    }
    let live = true
    const poll = () => void effects.getStats().then(next => { if (live) setStats(next) }, () => undefined)
    poll()
    const timer = setInterval(poll, STATS_INTERVAL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [effects, hostRunning, pollStats])

  const setChain = useCallback((slots: readonly AudioEffectSlot[]) => {
    if (!effects) return
    // Show the new order at once; the host answer replaces the statuses.
    setState(current => current ? { ...current, slots, activePresetId: null } : current)
    void effects.setChain(slots).then(setState, () => undefined)
  }, [effects])

  const updateSlot = useCallback((update: AudioEffectSlotUpdate) => {
    if (!effects) return
    setState(current => current ? {
      ...current,
      slots: current.slots.map(slot => {
        if (slot.slotId !== update.slotId) return slot
        const controls = {
          ...(update.mix === undefined ? {} : { mix: update.mix }),
          ...(update.enabled === undefined ? {} : { enabled: update.enabled }),
        }
        return slot.kind === 'builtin'
          ? { ...slot, ...controls, params: { ...slot.params, ...update.params } }
          : { ...slot, ...controls }
      }),
    } : current)
    void effects.updateSlot(update).catch(() => undefined)
  }, [effects])

  const setBypassed = useCallback((bypassed: boolean) => {
    if (!effects) return
    setState(current => current ? { ...current, bypassed } : current)
    void effects.setBypassed(bypassed).then(setState, () => undefined)
  }, [effects])

  const toggleBypassed = useCallback(() => {
    if (!effects || !stateRef.current) return
    const next = !stateRef.current.bypassed
    setState(current => current ? { ...current, bypassed: next } : current)
    void effects.setBypassed(next).then(setState, () => undefined)
  }, [effects])

  const savePreset = useCallback((name: string) => {
    if (!effects) return
    void effects.savePreset(name).then(setState, () => undefined)
  }, [effects])

  const applyPreset = useCallback((presetId: string) => {
    if (!effects) return
    void effects.applyPreset(presetId).then(setState, () => undefined)
  }, [effects])

  const deletePreset = useCallback((presetId: string) => {
    if (!effects) return
    void effects.deletePreset(presetId).then(setState, () => undefined)
  }, [effects])

  const openEditor = useCallback((slotId: string) => {
    void effects?.openEditor(slotId).catch(() => undefined)
  }, [effects])

  const scanPlugins = useCallback(() => {
    void effects?.scanPlugins().catch(() => undefined)
  }, [effects])

  const addScanDirectory = useCallback(() => {
    void effects?.addScanDirectory().then(next => {
      if (next) setCatalog(next)
    }, () => undefined)
  }, [effects])

  const removeScanDirectory = useCallback((dirPath: string) => {
    void effects?.removeScanDirectory(dirPath).then(setCatalog, () => undefined)
  }, [effects])

  // A scan loads every installed plugin, so it runs once per mounted settings
  // screen and only when the plugin list is really opened, never as a side
  // effect of opening the voice settings or joining a call.
  const ensureCatalog = useCallback(() => {
    if (!effects || catalogRequested.current) return
    catalogRequested.current = true
    void effects.scanPlugins().catch(() => undefined)
  }, [effects])

  return {
    available: effects !== null,
    state,
    catalog,
    stats,
    setChain,
    updateSlot,
    setBypassed,
    toggleBypassed,
    savePreset,
    applyPreset,
    deletePreset,
    openEditor,
    scanPlugins,
    addScanDirectory,
    removeScanDirectory,
    ensureCatalog,
  }
}
