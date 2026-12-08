import { Effect, Option, Schema } from 'effect'

import { recordDiagnosticEvent } from '#/features/diagnostics/diagnostic-reporter'

export type NativeVideoSource = 'camera' | 'screen'

export type NativeVideoTrackMetadata = {
  sessionId: string
  generation: number
  trackId: string
  participantIdentity: string
  source: NativeVideoSource
  local: boolean
  sequence: number
  /** Native capture/stream generation; its sequence restarts at one. */
  captureGeneration?: number
  rendererEpoch: number
  nativeCaptureTimestampUs?: number
  runtimeEpoch?: number
  peerAlias?: string
  timelineSampled?: boolean
  electronImportedAtMs?: number
}

type NativeVideoFrameMessage = {
  type: 'syrnike-native-video-frame'
  metadata: NativeVideoTrackMetadata
  frame: VideoFrame
}

const NativeVideoSessionMetadataSchema = Schema.Struct({
  sessionId: Schema.String,
  generation: Schema.Int,
})

const NativeVideoPublicationMetadataSchema = Schema.Struct({
  trackId: Schema.String,
  participantIdentity: Schema.String,
  source: Schema.Literals(['camera', 'screen']),
  sessionId: Schema.String,
  generation: Schema.Int,
  // The sender paused the stream (its shared window is minimized).
  muted: Schema.optional(Schema.Boolean),
})

const OptionalNonNegativeInteger = Schema.optional(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
)
const OptionalNonNegative = Schema.optional(
  Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
)

const NativeVideoTrackMetadataSchema = Schema.Struct({
  ...NativeVideoPublicationMetadataSchema.fields,
  local: Schema.Boolean,
  sequence: Schema.Int,
  captureGeneration: OptionalNonNegativeInteger,
  rendererEpoch: Schema.Int,
  nativeCaptureTimestampUs: OptionalNonNegativeInteger,
  runtimeEpoch: OptionalNonNegativeInteger,
  peerAlias: Schema.optional(Schema.String),
  timelineSampled: Schema.optional(Schema.Boolean),
  electronImportedAtMs: OptionalNonNegative,
})

const TrackRemovedMessageSchema = Schema.Struct({
  type: Schema.Literal('syrnike-native-video-track-removed'),
  metadata: Schema.Struct({
    ...NativeVideoSessionMetadataSchema.fields,
    trackId: Schema.String,
    transient: Schema.optional(Schema.Boolean),
  }),
})

const SessionResetMessageSchema = Schema.Struct({
  type: Schema.Literal('syrnike-native-video-session-reset'),
  metadata: NativeVideoSessionMetadataSchema,
})

const PresentationResetMessageSchema = Schema.Struct({
  type: Schema.Literal('syrnike-native-video-presentation-reset'),
  metadata: Schema.Struct({
    ...NativeVideoSessionMetadataSchema.fields,
    trackId: Schema.String,
  }),
})

const PublicationMessageSchema = Schema.Struct({
  type: Schema.Literals([
    'syrnike-native-video-publication-available',
    'syrnike-native-video-publication-unavailable',
  ]),
  metadata: NativeVideoPublicationMetadataSchema,
})

const PublicationFailureMessageSchema = Schema.Struct({
  type: Schema.Literal('syrnike-native-video-publication-failed'),
  metadata: Schema.Struct({
    ...NativeVideoSessionMetadataSchema.fields,
    trackId: Schema.String,
    message: Schema.String,
  }),
})

const FrameMessageSchema = Schema.Struct({
  type: Schema.Literal('syrnike-native-video-frame'),
  metadata: NativeVideoTrackMetadataSchema,
  frame: Schema.Unknown.check(
    Schema.makeFilter(
      (frame) =>
        typeof VideoFrame !== 'undefined' && frame instanceof VideoFrame,
      { expected: 'a VideoFrame' },
    ),
  ),
})

type CanvasCaptureOptions = {
  fit?: 'contain' | 'cover'
  /** Explicit pixel bounds for detached capture canvases, independent of CSS and DPR. */
  backingSize?: { width: number; height: number }
  onFrame?: () => void
}

