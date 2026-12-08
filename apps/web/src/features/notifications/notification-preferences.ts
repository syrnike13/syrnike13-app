import { useSyncExternalStore } from 'react'
import type { Channel, Message } from '@syrnike13/api-types'
import { Effect, Option, Schema } from 'effect'

import {
  fetchUserSettingsEffect,
  setUserSettingsEffect,
} from '#/features/api/sync-api'

export type NotificationLevel = 'default' | 'all' | 'mentions' | 'nothing'
export type ServerNotificationLevel = Exclude<NotificationLevel, 'default'>

export type ServerNotificationPreference = {
  readonly muted?: boolean
  readonly level?: ServerNotificationLevel
  readonly suppressEveryone?: boolean
}

export type ChannelNotificationPreference = {
  readonly muted?: boolean
  readonly level?: NotificationLevel
}

export type NotificationPreferences = {
  readonly servers: Readonly<Record<string, ServerNotificationPreference>>
  readonly channels: Readonly<Record<string, ChannelNotificationPreference>>
}

export const EMPTY_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  servers: {},
  channels: {},
}

const STORAGE_KEY = 'syrnike13.notification-preferences.v1'
const REMOTE_SETTINGS_KEY = 'notifications'

const ServerLevelSchema = Schema.Literals(['all', 'mentions', 'nothing'])
const ChannelLevelSchema = Schema.Literals([
  'default',
  'all',
  'mentions',
  'nothing',
])

const ServerPrefSchema = Schema.Struct({
  muted: Schema.optionalKey(Schema.Boolean),
  level: Schema.optionalKey(ServerLevelSchema),
  suppressEveryone: Schema.optionalKey(Schema.Boolean),
})

const ChannelPrefSchema = Schema.Struct({
  muted: Schema.optionalKey(Schema.Boolean),
  level: Schema.optionalKey(ChannelLevelSchema),
})

const PreferencesSchema = Schema.Struct({
  servers: Schema.Record(Schema.String, ServerPrefSchema),
  channels: Schema.Record(Schema.String, ChannelPrefSchema),
})

const StoredEnvelopeSchema = Schema.Struct({
  updatedAt: Schema.Number,
  preferences: PreferencesSchema,
})

function decodePreferencesJson(raw: string): NotificationPreferences | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    const decoded = Schema.decodeUnknownOption(PreferencesSchema)(parsed)
    return Option.isSome(decoded) ? decoded.value : null
  } catch {
    return null
  }
}

function readLocalEnvelope(): {
  updatedAt: number
  preferences: NotificationPreferences
} {
  if (typeof window === 'undefined') {
    return { updatedAt: 0, preferences: EMPTY_NOTIFICATION_PREFERENCES }
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return { updatedAt: 0, preferences: EMPTY_NOTIFICATION_PREFERENCES }
    }
    const parsed: unknown = JSON.parse(raw)
    const envelope = Schema.decodeUnknownOption(StoredEnvelopeSchema)(parsed)
    if (Option.isSome(envelope)) {
      return envelope.value
    }
    const plain = Schema.decodeUnknownOption(PreferencesSchema)(parsed)
    if (Option.isSome(plain)) {
      return { updatedAt: 0, preferences: plain.value }
    }
  } catch {
    // Ignore malformed local storage
  }
  return { updatedAt: 0, preferences: EMPTY_NOTIFICATION_PREFERENCES }
}

function writeLocalEnvelope(
  updatedAt: number,
  preferences: NotificationPreferences,
) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ updatedAt, preferences }),
    )
  } catch {
    // Ignore quota/storage errors
  }
}

function compactServerPref(
  pref: ServerNotificationPreference,
): ServerNotificationPreference | null {
  const next: {
    muted?: boolean
    level?: ServerNotificationLevel
    suppressEveryone?: boolean
  } = {}
  if (pref.muted) next.muted = true
  if (pref.level && pref.level !== 'all') next.level = pref.level
  if (pref.suppressEveryone) next.suppressEveryone = true
  return Object.keys(next).length > 0 ? next : null
}

function compactChannelPref(
  pref: ChannelNotificationPreference,
): ChannelNotificationPreference | null {
  const next: {
    muted?: boolean
    level?: NotificationLevel
  } = {}
  if (pref.muted) next.muted = true
  if (pref.level && pref.level !== 'default') next.level = pref.level
  return Object.keys(next).length > 0 ? next : null
}

function channelServerId(channel: Channel | undefined): string | undefined {
  if (!channel) return undefined
  return channel.channel_type === 'TextChannel' ? channel.server : undefined
}

export function isServerMuted(
  preferences: NotificationPreferences,
  serverId: string,
): boolean {
  return Boolean(preferences.servers[serverId]?.muted)
}

export function isChannelDirectlyMuted(
  preferences: NotificationPreferences,
  channelId: string,
): boolean {
  return Boolean(preferences.channels[channelId]?.muted)
}

export function isChannelMuted(
  preferences: NotificationPreferences,
  channel: Channel | undefined,
): boolean {
  if (!channel) return false
  if (preferences.channels[channel._id]?.muted) return true
  const serverId = channelServerId(channel)
  return Boolean(serverId && preferences.servers[serverId]?.muted)
}

export function resolveEffectiveNotificationLevel(
  preferences: NotificationPreferences,
  channel: Channel | undefined,
): ServerNotificationLevel {
  if (!channel) return 'all'
  const channelLevel = preferences.channels[channel._id]?.level
  if (channelLevel && channelLevel !== 'default') {
    return channelLevel
  }
  const serverId = channelServerId(channel)
  if (serverId) {
    const serverLevel = preferences.servers[serverId]?.level
    if (serverLevel) return serverLevel
  }
  return 'all'
}

