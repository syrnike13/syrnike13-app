// @vitest-environment jsdom

import type { Channel, Message } from '@syrnike13/api-types'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  EMPTY_NOTIFICATION_PREFERENCES,
  isChannelDirectlyMuted,
  isChannelMuted,
  isServerMuted,
  notificationPreferencesStore,
  resolveEffectiveNotificationLevel,
  shouldNotifyForMessage,
  shouldShowMentionBadgeForChannel,
  shouldShowUnreadDotForChannel,
  type NotificationPreferences,
} from './notification-preferences'

const mocks = vi.hoisted(() => ({
  fetchUserSettings: vi.fn(),
  setUserSettings: vi.fn(),
}))

vi.mock('#/features/api/sync-api', async () => {
  const { Effect: EffectModule } = await import('effect')
  return {
    fetchUserSettingsEffect: (...args: unknown[]) =>
      mocks.fetchUserSettings(...args),
    setUserSettingsEffect: (...args: unknown[]) =>
      mocks.setUserSettings(...args) ?? EffectModule.void,
  }
})

const CURRENT_USER_ID = 'current-user'
const SERVER_ID = 'server-1'

function textChannel(id = 'text-1'): Channel {
  return {
    _id: id,
    channel_type: 'TextChannel',
    server: SERVER_ID,
    name: id,
  }
}

function directMessage(id = 'dm-1'): Channel {
  return {
    _id: id,
    channel_type: 'DirectMessage',
    active: true,
    recipients: [CURRENT_USER_ID, 'other-user'],
  }
}

function message(overrides: Partial<Message> = {}): Message {
  return {
    _id: 'message-1',
    channel: 'text-1',
    author: 'other-user',
    content: 'hello',
    ...overrides,
  }
}

function preferences(
  overrides: Partial<NotificationPreferences> = {},
): NotificationPreferences {
  return { ...EMPTY_NOTIFICATION_PREFERENCES, ...overrides }
}