type CanvasConsumer = {
  canvas: HTMLCanvasElement
  context: CanvasRenderingContext2D
  onSizeChange?: (size: { width: number; height: number }) => void
  fit: 'contain' | 'cover'
  sourceWidth: number
  sourceHeight: number
  backingWidth: number
  backingHeight: number
  backingSize?: { width: number; height: number }
  onFrame?: () => void
}

type NativeVideoPresentationCounters = {
  framesReceived: number
  framesDrawn: number
  framesSuperseded: number
  framesDroppedNoConsumer: number
  framesDroppedHidden: number
  framesDroppedStale: number
  drawFailures: number
  canvasAttachCount: number
  canvasDetachCount: number
  presentationResets: number
  rendererEpochChanges: number
  lastFrameAt: number | null
  lastDrawAt: number | null
  sourceWidth: number
  sourceHeight: number
}

export type NativeVideoPresentationMetrics = Omit<
  NativeVideoPresentationCounters,
  'lastFrameAt' | 'lastDrawAt'
> & {
  activeConsumers: number
  canvasPixels: number
  lastFrameAgeMs?: number
  lastDrawAgeMs?: number
}

type TrackEntry = {
  metadata: NativeVideoTrackMetadata
  adapter: NativeVideoTrackAdapter
  consumers: Map<symbol, CanvasConsumer>
  pendingFrame: VideoFrame | null
  drawRequest: number | null
  presentation: NativeVideoPresentationCounters
}

type PublicationEntry = {
  sessionId: string
  generation: number
  trackId: string
  participantIdentity: string
  source: NativeVideoSource
  muted?: boolean
  error: string | null
  adapter: NativeVideoTrackAdapter
}

const LOCAL_SCREEN_PREVIEW_TRACK_ID = 'local-screen-preview'

export type NativeVideoRegistryTrack = NativeVideoTrackMetadata & {
  track: NativeVideoTrackAdapter
  consumerCount: number
}

export type NativeVideoRegistryPublication = Omit<PublicationEntry, 'adapter' | 'error'> & {
  demandTrackId: string
  track: NativeVideoTrackAdapter | null
  error?: string | null
}

export class NativeVideoTrackAdapter {
  readonly kind = 'video'

  constructor(
    readonly sid: string,
    private readonly registry: NativeVideoRegistry,
  ) {}

  attachCanvas(
    canvas: HTMLCanvasElement,
    onSizeChange?: (size: { width: number; height: number }) => void,
    options?: CanvasCaptureOptions,
  ) {
    return this.registry.attachCanvas(this.sid, canvas, onSizeChange, options)
  }

  getPresentationMetrics(now = Date.now()) {
    return this.registry.getPresentationMetrics(this.sid, now)
  }
}

export class NativeVideoRegistry {
  private readonly tracks = new Map<string, TrackEntry>()
  private readonly publications = new Map<string, PublicationEntry>()
  private readonly localScreenConsumers = new Map<symbol, CanvasConsumer>()
  private readonly localScreenAdapter = new NativeVideoTrackAdapter(
    LOCAL_SCREEN_PREVIEW_TRACK_ID,
    this,
  )
  private readonly localScreenPresentation =
    createNativeVideoPresentationCounters()
  private readonly tombstones = new Map<
    string,
    { sessionId: string; generation: number }
  >()
  private readonly listeners = new Set<() => void>()
  private activeRemoteSession: { sessionId: string; generation: number } | null =
    null
  private readonly retiredRemoteSessions = new Set<string>()
  private listening = false
  private version = 0

