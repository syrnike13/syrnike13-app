import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Effect } from 'effect'

const handleMock = vi.hoisted(() => vi.fn())
const onMock = vi.hoisted(() => vi.fn())
const clipboardWriteTextMock = vi.hoisted(() => vi.fn())
const updateDesktopLocalSettingsMock = vi.hoisted(() => vi.fn(() => ({})))
const clearDesktopSessionMock = vi.hoisted(() => vi.fn(async () => undefined))
const loadDesktopSessionMock = vi.hoisted(() => vi.fn(async () => null))
const saveDesktopSessionMock = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock('electron', () => ({
  app: {
    getVersion: () => '0.0.0',
  },
  clipboard: {
    writeText: clipboardWriteTextMock,
  },
  ipcMain: {
    handle: handleMock,
    on: onMock,
  },
}))

vi.mock('./auto-update', () => ({
  checkForDesktopUpdates: vi.fn(),
  getDesktopUpdateState: vi.fn(() => ({ status: 'idle' })),
  quitAndInstallDesktopUpdate: vi.fn(),
}))

vi.mock('./hotkeys', () => ({
  getHotkeyBindings: vi.fn(() => []),
  getHotkeyRuntimeStatus: vi.fn(() => 'not-running'),
  initializeHotkeys: vi.fn(),
  setHotkeyBindings: vi.fn(() => []),
  setHotkeysSuspended: vi.fn(),
  startHotkeyRecording: vi.fn(),
  stopHotkeyRecording: vi.fn(),
}))

vi.mock('./desktop-session', () => ({
  clearDesktopSession: clearDesktopSessionMock,
  clearDesktopSessionEffect: (filePath: string) =>
    Effect.tryPromise({
      try: () => clearDesktopSessionMock(filePath),
      catch: (cause) => cause,
    }),
  loadDesktopSession: loadDesktopSessionMock,
  loadDesktopSessionEffect: (filePath: string) =>
    Effect.tryPromise({
      try: () => loadDesktopSessionMock(filePath),
      catch: (cause) => cause,
    }),
  saveDesktopSession: saveDesktopSessionMock,
  saveDesktopSessionEffect: (filePath: string, session: unknown) =>
    Effect.tryPromise({
      try: () => saveDesktopSessionMock(filePath, session),
      catch: (cause) => cause,
    }),
}))

vi.mock('./desktop-local-settings', () => ({
  desktopLocalSettingsDefaults: vi.fn(() => ({})),
  loadDesktopLocalSettings: vi.fn(() => ({})),
  updateDesktopLocalSettings: updateDesktopLocalSettingsMock,
}))

vi.mock('./native-media-engine', () => ({
  createNativeRtcEngineAdapter: vi.fn(() => ({
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    updateDesiredMedia: vi.fn(),
    retryMedia: vi.fn(),
    subscribe: vi.fn(() => () => undefined),
    prewarmMicrophone: vi.fn(async () => undefined),
    dispose: vi.fn(),
  })),
  flushNativeMediaDiagnosticsEffect: vi.fn(() => Effect.void),
  logNativeVoiceDiagnostic: vi.fn(),
  registerNativeMediaRuntimeIpc: vi.fn(),
}))

vi.mock('./audio-effects/audio-effects-ipc', () => ({
  registerAudioEffectsIpc: vi.fn(),
}))
vi.mock('./media-permissions', () => ({
  registerDisplayMediaIpc: vi.fn(),
}))

vi.mock('./overlay-manager', () => ({
  canSetDesktopOverlaySnapshot: vi.fn(() => true),
  canUseDesktopOverlaySender: vi.fn(() => true),
  getDesktopOverlayState: vi.fn(() => ({
    available: false,
    enabled: false,
    visible: false,
    target: null,
    snapshot: { active: false, channelId: null, channelLabel: null, participants: [] },
  })),
  setDesktopOverlayEnabled: vi.fn(),
  setDesktopOverlaySettings: vi.fn(),
  setDesktopOverlaySnapshot: vi.fn(),
}))

