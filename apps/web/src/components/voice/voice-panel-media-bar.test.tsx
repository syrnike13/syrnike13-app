// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { VoicePanelMediaBar } from './voice-panel-media-bar'

// Navigation assertions must not start Iconify requests/timers that can outlive
// the jsdom environment. Icons are decorative in this control-flow test.
vi.mock('#/components/icons', () => ({
  ActivityIcon: () => null,
  ExternalLinkIcon: () => null,
  Loader2Icon: () => null,
  MonitorUpIcon: () => null,
  MonitorXIcon: () => null,
  PlusIcon: () => null,
  Settings2Icon: () => null,
  SoundboardIcon: () => null,
  VideoIcon: () => null,
  VideoOffIcon: () => null,
}))

const testState = vi.hoisted(() => ({
  session: { status: 'connected', channelId: 'voice-a' },
  navigate: vi.fn(() => Promise.resolve()),
  uiFeatures: { channelActivities: true, microphoneEffects: false },
  openSettings: vi.fn(),
  desktopEffects: null as null | {
    getState: ReturnType<typeof vi.fn>
    setBypassed: ReturnType<typeof vi.fn>
    updateSlot: ReturnType<typeof vi.fn>
    openEditor: ReturnType<typeof vi.fn>
    applyPreset: ReturnType<typeof vi.fn>
    savePreset: ReturnType<typeof vi.fn>
    deletePreset: ReturnType<typeof vi.fn>
    setChain: ReturnType<typeof vi.fn>
    getStats: ReturnType<typeof vi.fn>
    onStateChange: ReturnType<typeof vi.fn>
    getCatalog: ReturnType<typeof vi.fn>
    scanPlugins: ReturnType<typeof vi.fn>
    addScanDirectory: ReturnType<typeof vi.fn>
    removeScanDirectory: ReturnType<typeof vi.fn>
    onCatalogChange: ReturnType<typeof vi.fn>
  },
  hotkeyBindings: [] as Array<{ id: string; action: string; combo: { codes: string[] } | null; enabled: boolean }>,
  activitiesAllowed: true,
  activityRunning: false,
  stage: {
    activityLauncherOpen: false,
    focusedMediaId: null as string | null,
    setActivityLauncherOpen: vi.fn(),
  },
  media: {
    cameraEnabled: false,
    screenShareEnabled: false,
    screenShareStarting: false,
    mediaAvailability: {
      camera: { available: true, title: '' },
      screenShare: { available: true, title: '' },
    },
    toggleCamera: vi.fn(),
    toggleScreenShare: vi.fn(),
  },
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => testState.navigate,
}))

vi.mock('#/features/navigation/route-prefix', () => ({
  useAppRoutePrefix: () => '',
}))

vi.mock('#/features/voice/voice-session-context', () => ({
  useVoiceSession: () => testState.session,
}))

vi.mock('#/features/voice/voice-stage-context', () => ({
  useVoiceStage: () => testState.stage,
}))

vi.mock('#/features/voice/voice-media-context', () => ({
  useVoiceMedia: () => testState.media,
}))

vi.mock('#/lib/ui-feature-flags', () => ({
  uiFeatureFlags: testState.uiFeatures,
}))

vi.mock('#/features/authorization/authorization', () => ({
  canUseActivities: () => testState.activitiesAllowed,
}))

vi.mock('#/features/sync/sync-store', () => ({
  useSyncStore: (selector: (state: unknown) => unknown) => selector({}),
}))

vi.mock('#/features/activities/use-activities', () => ({
  useActivityInstance: () => (testState.activityRunning ? {} : null),
}))

vi.mock('#/features/settings/settings-modal-context', () => ({
  useSettingsModal: () => ({ openSettings: testState.openSettings }),
}))

vi.mock('#/platform/runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('#/platform/runtime')>(),
  getSyrnikeDesktop: () =>
    testState.desktopEffects
      ? {
          audioEffects: testState.desktopEffects,
          hotkeys: {
            getBindings: vi.fn(async () => testState.hotkeyBindings),
          },
        }
      : null,
}))