  start() {
    if (this.listening || typeof window === 'undefined') return
    this.listening = true
    window.addEventListener('message', this.onMessage)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange)
    }
    const replay = window.syrnikeDesktop?.media.replayRemoteVideoPublications()
    if (replay) {
      Effect.runFork(
        Effect.tryPromise({
          try: () => replay,
          catch: (cause) => cause,
        }).pipe(Effect.ignore),
      )
    }
  }

  stop() {
    if (!this.listening || typeof window === 'undefined') return
    this.listening = false
    window.removeEventListener('message', this.onMessage)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange)
    }
    for (const [trackId, entry] of this.tracks) {
      this.disposeTrack(trackId, entry, false)
    }
    this.localScreenConsumers.clear()
    this.publications.clear()
    this.tombstones.clear()
    this.activeRemoteSession = null
    this.retiredRemoteSessions.clear()
    this.notify()
  }

  clearRemote() {
    if (this.activeRemoteSession) {
      this.retireRemoteSession(this.activeRemoteSession)
      this.activeRemoteSession = null
    }
    if (!this.clearRemoteEntries()) return
    this.notify()
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getTrack(trackId: string): NativeVideoTrackAdapter | null {
    return this.tracks.get(trackId)?.adapter ?? null
  }

  getMetadata(trackId: string) {
    return this.tracks.get(trackId)?.metadata ?? null
  }

  getSnapshot = () => this.version

  getLocalScreenPreviewTrack() {
    return this.localScreenAdapter
  }

  getLocalScreenPreviewConsumerCount() {
    return this.localScreenConsumers.size
  }

  getPresentationMetrics(trackId: string, now = Date.now()) {
    const entry = trackId === LOCAL_SCREEN_PREVIEW_TRACK_ID
      ? [...this.tracks.values()].find(
          (candidate) =>
            candidate.metadata.local && candidate.metadata.source === 'screen',
        )
      : this.tracks.get(trackId)
    const presentation = entry?.presentation ??
      (trackId === LOCAL_SCREEN_PREVIEW_TRACK_ID
        ? this.localScreenPresentation
        : null)
    if (!presentation) return null
    const consumers = entry
      ? this.consumersFor(entry)
      : this.localScreenConsumers
    return {
      framesReceived: presentation.framesReceived,
      framesDrawn: presentation.framesDrawn,
      framesSuperseded: presentation.framesSuperseded,
      framesDroppedNoConsumer: presentation.framesDroppedNoConsumer,
      framesDroppedHidden: presentation.framesDroppedHidden,
      framesDroppedStale: presentation.framesDroppedStale,
      drawFailures: presentation.drawFailures,
      canvasAttachCount: presentation.canvasAttachCount,
      canvasDetachCount: presentation.canvasDetachCount,
      presentationResets: presentation.presentationResets,
      rendererEpochChanges: presentation.rendererEpochChanges,
      sourceWidth: presentation.sourceWidth,
      sourceHeight: presentation.sourceHeight,
      activeConsumers: consumers.size,
      canvasPixels: [...consumers.values()].reduce(
        (total, consumer) =>
          total + Math.max(0, consumer.canvas.width * consumer.canvas.height),
        0,
      ),
      lastFrameAgeMs: presentation.lastFrameAt == null
        ? undefined
        : Math.max(0, now - presentation.lastFrameAt),
      lastDrawAgeMs: presentation.lastDrawAt == null
        ? undefined
        : Math.max(0, now - presentation.lastDrawAt),
    } satisfies NativeVideoPresentationMetrics
  }

  listTracks(): NativeVideoRegistryTrack[] {
    return [...this.tracks.values()].map((entry) => ({
      ...entry.metadata,
      track: entry.adapter,
      consumerCount: this.consumersFor(entry).size,
    }))
  }

  listPublications(): NativeVideoRegistryPublication[] {
    return [...this.publications.values()].map(({ adapter, ...publication }) => {
      const track = this.tracks.get(publication.trackId)
      return {
        ...publication,
        demandTrackId: publication.trackId,
        track: track?.metadata.sessionId === publication.sessionId &&
            track.metadata.generation === publication.generation
          ? adapter
          : null,
      }
    })
  }

  clearPublicationError(trackId: string) {
    const publication = this.publications.get(trackId)
    if (!publication?.error) return
    publication.error = null
    this.notify()
  }

  attachCanvas(
    trackId: string,
    canvas: HTMLCanvasElement,
    onSizeChange?: (size: { width: number; height: number }) => void,
    options?: CanvasCaptureOptions,
  ) {
    const entry = this.tracks.get(trackId)
    const consumers = trackId === LOCAL_SCREEN_PREVIEW_TRACK_ID
      ? this.localScreenConsumers
      : entry
        ? this.consumersFor(entry)
        : null
    if (!consumers) return () => undefined
    const context =
      canvas.getContext('2d', { alpha: false, desynchronized: true }) ??
      canvas.getContext('2d')
    if (!context) return () => undefined
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'

    const token = Symbol(trackId)
    const presentation = entry?.presentation ??
      (trackId === LOCAL_SCREEN_PREVIEW_TRACK_ID
        ? this.localScreenPresentation
        : null)
    consumers.set(token, {
      canvas,
      context,
      onSizeChange,
      fit: options?.fit ?? 'contain',
      sourceWidth: 0,
      sourceHeight: 0,
      backingWidth: 0,
      backingHeight: 0,
      backingSize: options?.backingSize,
      onFrame: options?.onFrame,
    })
    if (presentation) presentation.canvasAttachCount += 1
    const localPreviewConsumer = consumers === this.localScreenConsumers
    if (localPreviewConsumer) this.notify()

    let attached = true
    return () => {
      if (!attached) return
      attached = false
      if (
        consumers !== this.localScreenConsumers &&
        entry &&
        this.tracks.get(trackId) !== entry
      ) {
        return
      }
      if (!consumers.delete(token)) return
      if (presentation) presentation.canvasDetachCount += 1
      if (localPreviewConsumer) this.notify()
    }
  }

  removeTrack(
    trackId: string,
    expected?: { sessionId: string; generation: number },
  ) {
    const entry = this.tracks.get(trackId)
    if (!entry) return
    if (
      expected &&
      (entry.metadata.sessionId !== expected.sessionId ||
        entry.metadata.generation !== expected.generation)
    ) {
      return
    }
    this.disposeTrack(trackId, entry)
  }

  private readonly onMessage = (event: MessageEvent<unknown>) => {
    if (event.source !== window || event.origin !== window.location.origin) return
    if (isSessionResetMessage(event.data)) {
      if (!this.isActiveRemoteSession(event.data.metadata)) return
      this.clearRemote()
      return
    }
    if (isPresentationResetMessage(event.data)) {
      const { metadata } = event.data
      const entry = this.tracks.get(metadata.trackId)
      if (!entry ||
        entry.metadata.sessionId !== metadata.sessionId ||
        entry.metadata.generation !== metadata.generation) return
      this.resetTrackPresentation(entry)
      return
    }
    if (isPublicationFailureMessage(event.data)) {
      const { metadata } = event.data
      if (!this.isActiveRemoteSession(metadata)) return
      const publication = this.publications.get(metadata.trackId)
      if (!publication || publication.sessionId !== metadata.sessionId ||
        publication.generation !== metadata.generation) return
      publication.error = metadata.message
      this.removeTrack(metadata.trackId, metadata)
      this.notify()
      return
    }
    if (isPublicationMessage(event.data)) {
      const { metadata } = event.data
      if (event.data.type === 'syrnike-native-video-publication-unavailable') {
        if (!this.isActiveRemoteSession(metadata)) return
        const publication = this.publications.get(metadata.trackId)
        if (publication &&
          (publication.sessionId !== metadata.sessionId ||
            publication.generation !== metadata.generation)) return
        this.tombstones.set(metadata.trackId, metadata)
        this.publications.delete(metadata.trackId)
        this.removeTrack(metadata.trackId, metadata)
        this.notify()
        return
      }

      if (!this.acceptRemoteSession(metadata)) return
      const current = this.publications.get(metadata.trackId)
      if (current && current.sessionId === metadata.sessionId &&
        metadata.generation < current.generation) return
      const tombstone = this.tombstones.get(metadata.trackId)
      if (tombstone && tombstone.sessionId === metadata.sessionId &&
        metadata.generation >= tombstone.generation) {
        this.tombstones.delete(metadata.trackId)
      }
      this.publications.set(metadata.trackId, {
        ...metadata,
        error: null,
        adapter: current?.sessionId === metadata.sessionId &&
            current.generation === metadata.generation
          ? current.adapter
          : new NativeVideoTrackAdapter(metadata.trackId, this),
      })
      this.notify()
      return
    }
    if (isTrackRemovedMessage(event.data)) {
      const { metadata } = event.data
      const track = this.tracks.get(metadata.trackId)
      if (!track?.metadata.local && !this.isActiveRemoteSession(metadata)) return
      const publication = this.publications.get(metadata.trackId)
      if (publication &&
        (publication.sessionId !== metadata.sessionId ||
          publication.generation !== metadata.generation)) return
      if (track &&
        (track.metadata.sessionId !== metadata.sessionId ||
          track.metadata.generation !== metadata.generation)) return
      if (metadata.transient) {
        if (track) {
          track.pendingFrame?.close()
          track.pendingFrame = null
          if (track.drawRequest !== null) {
            window.cancelAnimationFrame(track.drawRequest)
            track.drawRequest = null
          }
        }
        return
      }
      this.tombstones.set(event.data.metadata.trackId, event.data.metadata)
      this.removeTrack(event.data.metadata.trackId, event.data.metadata)
      return
    }
    if (!isFrameMessage(event.data)) return
    const { metadata, frame } = event.data
    if (!metadata.local && !this.acceptRemoteSession(metadata)) {
      frame.close()
      return
    }
    const tombstone = this.tombstones.get(metadata.trackId)
    if (tombstone) {
      if (
        tombstone.sessionId === metadata.sessionId &&
        metadata.generation <= tombstone.generation
      ) {
        frame.close()
        return
      }
      this.tombstones.delete(metadata.trackId)
    }

    let entry = this.tracks.get(metadata.trackId)
    if (
      entry &&
      (metadata.sessionId !== entry.metadata.sessionId ||
        metadata.generation !== entry.metadata.generation)
    ) {
      this.removeTrack(metadata.trackId)
      entry = undefined
    }
    const presentationEpochOrder = entry
      ? comparePresentationEpoch(metadata, entry.metadata)
      : 0
    if (entry && presentationEpochOrder < 0) {
      entry.presentation.framesDroppedStale += 1
      frame.close()
      return
    }
    const rendererEpochChanged = Boolean(entry && presentationEpochOrder > 0)
    if (entry && rendererEpochChanged) {
      entry.presentation.rendererEpochChanges += 1
      entry.pendingFrame?.close()
      entry.pendingFrame = null
      if (entry.drawRequest !== null) {
        window.cancelAnimationFrame(entry.drawRequest)
        entry.drawRequest = null
      }
      // The publication adapter is intentionally stable across renderer
      // reloads. Keep the mounted canvas consumers on the same entry; replacing
      // it would leave React attached to an orphaned consumers map because the
      // adapter identity did not change.
      entry.metadata = metadata
    }
    if (entry && presentationEpochOrder === 0 &&
      compareFrameOrder(metadata, entry.metadata) <= 0) {
      entry.presentation.framesDroppedStale += 1
      frame.close()
      return
    }

    if (!entry) {
      const publication = !metadata.local
        ? this.publications.get(metadata.trackId)
        : undefined
      entry = {
        metadata,
        adapter: publication?.adapter ??
          new NativeVideoTrackAdapter(metadata.trackId, this),
        consumers: new Map(),
        pendingFrame: null,
        drawRequest: null,
        presentation:
          metadata.local && metadata.source === 'screen'
            ? this.localScreenPresentation
            : createNativeVideoPresentationCounters(),
      }
      this.tracks.set(metadata.trackId, entry)
      this.notify()
    } else {
      entry.metadata = metadata
    }
    const width = frame.displayWidth || frame.codedWidth
    const height = frame.displayHeight || frame.codedHeight
    entry.presentation.framesReceived += 1
    entry.presentation.lastFrameAt = Date.now()
    if (width > 0 && height > 0) {
      entry.presentation.sourceWidth = width
      entry.presentation.sourceHeight = height
    }

    const publication = !metadata.local
      ? this.publications.get(metadata.trackId)
      : undefined
    if (publication?.error) {
      publication.error = null
      this.notify()
    }

    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      entry.presentation.framesDroppedHidden += 1
      frame.close()
      return
    }

    const consumers = this.consumersFor(entry)
    if (consumers.size === 0) {
      entry.presentation.framesDroppedNoConsumer += 1
      frame.close()
      return
    }
    if (entry.pendingFrame) {
      entry.presentation.framesSuperseded += 1
      entry.pendingFrame.close()
    }
    entry.pendingFrame = frame
    if (entry.drawRequest !== null) return
    try {
      entry.drawRequest = window.requestAnimationFrame(() => {
        this.drawPendingFrame(metadata.trackId, entry)
      })
    } catch {
      entry.pendingFrame = null
      frame.close()
    }
  }

  private readonly onVisibilityChange = () => {
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') return
    for (const entry of this.tracks.values()) {
      this.releasePendingFrame(entry)
    }
  }

  private resetTrackPresentation(entry: TrackEntry) {
    entry.presentation.presentationResets += 1
    this.releasePendingFrame(entry)
    for (const consumer of this.consumersFor(entry).values()) {
      const width = consumer.canvas.width
      const height = consumer.canvas.height
      consumer.canvas.width = width
      consumer.canvas.height = height
      consumer.sourceWidth = 0
      consumer.sourceHeight = 0
      consumer.backingWidth = 0
      consumer.backingHeight = 0
    }
  }

  private releasePendingFrame(entry: TrackEntry) {
    entry.pendingFrame?.close()
    entry.pendingFrame = null
    if (entry.drawRequest !== null) {
      window.cancelAnimationFrame(entry.drawRequest)
      entry.drawRequest = null
    }
  }

  private drawPendingFrame(trackId: string, entry: TrackEntry) {
    entry.drawRequest = null
    const frame = entry.pendingFrame
    entry.pendingFrame = null
    if (!frame) return
    try {
      if (this.tracks.get(trackId) !== entry) return
      const consumers = this.consumersFor(entry)
      if (consumers.size === 0) {
        entry.presentation.framesDroppedNoConsumer += 1
        return
      }
      let drawn = false
      for (const consumer of consumers.values()) {
        try {
          drawn = drawFrame(consumer, frame) || drawn
        } catch {
          entry.presentation.drawFailures += 1
          // A detached or context-lost canvas must not retain the shared frame.
        }
      }
      if (drawn) {
        entry.presentation.framesDrawn += 1
        entry.presentation.lastDrawAt = Date.now()
        recordRendererPresentation(entry.metadata, entry.presentation)
      }
    } finally {
      frame.close()
    }
  }

  private disposeTrack(
    trackId: string,
    entry: TrackEntry,
    shouldNotify = true,
  ) {
    if (this.tracks.get(trackId) !== entry) return
    this.tracks.delete(trackId)
    entry.pendingFrame?.close()
    entry.pendingFrame = null
    if (entry.drawRequest !== null) {
      window.cancelAnimationFrame(entry.drawRequest)
      entry.drawRequest = null
    }
    entry.consumers.clear()
    if (shouldNotify) this.notify()
  }

  private consumersFor(entry: TrackEntry) {
    return entry.metadata.local && entry.metadata.source === 'screen'
      ? this.localScreenConsumers
      : entry.consumers
  }

  private acceptRemoteSession(metadata: { sessionId: string; generation: number }) {
    const key = remoteSessionKey(metadata)
    if (this.retiredRemoteSessions.has(key)) return false
    const active = this.activeRemoteSession
    if (!active) {
      this.activeRemoteSession = {
        sessionId: metadata.sessionId,
        generation: metadata.generation,
      }
      return true
    }
    if (active.sessionId === metadata.sessionId &&
      active.generation === metadata.generation) return true
    if (
      active.sessionId === metadata.sessionId &&
      metadata.generation < active.generation
    ) return false

    this.retireRemoteSession(active)
    this.clearRemoteEntries()
    this.activeRemoteSession = {
      sessionId: metadata.sessionId,
      generation: metadata.generation,
    }
    return true
  }

  private isActiveRemoteSession(metadata: { sessionId: string; generation: number }) {
    return this.activeRemoteSession?.sessionId === metadata.sessionId &&
      this.activeRemoteSession.generation === metadata.generation
  }

  private retireRemoteSession(value: { sessionId: string; generation: number }) {
    const key = remoteSessionKey(value)
    if (this.retiredRemoteSessions.has(key)) return
    this.retiredRemoteSessions.add(key)
    while (this.retiredRemoteSessions.size > 256) {
      const oldest = this.retiredRemoteSessions.values().next().value
      if (oldest === undefined) break
      this.retiredRemoteSessions.delete(oldest)
    }
  }

  private clearRemoteEntries() {
    let changed = this.publications.size > 0 || this.tombstones.size > 0
    this.publications.clear()
    this.tombstones.clear()
    for (const [trackId, entry] of this.tracks) {
      if (entry.metadata.local) continue
      changed = true
      this.disposeTrack(trackId, entry, false)
    }
    return changed
  }

  private notify() {
    this.version += 1
    for (const listener of this.listeners) listener()
  }
}