describe('notification preferences', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.setUserSettings.mockReturnValue(undefined)
    notificationPreferencesStore.reset()
  })

  afterEach(() => {
    notificationPreferencesStore.reset()
  })

  it('mutes every channel of a muted server', () => {
    const prefs = preferences({ servers: { [SERVER_ID]: { muted: true } } })

    expect(isServerMuted(prefs, SERVER_ID)).toBe(true)
    expect(isChannelMuted(prefs, textChannel())).toBe(true)
    expect(isChannelDirectlyMuted(prefs, 'text-1')).toBe(false)
    expect(shouldNotifyForMessage(prefs, textChannel(), message(), CURRENT_USER_ID)).toBe(
      false,
    )
  })

  it('mutes a single channel without touching its server', () => {
    const prefs = preferences({ channels: { 'text-1': { muted: true } } })

    expect(isChannelDirectlyMuted(prefs, 'text-1')).toBe(true)
    expect(isChannelMuted(prefs, textChannel())).toBe(true)
    expect(isChannelMuted(prefs, textChannel('text-2'))).toBe(false)
    expect(isServerMuted(prefs, SERVER_ID)).toBe(false)
  })

  it('resolves the channel override before the server level', () => {
    const serverLevel = preferences({
      servers: { [SERVER_ID]: { level: 'mentions' } },
    })
    expect(resolveEffectiveNotificationLevel(serverLevel, textChannel())).toBe(
      'mentions',
    )

    for (const level of ['all', 'mentions', 'nothing'] as const) {
      const overridden = preferences({
        servers: { [SERVER_ID]: { level: 'nothing' } },
        channels: { 'text-1': { level } },
      })
      expect(resolveEffectiveNotificationLevel(overridden, textChannel())).toBe(
        level,
      )
    }

    const fallbackToServer = preferences({
      servers: { [SERVER_ID]: { level: 'nothing' } },
      channels: { 'text-1': { level: 'default' } },
    })
    expect(
      resolveEffectiveNotificationLevel(fallbackToServer, textChannel()),
    ).toBe('nothing')

    expect(resolveEffectiveNotificationLevel(preferences(), textChannel())).toBe(
      'all',
    )
  })

  it('notifies on mentions only for the mentions level', () => {
    const prefs = preferences({
      servers: { [SERVER_ID]: { level: 'mentions' } },
    })

    expect(
      shouldNotifyForMessage(prefs, textChannel(), message(), CURRENT_USER_ID),
    ).toBe(false)
    expect(
      shouldNotifyForMessage(
        prefs,
        textChannel(),
        message({ mentions: [CURRENT_USER_ID] }),
        CURRENT_USER_ID,
      ),
    ).toBe(true)
    expect(
      shouldNotifyForMessage(
        prefs,
        textChannel(),
        message({ content: `<@${CURRENT_USER_ID}>` }),
        CURRENT_USER_ID,
      ),
    ).toBe(true)
  })

  it('never notifies for the nothing level, even on a direct mention', () => {
    const prefs = preferences({
      channels: { 'text-1': { level: 'nothing' } },
    })

    expect(
      shouldNotifyForMessage(
        prefs,
        textChannel(),
        message({ mentions: [CURRENT_USER_ID] }),
        CURRENT_USER_ID,
      ),
    ).toBe(false)
  })

  it('suppresses @everyone and @here when the server asks for it', () => {
    const suppressed = preferences({
      servers: {
        [SERVER_ID]: { level: 'mentions', suppressEveryone: true },
      },
    })
    const allowed = preferences({
      servers: { [SERVER_ID]: { level: 'mentions' } },
    })

    expect(
      shouldNotifyForMessage(
        suppressed,
        textChannel(),
        message({ content: '@everyone ship it' }),
        CURRENT_USER_ID,
      ),
    ).toBe(false)
    expect(
      shouldNotifyForMessage(
        allowed,
        textChannel(),
        message({ content: '@everyone ship it' }),
        CURRENT_USER_ID,
      ),
    ).toBe(true)
  })

  it('keeps unread dots for mentions level and hides them when muted', () => {
    const mentions = preferences({
      servers: { [SERVER_ID]: { level: 'mentions' } },
    })
    const muted = preferences({ channels: { 'text-1': { muted: true } } })
    const nothing = preferences({ channels: { 'text-1': { level: 'nothing' } } })

    expect(shouldShowUnreadDotForChannel(mentions, textChannel())).toBe(true)
    expect(shouldShowUnreadDotForChannel(muted, textChannel())).toBe(false)
    expect(shouldShowUnreadDotForChannel(nothing, textChannel())).toBe(false)
    expect(shouldShowUnreadDotForChannel(preferences(), directMessage())).toBe(
      true,
    )
  })

  it('keeps mention badges on muted channels unless the level is nothing', () => {
    const muted = preferences({ channels: { 'text-1': { muted: true } } })
    const nothing = preferences({ channels: { 'text-1': { level: 'nothing' } } })

    expect(shouldShowMentionBadgeForChannel(muted, textChannel())).toBe(true)
    expect(shouldShowMentionBadgeForChannel(nothing, textChannel())).toBe(false)
    expect(shouldShowMentionBadgeForChannel(preferences(), directMessage())).toBe(
      true,
    )
  })

  it('pushes local changes to the server once a session token is known', async () => {
    mocks.fetchUserSettings.mockReturnValue(Effect.succeed({}))

    await Effect.runPromise(notificationPreferencesStore.syncFromServer('token-1'))
    notificationPreferencesStore.setServerMuted(SERVER_ID, true)

    expect(mocks.setUserSettings).toHaveBeenCalledTimes(1)
    const call = mocks.setUserSettings.mock.calls[0]
    expect(call?.[0]).toBe('token-1')
    expect(typeof call?.[2]).toBe('number')
    const data: unknown = call?.[1]
    const payload =
      data && typeof data === 'object' && 'notifications' in data
        ? data.notifications
        : undefined
    expect(typeof payload).toBe('string')
    expect(JSON.parse(String(payload))).toEqual({
      servers: { [SERVER_ID]: { muted: true } },
      channels: {},
    })
  })

  it('keeps newer local preferences when the server copy is older', async () => {
    notificationPreferencesStore.setChannelLevel('text-1', 'nothing')
    const olderTimestamp = Date.now() - 10_000
    mocks.fetchUserSettings.mockReturnValue(
      Effect.succeed({
        notifications: [
          olderTimestamp,
          JSON.stringify({ servers: {}, channels: { 'text-1': { level: 'all' } } }),
        ],
      }),
    )

    await Effect.runPromise(notificationPreferencesStore.syncFromServer('token-1'))

    expect(
      notificationPreferencesStore.getState().channels['text-1']?.level,
    ).toBe('nothing')
  })

  it('adopts a newer server copy and ignores malformed payloads', async () => {
    notificationPreferencesStore.setChannelLevel('text-1', 'nothing')
    const newerTimestamp = Date.now() + 10_000
    mocks.fetchUserSettings.mockReturnValue(
      Effect.succeed({
        notifications: [
          newerTimestamp,
          JSON.stringify({ servers: {}, channels: { 'text-1': { level: 'mentions' } } }),
        ],
      }),
    )

    await Effect.runPromise(notificationPreferencesStore.syncFromServer('token-1'))
    expect(
      notificationPreferencesStore.getState().channels['text-1']?.level,
    ).toBe('mentions')

    mocks.fetchUserSettings.mockReturnValue(
      Effect.succeed({
        notifications: [newerTimestamp + 10_000, 'not json'],
      }),
    )
    await Effect.runPromise(notificationPreferencesStore.syncFromServer('token-1'))
    expect(
      notificationPreferencesStore.getState().channels['text-1']?.level,
    ).toBe('mentions')
  })

  it('survives a failing settings fetch', async () => {
    mocks.fetchUserSettings.mockReturnValue(Effect.fail(new Error('offline')))

    await expect(
      Effect.runPromise(notificationPreferencesStore.syncFromServer('token-1')),
    ).resolves.toBeUndefined()
    expect(notificationPreferencesStore.getState()).toEqual(
      EMPTY_NOTIFICATION_PREFERENCES,
    )
  })
})
