import { app, type BrowserWindow } from 'electron'
import electronUpdater from 'electron-updater'
import { Effect, Fiber, Schedule } from 'effect'

const { autoUpdater } = electronUpdater

import { IPC, type DesktopUpdateState } from '@syrnike13/platform'
import { DESKTOP_RELEASE_METADATA } from './desktop-app-identity'

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

let currentState: DesktopUpdateState = { status: 'idle' }
let getWindowRef: (() => BrowserWindow | null) | null = null
let prepareToQuitRef: (() => Promise<void> | void) | null = null
let checkTimer: Fiber.Fiber<void, never> | null = null
let started = false
let installingUpdate = false
let inFlightUpdateCheck: Fiber.Fiber<DesktopUpdateState, never> | null = null

function broadcastState() {
  const win = getWindowRef?.()
  if (!win || win.isDestroyed()) return
  win.webContents.send(IPC.updatesStateChanged, currentState)
}

function setState(state: DesktopUpdateState) {
  currentState = state
  broadcastState()
}

export function getDesktopUpdateState() {
  return currentState
}

export const checkForDesktopUpdatesEffect = Effect.fn(
  'desktop.checkForUpdates',
)(function*() {
  if (!DESKTOP_RELEASE_METADATA.autoUpdateEnabled) {
    return currentState
  }
  if (!app.isPackaged) return currentState
  return yield* Fiber.join(startUpdateCheck())
})

export function checkForDesktopUpdates() {
  return Effect.runPromise(checkForDesktopUpdatesEffect())
}

function startUpdateCheck() {
  if (inFlightUpdateCheck) return inFlightUpdateCheck

  let fiber: Fiber.Fiber<DesktopUpdateState, never>
  const operation = Effect.sync(() => {
    setState({ status: 'checking' })
  }).pipe(
    Effect.andThen(
      Effect.tryPromise({
        try: () => autoUpdater.checkForUpdates(),
        catch: (cause) => cause,
      }),
    ),
    Effect.catch((error) =>
      Effect.sync(() => {
        setState({
          status: 'error',
          message:
            error instanceof Error
              ? error.message
              : 'Не удалось проверить обновления',
        })
      }),
    ),
    Effect.map(() => currentState),
    Effect.ensuring(
      Effect.sync(() => {
        if (inFlightUpdateCheck === fiber) inFlightUpdateCheck = null
      }),
    ),
  )
  fiber = Effect.runFork(operation)
  inFlightUpdateCheck = fiber
  return fiber
}

export function quitAndInstallDesktopUpdate() {
  if (!DESKTOP_RELEASE_METADATA.autoUpdateEnabled) return
  if (!app.isPackaged) return
  if (installingUpdate) return
  installingUpdate = true

  if ('version' in currentState && typeof currentState.version === 'string') {
    setState({ status: 'installing', version: currentState.version })
  }

  Effect.runFork(
    Effect.tryPromise({
      try: () => Promise.resolve(prepareToQuitRef?.()),
      catch: (cause) => cause,
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          console.error('[desktop] failed to dispose resources before update install', error)
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          autoUpdater.quitAndInstall(true, true)
        }),
      ),
    ),
  )
}

export function initializeDesktopAutoUpdate(
  getWindow: () => BrowserWindow | null,
  prepareToQuit: () => Promise<void> | void,
) {
  if (!DESKTOP_RELEASE_METADATA.autoUpdateEnabled) return
  if (!app.isPackaged || started) return
  started = true
  installingUpdate = false
  getWindowRef = getWindow
  prepareToQuitRef = prepareToQuit

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowDowngrade = false

  autoUpdater.on('checking-for-update', () => {
    setState({ status: 'checking' })
  })

  autoUpdater.on('update-available', (info) => {
    setState({ status: 'available', version: info.version })
  })

  autoUpdater.on('update-not-available', () => {
    setState({ status: 'idle' })
  })

  autoUpdater.on('download-progress', (progress) => {
    setState({
      status: 'downloading',
      percent: progress.percent,
    })
  })

  autoUpdater.on('update-downloaded', (info) => {
    setState({ status: 'ready', version: info.version })
  })

  autoUpdater.on('error', (error) => {
    console.error('[desktop] auto-update error', error)
    setState({
      status: 'error',
      message: error.message,
    })
  })

  void checkForDesktopUpdates()

  checkTimer = Effect.runFork(
    checkForDesktopUpdatesEffect().pipe(
      Effect.ignore,
      Effect.schedule(Schedule.spaced(CHECK_INTERVAL_MS)),
      Effect.delay(CHECK_INTERVAL_MS),
      Effect.asVoid,
    ),
  )
}

export function disposeDesktopAutoUpdate() {
  if (checkTimer) {
    Effect.runFork(Fiber.interrupt(checkTimer))
    checkTimer = null
  }
}