/** Orders frames within one presentation epoch; a newer capture restarts sequence. */
function compareFrameOrder(
  candidate: Pick<NativeVideoTrackMetadata, 'captureGeneration' | 'sequence'>,
  current: Pick<NativeVideoTrackMetadata, 'captureGeneration' | 'sequence'>,
) {
  const candidateCapture = candidate.captureGeneration ?? 0
  const currentCapture = current.captureGeneration ?? 0
  if (candidateCapture !== currentCapture) {
    return candidateCapture < currentCapture ? -1 : 1
  }
  if (candidate.sequence === current.sequence) return 0
  return candidate.sequence < current.sequence ? -1 : 1
}

function comparePresentationEpoch(
  candidate: Pick<NativeVideoTrackMetadata, 'runtimeEpoch' | 'rendererEpoch'>,
  current: Pick<NativeVideoTrackMetadata, 'runtimeEpoch' | 'rendererEpoch'>,
) {
  const candidateRuntime = candidate.runtimeEpoch ?? 0
  const currentRuntime = current.runtimeEpoch ?? 0
  if (candidateRuntime !== currentRuntime) {
    return candidateRuntime < currentRuntime ? -1 : 1
  }
  if (candidate.rendererEpoch === current.rendererEpoch) return 0
  return candidate.rendererEpoch < current.rendererEpoch ? -1 : 1
}

