// @vitest-environment jsdom

import { renderHook } from '@testing-library/react'
import type { Channel, Server, User } from '@syrnike13/api-types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ChannelPermission } from '#/features/authorization/authorization'
import { installAuthorizationForTest } from '#/features/authorization/authorization-test-utils'
import { channelSearchRequest } from '#/features/navigation/channel-search-request'
import { useGlobalShortcuts } from '#/features/navigation/use-global-shortcuts'
import { syncStore } from '#/features/sync/sync-store'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  ackChannel: vi.fn(),
  ackServer: vi.fn(),
  pathname: { current: '/c/text-1' },
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string } }) => unknown
  }) => select({ location: { pathname: mocks.pathname.current } }),
}))

vi.mock('#/features/auth/auth-context', () => ({
  useAuth: () => ({
    session: { token: 'session-token' },
    user: { _id: 'me' },
  }),
}))

vi.mock('#/features/api/sync-api', async () => {
  const { Effect } = await import('effect')
  return {
    ackChannelEffect: (...args: unknown[]) => {
      mocks.ackChannel(...args)
      return Effect.void
    },
    ackServerEffect: (...args: unknown[]) => {
      mocks.ackServer(...args)
      return Effect.void
    },
  }
})

const SERVER_ID = 'server-1'
const CURRENT_USER_ID = 'me'

function textChannel(id: string, name: string, lastMessageId: string): Channel {
  return {
    _id: id,
    channel_type: 'TextChannel',
    server: SERVER_ID,
    name,
    last_message_id: lastMessageId,
  }
}

function directMessage(id: string, other: string, lastMessageId: string): Channel {
  return {
    _id: id,
    channel_type: 'DirectMessage',
    active: true,
    recipients: [CURRENT_USER_ID, other],
    last_message_id: lastMessageId,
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

const server: Server = {
  _id: SERVER_ID,
  owner: 'owner',
  name: 'Server',
  channels: ['text-1', 'text-2'],
  default_permissions: 0,
}

function seedServerChannels() {
  installAuthorizationForTest({
    channels: {
      'text-1': ChannelPermission.ViewChannel,
      'text-2': ChannelPermission.ViewChannel,
    },
  })
  syncStore.upsertServer(server)
  syncStore.upsertChannel(textChannel('text-1', 'Alpha', 'message-2'))
  syncStore.upsertChannel(textChannel('text-2', 'Beta', 'message-2'))
  syncStore.setChannelLastRead('text-1', 'message-1')
  syncStore.setChannelLastRead('text-2', 'message-1')
  syncStore.setSelectedServerId(SERVER_ID)
}

function press(init: KeyboardEventInit, target: EventTarget = window) {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  })
  target.dispatchEvent(event)
  return event
}

describe('useGlobalShortcuts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    syncStore.reset()
    mocks.pathname.current = '/c/text-1'
    document.body.innerHTML = ''
  })

  afterEach(() => {
    syncStore.reset()
    document.body.innerHTML = ''
  })

  it('marks every server channel read on Shift+Escape', () => {
    seedServerChannels()
    renderHook(() => useGlobalShortcuts())

    press({ key: 'Escape', shiftKey: true })

    expect(syncStore.getState().unreads['text-1']?.lastId).toBe('message-2')
    expect(syncStore.getState().unreads['text-2']?.lastId).toBe('message-2')
    expect(mocks.ackServer).toHaveBeenCalledWith('session-token', SERVER_ID)
  })

  it('marks the open channel read on Escape', () => {
    seedServerChannels()
    renderHook(() => useGlobalShortcuts())

    press({ key: 'Escape' })

    expect(syncStore.getState().unreads['text-1']?.lastId).toBe('message-2')
    expect(syncStore.getState().unreads['text-2']?.lastId).toBe('message-1')
    expect(mocks.ackChannel).toHaveBeenCalledWith(
      'session-token',
      'text-1',
      'message-2',
    )
  })

  it('ignores Escape while a dialog is open', () => {
    seedServerChannels()
    renderHook(() => useGlobalShortcuts())
    const dialog = document.createElement('div')
    dialog.setAttribute('data-slot', 'dialog-content')
    document.body.append(dialog)

    press({ key: 'Escape' })
    press({ key: 'Escape', shiftKey: true })

    expect(mocks.ackChannel).not.toHaveBeenCalled()
    expect(mocks.ackServer).not.toHaveBeenCalled()
  })

  it('ignores Escape while an input holds unsaved text', () => {
    seedServerChannels()
    renderHook(() => useGlobalShortcuts())
    const input = document.createElement('input')
    input.value = 'draft'
    document.body.append(input)
    input.focus()

    press({ key: 'Escape' }, input)

    expect(mocks.ackChannel).not.toHaveBeenCalled()
    expect(syncStore.getState().unreads['text-1']?.lastId).toBe('message-1')
  })

  it('steps to the next and previous text channel of the server', () => {
    seedServerChannels()
    const { rerender } = renderHook(() => useGlobalShortcuts())

    press({ key: 'ArrowDown', altKey: true })
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: '/c/$channelId',
      params: { channelId: 'text-2' },
      search: { m: undefined },
    })

    mocks.pathname.current = '/c/text-2'
    rerender()
    press({ key: 'ArrowUp', altKey: true })
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: '/c/$channelId',
      params: { channelId: 'text-1' },
      search: { m: undefined },
    })
  })

  it('stays on the first and last channel instead of wrapping around', () => {
    seedServerChannels()
    const { rerender } = renderHook(() => useGlobalShortcuts())

    press({ key: 'ArrowUp', altKey: true })
    expect(mocks.navigate).not.toHaveBeenCalled()

    mocks.pathname.current = '/c/text-2'
    rerender()
    press({ key: 'ArrowDown', altKey: true })
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('steps between direct messages outside a server', () => {
    syncStore.upsertUsers([user('me'), user('bob')])
    syncStore.upsertChannel(directMessage('dm-1', 'bob', 'message-1'))
    mocks.pathname.current = '/c/dm-1'
    renderHook(() => useGlobalShortcuts())

    press({ key: 'ArrowDown', altKey: true })

    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('asks the header search to open on Ctrl+F and cancels browser find', () => {
    seedServerChannels()
    renderHook(() => useGlobalShortcuts())
    const request = vi.spyOn(channelSearchRequest, 'request')

    const event = press({ key: 'f', ctrlKey: true })

    expect(request).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('leaves browser find alone outside a channel route', () => {
    seedServerChannels()
    mocks.pathname.current = '/'
    renderHook(() => useGlobalShortcuts())
    const request = vi.spyOn(channelSearchRequest, 'request')

    const event = press({ key: 'f', metaKey: true })

    expect(request).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })
})