describe('VoicePanelMediaBar Activities button', () => {
  beforeEach(() => {
    testState.session.status = 'connected'
    testState.uiFeatures.channelActivities = true
    testState.uiFeatures.microphoneEffects = false
    testState.desktopEffects = null
    testState.hotkeyBindings = []
    testState.openSettings.mockReset()
    testState.activitiesAllowed = true
    testState.activityRunning = false
    testState.stage.activityLauncherOpen = false
    testState.stage.focusedMediaId = null
    testState.stage.setActivityLauncherOpen.mockReset()
    testState.navigate.mockClear()
  })

  afterEach(cleanup)

  it('navigates to the active voice stage before opening Activities', async () => {
    const { rerender } = render(<VoicePanelMediaBar />)
    const button = screen.getByRole('button', { name: 'Активности' })

    expect(button.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(button)
    expect(testState.navigate).toHaveBeenCalledWith({
      to: '/c/$channelId',
      params: { channelId: 'voice-a' },
      search: { m: undefined },
    })
    await vi.waitFor(() =>
      expect(testState.stage.setActivityLauncherOpen).toHaveBeenCalledWith(true),
    )

    testState.stage.activityLauncherOpen = true
    rerender(<VoicePanelMediaBar />)
    expect(
      screen
        .getByRole('button', { name: 'Активности' })
        .getAttribute('aria-pressed'),
    ).toBe('true')
  })

  it('disables Activities without the UseActivities permission', () => {
    testState.activitiesAllowed = false

    render(<VoicePanelMediaBar />)

    const button = screen.getByRole('button', {
      name: 'Активности: нет права на запуск',
    })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button)
    expect(testState.navigate).not.toHaveBeenCalled()
  })

  it('keeps Activities available to join a running one without the permission', () => {
    testState.activitiesAllowed = false
    testState.activityRunning = true

    render(<VoicePanelMediaBar />)

    expect(
      screen
        .getByRole('button', { name: 'Активности' })
        .getAttribute('aria-disabled'),
    ).not.toBe('true')
  })

  it('hides Activities outside nightly builds', () => {
    testState.uiFeatures.channelActivities = false

    render(<VoicePanelMediaBar />)

    expect(screen.queryByRole('button', { name: 'Активности' })).toBeNull()
  })

  it('shows quick microphone effects popover with hard-off, presets and hotkey badge', async () => {
    const effectsState = {
      host: 'running' as const,
      bypassed: false,
      activePresetId: 'p1',
      presets: [{ id: 'p1', name: 'Чистый голос', slotCount: 1 }],
      slots: [
        {
          slotId: 'goyo-1',
          kind: 'vst3' as const,
          path: 'C:/VST3/Goyo.vst3',
          classId: 'ABCDEF019182FAEB476F793049637462',
          name: 'Goyo',
          vendor: 'Supertone',
          mix: 1,
          enabled: true,
        },
      ],
      statuses: [{ slotId: 'goyo-1', state: 'ready' as const, hasEditor: true, latencySamples: 1694 }],
    }
    testState.uiFeatures.microphoneEffects = true
    testState.hotkeyBindings = [
      { id: 'hk1', action: 'toggle-audio-effects', combo: { codes: ['ControlLeft', 'KeyE'] }, enabled: true },
    ]
    testState.desktopEffects = {
      getState: vi.fn(async () => effectsState),
      setBypassed: vi.fn(async (bypassed: boolean) => ({ ...effectsState, bypassed })),
      updateSlot: vi.fn(async () => undefined),
      openEditor: vi.fn(async () => true),
      applyPreset: vi.fn(async (presetId: string) => ({ ...effectsState, activePresetId: presetId, bypassed: false })),
      savePreset: vi.fn(async () => effectsState),
      deletePreset: vi.fn(async () => effectsState),
      setChain: vi.fn(async () => effectsState),
      getStats: vi.fn(async () => null),
      onStateChange: vi.fn(() => () => undefined),
      getCatalog: vi.fn(async () => ({ scanning: false, plugins: [], failures: [], scanDirs: [], defaultScanDirs: [] })),
      scanPlugins: vi.fn(async () => ({ scanning: false, plugins: [], failures: [], scanDirs: [], defaultScanDirs: [] })),
      addScanDirectory: vi.fn(async () => null),
      removeScanDirectory: vi.fn(async () => ({ scanning: false, plugins: [], failures: [], scanDirs: [], defaultScanDirs: [] })),
      onCatalogChange: vi.fn(() => () => undefined),
    }

    render(<VoicePanelMediaBar />)
    const trigger = await screen.findByRole('button', { name: 'Эффекты микрофона' })
    await vi.waitFor(() => expect(trigger.getAttribute('aria-pressed')).toBe('true'))

    fireEvent.click(trigger)
    expect(await screen.findByText('Goyo')).toBeTruthy()
    expect(await screen.findByText(/Left Ctrl\+E/i)).toBeTruthy()

    // Apply preset
    fireEvent.click(screen.getByRole('button', { name: 'Чистый голос' }))
    expect(testState.desktopEffects.applyPreset).toHaveBeenCalledWith('p1')

    // Open VST3 editor
    fireEvent.click(screen.getByRole('button', { name: /окно плагина/i }))
    expect(testState.desktopEffects.openEditor).toHaveBeenCalledWith('goyo-1')

    // Hard bypass toggle
    fireEvent.click(screen.getByRole('switch', { name: /все эффекты микрофона/i }))
    expect(testState.desktopEffects.setBypassed).toHaveBeenCalledWith(true)
  })
})