function recordRendererPresentation(
  metadata: NativeVideoTrackMetadata,
  presentation: NativeVideoPresentationCounters,
) {
  if (
    !metadata.timelineSampled ||
    metadata.nativeCaptureTimestampUs === undefined ||
    metadata.runtimeEpoch === undefined
  ) return
  recordDiagnosticEvent('native-video', 'media_timeline', {
    stage: 'renderer_presented',
    sessionId: metadata.sessionId,
    generation: metadata.generation,
    trackId: metadata.trackId,
    frameSequence: metadata.sequence,
    nativeCaptureTimestampUs: metadata.nativeCaptureTimestampUs,
    runtimeEpoch: metadata.runtimeEpoch,
    rendererEpoch: metadata.rendererEpoch,
    ...(metadata.peerAlias ? { peerAlias: metadata.peerAlias } : {}),
    ...(metadata.electronImportedAtMs === undefined
      ? {}
      : {
        durationMs: Math.max(0, Date.now() - metadata.electronImportedAtMs),
      }),
    metrics: {
      framesReceived: presentation.framesReceived,
      framesDrawn: presentation.framesDrawn,
      framesSuperseded: presentation.framesSuperseded,
      framesDroppedHidden: presentation.framesDroppedHidden,
      framesDroppedStale: presentation.framesDroppedStale,
      drawFailures: presentation.drawFailures,
    },
  })
}

