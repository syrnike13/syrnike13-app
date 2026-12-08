// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react'
import type { Channel, Message, User } from '@syrnike13/api-types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { notificationPreferencesStore } from '#/features/notifications/notification-preferences'
import { useMessageNotifications } from '#/features/notifications/use-message-notifications'
import { syncStore } from '#/features/sync/sync-store'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  listener: { current: null as ((event: unknown) => void) | null },
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string } }) => unknown
  }) => select({ location: { pathname: '/' } }),
}))

vi.mock('#/features/auth/auth-context', () => ({
  useAuth: () => ({
    session: { token: 'session-token' },
    user: { _id: 'me' },
  }),
}))

vi.mock('#/features/events/gateway', () => ({
  eventsGateway: {
    subscribeServerEvents: (listener: (event: unknown) => void) => {
      mocks.listener.current = listener
      return () => {
        mocks.listener.current = null
      }
    },
  },
}))

const CURRENT_USER_ID = 'me'
const AUTHOR_ID = 'author-user'
const CHANNEL_ID = 'text-1'
const SERVER_ID = 'server-1'

class NotificationStub {
  static permission: NotificationPermission = 'granted'
  static instances: NotificationStub[] = []

  readonly title: string
  readonly options: NotificationOptions | undefined
  onclick: (() => void) | null = null
  readonly close = vi.fn()

  constructor(title: string, options?: NotificationOptions) {
    this.title = title
    this.options = options
    NotificationStub.instances.push(this)
  }
}

function textChannel(): Channel {
  return {
    _id: CHANNEL_ID,
    channel_type: 'TextChannel',
    server: SERVER_ID,
    name: 'general',
  }
}

function user(id: string): User {
  return {
    _id: id,
    username: id,
    discriminator: '0001',
    relationship: 'Friend',
    online: true,
  }
}

function incomingMessage(overrides: Partial<Message> = {}): Message {
  return {
    _id: 'message-1',
    channel: CHANNEL_ID,
    author: AUTHOR_ID,
    content: 'hello there',
    ...overrides,
  }
}

function emit(event: Message) {
  act(() => {
    mocks.listener.current?.({ type: 'Message', ...event })
  })
}

describe('useMessageNotifications', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    NotificationStub.instances = []
    NotificationStub.permission = 'granted'
    vi.stubGlobal('Notification', NotificationStub)
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    syncStore.reset()
    syncStore.upsertUsers([user(CURRENT_USER_ID), user(AUTHOR_ID)])
    syncStore.upsertChannel(textChannel())
    notificationPreferencesStore.reset()
    renderHook(() => useMessageNotifications())
  })

  afterEach(() => {
    syncStore.reset()
    notificationPreferencesStore.reset()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('navigates through the router when a notification is clicked', () => {
    emit(incomingMessage())

    expect(NotificationStub.instances).toHaveLength(1)
    const notification = NotificationStub.instances[0]
    const hrefBefore = window.location.href

    act(() => {
      notification?.onclick?.()
    })

    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/c/$channelId',
      params: { channelId: CHANNEL_ID },
      search: { m: undefined },
    })
    expect(notification?.close).toHaveBeenCalled()
    expect(window.location.href).toBe(hrefBefore)
  })

  it('suppresses notifications for a muted channel', () => {
    notificationPreferencesStore.reset({
      servers: {},
      channels: { [CHANNEL_ID]: { muted: true } },
    })

    emit(incomingMessage())

    expect(NotificationStub.instances).toHaveLength(0)
  })

  it('suppresses notifications for a muted server', () => {
    notificationPreferencesStore.reset({
      servers: { [SERVER_ID]: { muted: true } },
      channels: {},
    })

    emit(incomingMessage())

    expect(NotificationStub.instances).toHaveLength(0)
  })

  it('notifies on mentions only for a mentions-level channel', () => {
    notificationPreferencesStore.reset({
      servers: {},
      channels: { [CHANNEL_ID]: { level: 'mentions' } },
    })

    emit(incomingMessage())
    expect(NotificationStub.instances).toHaveLength(0)

    emit(incomingMessage({ _id: 'message-2', mentions: [CURRENT_USER_ID] }))
    expect(NotificationStub.instances).toHaveLength(1)
  })

  it('skips own messages and blocked authors', () => {
    emit(incomingMessage({ author: CURRENT_USER_ID }))
    expect(NotificationStub.instances).toHaveLength(0)

    syncStore.upsertUser({ ...user(AUTHOR_ID), relationship: 'Blocked' })
    emit(incomingMessage())
    expect(NotificationStub.instances).toHaveLength(0)
  })

  it('stays silent without notification permission', () => {
    NotificationStub.permission = 'denied'

    emit(incomingMessage())

    expect(NotificationStub.instances).toHaveLength(0)
  })
})