describe('registerDesktopIpc', () => {
  beforeEach(() => {
    handleMock.mockClear()
    onMock.mockClear()
    clipboardWriteTextMock.mockClear()
    updateDesktopLocalSettingsMock.mockClear()
    clearDesktopSessionMock.mockReset().mockResolvedValue(undefined)
    loadDesktopSessionMock.mockReset().mockResolvedValue(null)
    saveDesktopSessionMock.mockReset().mockResolvedValue(undefined)
  })

  it('handles a rejected boot-time session load', async () => {
    const loadError = new Error('session file is unreadable')
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    loadDesktopSessionMock.mockRejectedValueOnce(loadError)

    try {
      const { registerDesktopIpc } = await import('./ipc')
      registerDesktopIpc(() => null, ipcOptions())

      await vi.waitFor(() => {
        expect(errorSpy).toHaveBeenCalledWith(
          '[desktop] failed to load persisted session',
          loadError,
        )
      })
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('ends a self-monitoring check when the renderer goes away', async () => {
    const { registerNativeMediaRuntimeIpc } = await import('./native-media-engine')
    const { desktopVoiceService } = await import('./voice/desktop-voice-service')
    const { registerDesktopIpc } = await import('./ipc')
    const dispatch = vi.spyOn(desktopVoiceService, 'dispatch').mockResolvedValue(
      desktopVoiceService.snapshot(),
    )
    try {
      registerDesktopIpc(() => null, ipcOptions())
      const rendererGone = vi.mocked(registerNativeMediaRuntimeIpc).mock.calls.at(-1)?.[1]
      rendererGone?.()
      expect(dispatch).toHaveBeenCalledWith({ type: 'setSelfMonitoringActive', active: false })
    } finally {
      dispatch.mockRestore()
    }
  })

  it('writes copied text through the native Electron clipboard', async () => {
    const { IPC } = await import('@syrnike13/platform')
    const { registerDesktopIpc } = await import('./ipc')
    const { win, event } = trustedMainWindow()

    registerDesktopIpc(() => win, {
      getWindowPreferences: () => ({ closeToTray: false, openAtLogin: false }),
      setCloseToTray: vi.fn(),
      setOpenAtLogin: vi.fn(),
      setTrayVoiceState: vi.fn(),
      updateLocalSettings: vi.fn(async () => ({} as never)),
      showWindow: vi.fn(),
      localSettingsPath: 'local-settings.json',
      sessionPath: 'session.json',
    })

    const registration = handleMock.mock.calls.find(
      ([channel]) => channel === IPC.clipboardWriteText,
    )

    expect(registration).toBeDefined()
    await registration?.[1](event, 'message-id-1')
    expect(clipboardWriteTextMock).toHaveBeenCalledWith('message-id-1')
  })

  it('rejects untrusted senders on sensitive IPC handlers', async () => {
    const { IPC } = await import('@syrnike13/platform')
    const { registerDesktopIpc } = await import('./ipc')
    const { win } = trustedMainWindow()

    registerDesktopIpc(() => win, ipcOptions())
    const handler = (channel: string) => handleMock.mock.calls.find(
      ([registeredChannel]) => registeredChannel === channel,
    )?.[1]

    const foreignEvent = { sender: {}, senderFrame: {} }
    expect(() => handler(IPC.clipboardWriteText)?.(foreignEvent, 'nope')).toThrow('Untrusted IPC sender')
    await expect(handler(IPC.authLoadSession)?.(foreignEvent)).rejects.toThrow('Untrusted IPC sender')
    expect(() => handler(IPC.voiceDispatch)?.(foreignEvent, { type: 'leave' })).toThrow('Untrusted IPC sender')
    await expect(handler(IPC.settingsUpdate)?.(foreignEvent, {})).rejects.toThrow('Untrusted IPC sender')
    expect(() => handler(IPC.hotkeysSetBindings)?.(foreignEvent, [])).toThrow('Untrusted IPC sender')
    expect(clipboardWriteTextMock).not.toHaveBeenCalled()
  })

  it('rejects malformed renderer input before invoking native services', async () => {
    const { IPC } = await import('@syrnike13/platform')
    const { registerDesktopIpc } = await import('./ipc')
    const setCloseToTray = vi.fn()
    const { win, event } = trustedMainWindow()

    registerDesktopIpc(() => win, {
      ...ipcOptions(),
      setCloseToTray,
    })

    const handler = (channel: string) => handleMock.mock.calls.find(
      ([registeredChannel]) => registeredChannel === channel,
    )?.[1]

    expect(() => handler(IPC.clipboardWriteText)?.(event, 42)).toThrow(
      `Invalid IPC input for ${IPC.clipboardWriteText}: text`,
    )
    expect(() => handler(IPC.windowSetCloseToTray)?.(event, 'yes')).toThrow(
      `Invalid IPC input for ${IPC.windowSetCloseToTray}: closeToTray`,
    )
    await expect(
      handler(IPC.authSaveSession)?.(event, {
        _id: '',
        user_id: 'account-a',
        token: 'token-a',
      }),
    ).rejects.toThrow(
      `Invalid IPC input for ${IPC.authSaveSession}: session`,
    )
    expect(clipboardWriteTextMock).not.toHaveBeenCalled()
    expect(setCloseToTray).not.toHaveBeenCalled()
    expect(saveDesktopSessionMock).not.toHaveBeenCalled()
  })

  it('persists observability preferences through the typed settings seam', async () => {
    const { IPC } = await import('@syrnike13/platform')
    const { registerDesktopIpc } = await import('./ipc')
    const { win, event } = trustedMainWindow()
    const saved = {
      observability: {
        anonymousNativeMetrics: false,
        nativeCrashReports: true,
      },
    }
    const updateLocalSettings = vi.fn(async () => saved as never)

    registerDesktopIpc(() => win, {
      getWindowPreferences: () => ({ closeToTray: false, openAtLogin: false }),
      setCloseToTray: vi.fn(),
      setOpenAtLogin: vi.fn(),
      setTrayVoiceState: vi.fn(),
      updateLocalSettings,
      showWindow: vi.fn(),
      localSettingsPath: 'local-settings.json',
      sessionPath: 'session.json',
    })

    const registration = handleMock.mock.calls.find(
      ([channel]) => channel === IPC.settingsUpdate,
    )
    const patch = {
      observability: {
        anonymousNativeMetrics: false,
        nativeCrashReports: true,
      },
    }
    await expect(registration?.[1](event, patch)).resolves.toBe(saved)
    expect(updateLocalSettings).toHaveBeenCalledWith(patch)
  })

  it('enqueues validated renderer incidents in the electron-main lease owner', async () => {
    const { IPC } = await import('@syrnike13/platform')
    const incidents = await import('./native-runtime/diagnostic-incidents')
    const { registerDesktopIpc } = await import('./ipc')
    const { win, event } = trustedMainWindow()
    incidents.clearNativeDiagnosticIncidentsForTests()
    incidents.configureNativeDiagnosticIncidentAccount('account-a')

    registerDesktopIpc(() => win, {
      getWindowPreferences: () => ({ closeToTray: false, openAtLogin: false }),
      setCloseToTray: vi.fn(),
      setOpenAtLogin: vi.fn(),
      setTrayVoiceState: vi.fn(),
      updateLocalSettings: vi.fn(async () => ({} as never)),
      showWindow: vi.fn(),
      localSettingsPath: 'local-settings.json',
      sessionPath: 'session.json',
    })

    const registration = handleMock.mock.calls.find(
      ([channel]) => channel === IPC.diagnosticsEnqueueIncident,
    )
    expect(registration?.[1](event, 'account-a', {
      area: 'voice',
      severity: 'error',
      triggerCode: 'runtime_lost',
    })).toBe(true)
    expect(() =>
      registration?.[1](event, 'account-a', {
        area: 'voice',
        severity: 'invalid',
        triggerCode: 'runtime_lost',
      }),
    ).toThrow(
      `Invalid IPC input for ${IPC.diagnosticsEnqueueIncident}: incident`,
    )
    expect(incidents.leaseNativeDiagnosticIncidents('account-a')?.incidents).toEqual([
      expect.objectContaining({ identity: 'renderer:voice:runtime_lost' }),
    ])
  })

  it('scopes diagnostic ownership to account identity across auth IPC transitions', async () => {
    const { IPC } = await import('@syrnike13/platform')
    const incidents = await import('./native-runtime/diagnostic-incidents')
    const { registerDesktopIpc } = await import('./ipc')
    const { win, event } = trustedMainWindow()
    incidents.clearNativeDiagnosticIncidentsForTests()

    registerDesktopIpc(() => win, {
      getWindowPreferences: () => ({ closeToTray: false, openAtLogin: false }),
      setCloseToTray: vi.fn(),
      setOpenAtLogin: vi.fn(),
      setTrayVoiceState: vi.fn(),
      updateLocalSettings: vi.fn(async () => ({} as never)),
      showWindow: vi.fn(),
      localSettingsPath: 'local-settings.json',
      sessionPath: 'session.json',
    })

    const handler = (channel: string) => handleMock.mock.calls.find(
      ([registeredChannel]) => registeredChannel === channel,
    )?.[1]
    const saveSession = handler(IPC.authSaveSession)
    const clearSession = handler(IPC.authClearSession)
    const enqueue = handler(IPC.diagnosticsEnqueueIncident)
    const lease = handler(IPC.diagnosticsLeaseNativeIncidents)
    const acknowledge = handler(IPC.diagnosticsAcknowledgeNativeIncidents)
    const release = handler(IPC.diagnosticsReleaseNativeIncidents)

    await saveSession?.(event, {
      _id: 'session-a-1',
      user_id: 'account-a',
      token: 'token-a-1',
    })
    expect(enqueue?.(event, 'account-a', {
      area: 'voice',
      severity: 'error',
      triggerCode: 'runtime_lost',
    })).toBe(true)

    await saveSession?.(event, {
      _id: 'session-a-2',
      user_id: 'account-a',
      token: 'token-a-2',
    })
    const accountABatch = lease?.(event, 'account-a')
    expect(accountABatch).toMatchObject({ accountId: 'account-a' })
    expect(accountABatch?.incidents).toHaveLength(1)

    await saveSession?.(event, {
      _id: 'session-b',
      user_id: 'account-b',
      token: 'token-b',
    })
    expect(acknowledge?.(event, 'account-a', accountABatch!.id)).toBe(false)
    expect(release?.(event, 'account-a', accountABatch!.id)).toBe(false)
    expect(lease?.(event, 'account-a')).toBeNull()

    expect(enqueue?.(event, 'account-a', rendererIncident())).toBe(false)

    expect(enqueue?.(event, 'account-b', {
      area: 'voice',
      severity: 'error',
      triggerCode: 'runtime_lost',
    })).toBe(true)
    const accountBBatch = lease?.(event, 'account-b')
    expect(accountBBatch).toMatchObject({ accountId: 'account-b' })
    expect(acknowledge?.(event, 'account-a', accountBBatch!.id)).toBe(false)
    expect(release?.(event, 'account-a', accountBBatch!.id)).toBe(false)
    expect(release?.(event, 'account-b', accountBBatch!.id)).toBe(true)
    await clearSession?.(event)
    expect(lease?.(event, 'account-b')).toBeNull()
    expect(enqueue?.(event, 'account-b', {
      area: 'voice',
      severity: 'error',
      triggerCode: 'runtime_lost',
    })).toBe(false)
  })

  it('serializes a late save before the newer clear intent reaches disk', async () => {
    const { IPC } = await import('@syrnike13/platform')
    const incidents = await import('./native-runtime/diagnostic-incidents')
    const { registerDesktopIpc } = await import('./ipc')
    const { win, event } = trustedMainWindow()
    incidents.clearNativeDiagnosticIncidentsForTests()
    const saveGate = deferred<void>()
    const diskOrder: string[] = []
    saveDesktopSessionMock.mockImplementationOnce(async () => {
      diskOrder.push('save:start')
      await saveGate.promise
      diskOrder.push('save:end')
    })
    clearDesktopSessionMock.mockImplementationOnce(async () => {
      diskOrder.push('clear')
    })

    registerDesktopIpc(() => win, ipcOptions())
    const handler = (channel: string) => handleMock.mock.calls.find(
      ([registeredChannel]) => registeredChannel === channel,
    )?.[1]
    const save = handler(IPC.authSaveSession)
    const clear = handler(IPC.authClearSession)
    const enqueue = handler(IPC.diagnosticsEnqueueIncident)
    const saving = save?.(event, storedSession('account-a', 'token-a'))
    await vi.waitFor(() => expect(saveDesktopSessionMock).toHaveBeenCalledTimes(1))

    const clearing = clear?.(event)
    expect(clearDesktopSessionMock).not.toHaveBeenCalled()
    saveGate.resolve()
    await Promise.all([saving, clearing])

    expect(diskOrder).toEqual(['save:start', 'save:end', 'clear'])
    expect(enqueue?.(event, 'account-a', rendererIncident())).toBe(false)
  })

  it('does not return a loaded session after a newer logout intent', async () => {
    const { IPC } = await import('@syrnike13/platform')
    const { registerDesktopIpc } = await import('./ipc')
    const { win, event } = trustedMainWindow()
    const loadGate = deferred<ReturnType<typeof storedSession>>()
    loadDesktopSessionMock
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(() => loadGate.promise)

    registerDesktopIpc(() => win, ipcOptions())
    await vi.waitFor(() => expect(loadDesktopSessionMock).toHaveBeenCalledTimes(1))
    const handler = (channel: string) => handleMock.mock.calls.find(
      ([registeredChannel]) => registeredChannel === channel,
    )?.[1]
    const loading = handler(IPC.authLoadSession)?.(event)
    await vi.waitFor(() => expect(loadDesktopSessionMock).toHaveBeenCalledTimes(2))

    const clearing = handler(IPC.authClearSession)?.(event)
    loadGate.resolve(storedSession('account-a', 'token-a'))

    await expect(loading).resolves.toBeNull()
    await expect(clearing).resolves.toBeUndefined()
  })

  it('serializes a late clear before the newer save intent reaches disk', async () => {
    const { IPC } = await import('@syrnike13/platform')
    const incidents = await import('./native-runtime/diagnostic-incidents')
    const { registerDesktopIpc } = await import('./ipc')
    const { win, event } = trustedMainWindow()
    incidents.clearNativeDiagnosticIncidentsForTests()
    const clearGate = deferred<void>()
    const diskOrder: string[] = []
    clearDesktopSessionMock.mockImplementationOnce(async () => {
      diskOrder.push('clear:start')
      await clearGate.promise
      diskOrder.push('clear:end')
    })
    saveDesktopSessionMock.mockImplementationOnce(async () => {
      diskOrder.push('save')
    })

    registerDesktopIpc(() => win, ipcOptions())
    const handler = (channel: string) => handleMock.mock.calls.find(
      ([registeredChannel]) => registeredChannel === channel,
    )?.[1]
    const clear = handler(IPC.authClearSession)
    const save = handler(IPC.authSaveSession)
    const enqueue = handler(IPC.diagnosticsEnqueueIncident)
    const clearing = clear?.(event)
    await vi.waitFor(() => expect(clearDesktopSessionMock).toHaveBeenCalledTimes(1))

    const saving = save?.(event, storedSession('account-b', 'token-b'))
    expect(saveDesktopSessionMock).not.toHaveBeenCalled()
    clearGate.resolve()
    await Promise.all([clearing, saving])

    expect(diskOrder).toEqual(['clear:start', 'clear:end', 'save'])
    expect(enqueue?.(event, 'account-b', rendererIncident())).toBe(true)
  })

  it('revokes account-owned diagnostics before a failing disk clear settles', async () => {
    const { IPC } = await import('@syrnike13/platform')
    const incidents = await import('./native-runtime/diagnostic-incidents')
    const { registerDesktopIpc } = await import('./ipc')
    const { win, event } = trustedMainWindow()
    incidents.clearNativeDiagnosticIncidentsForTests()
    const clearGate = deferred<void>()
    clearDesktopSessionMock.mockImplementationOnce(() => clearGate.promise)

    registerDesktopIpc(() => win, ipcOptions())
    const handler = (channel: string) => handleMock.mock.calls.find(
      ([registeredChannel]) => registeredChannel === channel,
    )?.[1]
    const save = handler(IPC.authSaveSession)
    const clear = handler(IPC.authClearSession)
    const enqueue = handler(IPC.diagnosticsEnqueueIncident)
    await save?.(event, storedSession('account-a', 'token-a'))

    const clearing = clear?.(event)
    const clearingExpectation = expect(clearing).rejects.toThrow('disk clear failed')
    expect(enqueue?.(event, 'account-a', rendererIncident())).toBe(false)
    clearGate.reject(new Error('disk clear failed'))
    await clearingExpectation
    expect(enqueue?.(event, 'account-a', rendererIncident())).toBe(false)
  })
})

function trustedMainWindow() {
  const mainFrame = { id: 'main-frame' }
  const webContents = {
    mainFrame,
    isDestroyed: () => false,
    send: vi.fn(),
  }
  const win = {
    isDestroyed: () => false,
    webContents,
  } as never
  return {
    win,
    event: { sender: webContents, senderFrame: mainFrame },
  }
}

function ipcOptions() {
  return {
    getWindowPreferences: () => ({ closeToTray: false, openAtLogin: false }),
    setCloseToTray: vi.fn(),
    setOpenAtLogin: vi.fn(),
    setTrayVoiceState: vi.fn(),
    updateLocalSettings: vi.fn(async () => ({} as never)),
    showWindow: vi.fn(),
    localSettingsPath: 'local-settings.json',
    sessionPath: 'session.json',
  }
}

function storedSession(userId: string, token: string) {
  return { _id: `session-${userId}`, user_id: userId, token }
}

function rendererIncident() {
  return {
    area: 'voice',
    severity: 'error',
    triggerCode: 'runtime_lost',
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}