function createNativeVideoPresentationCounters(): NativeVideoPresentationCounters {
  return {
    framesReceived: 0,
    framesDrawn: 0,
    framesSuperseded: 0,
    framesDroppedNoConsumer: 0,
    framesDroppedHidden: 0,
    framesDroppedStale: 0,
    drawFailures: 0,
    canvasAttachCount: 0,
    canvasDetachCount: 0,
    presentationResets: 0,
    rendererEpochChanges: 0,
    lastFrameAt: null,
    lastDrawAt: null,
    sourceWidth: 0,
    sourceHeight: 0,
  }
}

function remoteSessionKey(value: { sessionId: string; generation: number }) {
  return `${value.sessionId}:${value.generation}`
}

function drawFrame(consumer: CanvasConsumer, frame: VideoFrame) {
  const sourceWidth = frame.displayWidth || frame.codedWidth
  const sourceHeight = frame.displayHeight || frame.codedHeight
  if (sourceWidth <= 0 || sourceHeight <= 0) return false

  if (
    consumer.sourceWidth !== sourceWidth ||
    consumer.sourceHeight !== sourceHeight
  ) {
    consumer.sourceWidth = sourceWidth
    consumer.sourceHeight = sourceHeight
    consumer.onSizeChange?.({ width: sourceWidth, height: sourceHeight })
  }
  const backing = canvasBackingSize(
    consumer.canvas,
    sourceWidth,
    sourceHeight,
    consumer.fit,
    consumer.backingSize,
  )
  if (
    consumer.backingWidth !== backing.width ||
    consumer.backingHeight !== backing.height
  ) {
    consumer.backingWidth = backing.width
    consumer.backingHeight = backing.height
    consumer.canvas.width = backing.width
    consumer.canvas.height = backing.height
    consumer.context.imageSmoothingEnabled = true
    consumer.context.imageSmoothingQuality = 'high'
  }
  consumer.context.drawImage(frame, 0, 0, backing.width, backing.height)
  consumer.onFrame?.()
  return true
}