export function isMessageMentioningUser(
  message: Pick<Message, 'content' | 'mentions'>,
  currentUserId: string | null | undefined,
  options?: { suppressEveryone?: boolean },
): boolean {
  if (!currentUserId) return false
  if (
    Array.isArray(message.mentions) &&
    message.mentions.includes(currentUserId)
  ) {
    return true
  }
  if (typeof message.content !== 'string') return false
  if (
    message.content.includes(`<@${currentUserId}>`) ||
    message.content.includes(`<@!${currentUserId}>`)
  ) {
    return true
  }
  if (options?.suppressEveryone) return false
  return (
    message.content.includes('@everyone') || message.content.includes('@here')
  )
}

export function shouldNotifyForMessage(
  preferences: NotificationPreferences,
  channel: Channel | undefined,
  message: Pick<Message, 'content' | 'mentions'>,
  currentUserId: string | null | undefined,
): boolean {
  if (isChannelMuted(preferences, channel)) return false
  const level = resolveEffectiveNotificationLevel(preferences, channel)
  if (level === 'nothing') return false
  if (level === 'all') return true
  const serverId = channelServerId(channel)
  const suppressEveryone = Boolean(
    serverId && preferences.servers[serverId]?.suppressEveryone,
  )
  return isMessageMentioningUser(message, currentUserId, { suppressEveryone })
}

export function shouldShowUnreadDotForChannel(
  preferences: NotificationPreferences,
  channel: Channel,
): boolean {
  if (isChannelMuted(preferences, channel)) return false
  return resolveEffectiveNotificationLevel(preferences, channel) !== 'nothing'
}

export function shouldShowMentionBadgeForChannel(
  preferences: NotificationPreferences,
  channel: Channel,
): boolean {
  return resolveEffectiveNotificationLevel(preferences, channel) !== 'nothing'
}

let initial = readLocalEnvelope()
let state: NotificationPreferences = initial.preferences
let lastUpdatedAt = initial.updatedAt
let activeToken: string | undefined
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((listener) => listener())
}

function persistAndPush(next: NotificationPreferences) {
  state = next
  lastUpdatedAt = Date.now()
  writeLocalEnvelope(lastUpdatedAt, state)
  emit()

  const token = activeToken
  if (!token) return
  const payload = JSON.stringify(state)
  const timestamp = lastUpdatedAt
  Effect.runFork(
    setUserSettingsEffect(token, { [REMOTE_SETTINGS_KEY]: payload }, timestamp).pipe(
      Effect.catch(() => Effect.void),
    ),
  )
}

function updateServer(
  serverId: string,
  updater: (
    prev: ServerNotificationPreference,
  ) => ServerNotificationPreference,
) {
  const prev = state.servers[serverId] ?? {}
  const compacted = compactServerPref(updater(prev))
  const nextServers = { ...state.servers }
  if (compacted) {
    nextServers[serverId] = compacted
  } else {
    delete nextServers[serverId]
  }
  persistAndPush({
    ...state,
    servers: nextServers,
  })
}

function updateChannel(
  channelId: string,
  updater: (
    prev: ChannelNotificationPreference,
  ) => ChannelNotificationPreference,
) {
  const prev = state.channels[channelId] ?? {}
  const compacted = compactChannelPref(updater(prev))
  const nextChannels = { ...state.channels }
  if (compacted) {
    nextChannels[channelId] = compacted
  } else {
    delete nextChannels[channelId]
  }
  persistAndPush({
    ...state,
    channels: nextChannels,
  })
}

export const notificationPreferencesStore = {
  getState(): NotificationPreferences {
    return state
  },

  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },

  setSessionToken(token: string | undefined) {
    activeToken = token
  },

  syncFromServer(token: string) {
    activeToken = token
    return fetchUserSettingsEffect(token, [REMOTE_SETTINGS_KEY]).pipe(
      Effect.tap((response) =>
        Effect.sync(() => {
          const entry = response[REMOTE_SETTINGS_KEY]
          if (!entry) return
          const [remoteTimestamp, raw] = entry
          if (typeof remoteTimestamp !== 'number' || typeof raw !== 'string') return
          if (remoteTimestamp < lastUpdatedAt) return
          const decoded = decodePreferencesJson(raw)
          if (!decoded) return
          state = decoded
          lastUpdatedAt = remoteTimestamp
          writeLocalEnvelope(lastUpdatedAt, state)
          emit()
        }),
      ),
      Effect.catch(() => Effect.void),
    )
  },

  setServerMuted(serverId: string, muted: boolean) {
    updateServer(serverId, (prev) => ({ ...prev, muted }))
  },

  setServerLevel(serverId: string, level: ServerNotificationLevel) {
    updateServer(serverId, (prev) => ({ ...prev, level }))
  },

  setServerSuppressEveryone(serverId: string, suppressEveryone: boolean) {
    updateServer(serverId, (prev) => ({ ...prev, suppressEveryone }))
  },

  setChannelMuted(channelId: string, muted: boolean) {
    updateChannel(channelId, (prev) => ({ ...prev, muted }))
  },

  setChannelLevel(channelId: string, level: NotificationLevel) {
    updateChannel(channelId, (prev) => ({ ...prev, level }))
  },

  reset(next: NotificationPreferences = EMPTY_NOTIFICATION_PREFERENCES) {
    state = next
    lastUpdatedAt = 0
    activeToken = undefined
    writeLocalEnvelope(0, state)
    emit()
  },
}

export function useNotificationPreferences(): NotificationPreferences {
  return useSyncExternalStore(
    notificationPreferencesStore.subscribe,
    notificationPreferencesStore.getState,
    notificationPreferencesStore.getState,
  )
}