function canvasBackingSize(
  canvas: HTMLCanvasElement,
  sourceWidth: number,
  sourceHeight: number,
  fit: 'contain' | 'cover',
  backingSize?: { width: number; height: number },
) {
  if (backingSize) {
    const scale = Math.min(
      1,
      backingSize.width / sourceWidth,
      backingSize.height / sourceHeight,
    )
    return {
      width: Math.max(1, Math.round(sourceWidth * scale)),
      height: Math.max(1, Math.round(sourceHeight * scale)),
    }
  }
  const measuredWidth = canvas.clientWidth
  const measuredHeight = canvas.clientHeight
  const cssWidth = Number.isFinite(measuredWidth) ? Math.max(0, measuredWidth) : 0
  const cssHeight = Number.isFinite(measuredHeight)
    ? Math.max(0, measuredHeight)
    : 0
  if (cssWidth <= 0 || cssHeight <= 0) {
    return { width: sourceWidth, height: sourceHeight }
  }

  const dpr = typeof window === 'undefined'
    ? 1
    : Math.max(1, window.devicePixelRatio || 1)
  const sourceAspect = sourceWidth / sourceHeight
  const scaleFromWidth = (cssWidth * dpr) / sourceWidth
  const scaleFromHeight = (cssHeight * dpr) / sourceHeight
  const requestedScale = fit === 'cover'
    ? Math.max(scaleFromWidth, scaleFromHeight)
    : Math.min(scaleFromWidth, scaleFromHeight)
  const scale = Math.min(1, Math.max(requestedScale, 1 / Math.max(
    sourceWidth,
    sourceHeight,
  )))
  const width = Math.max(1, Math.round(sourceWidth * scale))
  const height = Math.max(1, Math.round(width / sourceAspect))
  return {
    width: Math.min(sourceWidth, width),
    height: Math.min(sourceHeight, height),
  }
}

function isTrackRemovedMessage(value: unknown): value is {
  type: 'syrnike-native-video-track-removed'
  metadata: {
    trackId: string
    sessionId: string
    generation: number
    transient?: boolean
  }
} {
  return Option.isSome(
    Schema.decodeUnknownOption(TrackRemovedMessageSchema)(value),
  )
}

function isSessionResetMessage(value: unknown): value is {
  type: 'syrnike-native-video-session-reset'
  metadata: { sessionId: string; generation: number }
} {
  return Option.isSome(
    Schema.decodeUnknownOption(SessionResetMessageSchema)(value),
  )
}

function isPresentationResetMessage(value: unknown): value is {
  type: 'syrnike-native-video-presentation-reset'
  metadata: { sessionId: string; generation: number; trackId: string }
} {
  return Option.isSome(
    Schema.decodeUnknownOption(PresentationResetMessageSchema)(value),
  )
}

function isPublicationMessage(value: unknown): value is {
  type: 'syrnike-native-video-publication-available' |
    'syrnike-native-video-publication-unavailable'
  metadata: {
    trackId: string
    participantIdentity: string
    source: NativeVideoSource
    sessionId: string
    generation: number
  }
} {
  return Option.isSome(
    Schema.decodeUnknownOption(PublicationMessageSchema)(value),
  )
}

function isPublicationFailureMessage(value: unknown): value is {
  type: 'syrnike-native-video-publication-failed'
  metadata: {
    trackId: string
    sessionId: string
    generation: number
    message: string
  }
} {
  return Option.isSome(
    Schema.decodeUnknownOption(PublicationFailureMessageSchema)(value),
  )
}

function isFrameMessage(value: unknown): value is NativeVideoFrameMessage {
  return Option.isSome(
    Schema.decodeUnknownOption(FrameMessageSchema)(value),
  )
}

export const nativeVideoRegistry = new NativeVideoRegistry()
