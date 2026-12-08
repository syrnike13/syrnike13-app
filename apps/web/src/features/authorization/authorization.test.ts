import type { Channel, Server } from '@syrnike13/api-types'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  canAccessAdmin,
  canManageChannel,
  canManageMessages,
  canManageServerChannels,
  canPinMessages,
  ChannelPermission,
} from './authorization'
import { installAuthorizationForTest } from './authorization-test-utils'
import { syncStore } from '#/features/sync/sync-store'

const server = { _id: 'server', owner: 'owner' } as never
const channel = {
  _id: 'channel',
  channel_type: 'TextChannel',
  server: 'server',
} as never

describe('backend authorization snapshot', () => {
  beforeEach(() => syncStore.reset())

  it('fails closed when a scope is absent', () => {
    expect(canAccessAdmin()).toBe(false)
    expect(canManageServerChannels(server, undefined, 'owner')).toBe(false)
    expect(canManageChannel(server, channel, undefined, 'owner')).toBe(false)
  })

  it('takes global capabilities only from the snapshot', () => {
    syncStore.handleGatewayEvent({
      type: 'AuthorizationSnapshot',
      snapshot: {
        revision: 1,
        global: 1,
        servers: {},
        channels: {},
        users: {},
      },
    })

    expect(canAccessAdmin()).toBe(true)
    expect(canManageServerChannels(server, undefined, 'admin')).toBe(false)
    expect(canManageChannel(server, channel, undefined, 'admin')).toBe(false)
  })

  it('uses channel-specific effective permissions for channel controls', () => {
    syncStore.handleGatewayEvent({
      type: 'Ready',
      authorization: {
        revision: 1,
        global: 0,
        servers: { server: ChannelPermission.ManageChannel },
        channels: { channel: 0 },
        users: {},
      },
    })

    expect(canManageServerChannels(server, undefined, 'user')).toBe(true)
    expect(canManageChannel(server, channel, undefined, 'user')).toBe(false)

    syncStore.handleGatewayEvent({
      type: 'AuthorizationSnapshot',
      snapshot: {
        revision: 2,
        global: 0,
        servers: { server: 0 },
        channels: { channel: ChannelPermission.ManageChannel },
        users: {},
      },
    })

    expect(canManageServerChannels(server, undefined, 'user')).toBe(false)
    expect(canManageChannel(server, channel, undefined, 'user')).toBe(true)
  })
})

describe('message moderation permissions', () => {
  const textChannel: Channel = {
    _id: 'text-channel',
    channel_type: 'TextChannel',
    server: 'server-1',
    name: 'general',
  }
  const directMessage: Channel = {
    _id: 'dm-channel',
    channel_type: 'DirectMessage',
    active: true,
    recipients: ['me', 'other'],
  }
  const group: Channel = {
    _id: 'group-channel',
    channel_type: 'Group',
    name: 'Group',
    owner: 'me',
    recipients: ['me', 'other'],
  }
  const serverFixture: Server = {
    _id: 'server-1',
    owner: 'owner',
    name: 'Server',
    channels: ['text-channel'],
    default_permissions: 0,
  }

  beforeEach(() => syncStore.reset())

  it('fails closed for server channels without a snapshot scope', () => {
    expect(canPinMessages(serverFixture, textChannel, undefined, 'me')).toBe(
      false,
    )
    expect(
      canManageMessages(serverFixture, textChannel, undefined, 'me'),
    ).toBe(false)
  })

  it('takes pin and manage decisions from the channel scope', () => {
    installAuthorizationForTest({
      channels: {
        'text-channel': ChannelPermission.PinMessages,
      },
    })

    expect(canPinMessages(serverFixture, textChannel, undefined, 'me')).toBe(
      true,
    )
    expect(
      canManageMessages(serverFixture, textChannel, undefined, 'me'),
    ).toBe(false)

    installAuthorizationForTest({
      channels: {
        'text-channel': ChannelPermission.ManageMessages,
      },
    })

    expect(canPinMessages(serverFixture, textChannel, undefined, 'me')).toBe(
      false,
    )
    expect(
      canManageMessages(serverFixture, textChannel, undefined, 'me'),
    ).toBe(true)
  })

  it('never takes channel moderation from the server scope', () => {
    installAuthorizationForTest({
      servers: {
        'server-1': ChannelPermission.PinMessages,
      },
      channels: { 'text-channel': 0 },
    })

    expect(canPinMessages(serverFixture, textChannel, undefined, 'me')).toBe(
      false,
    )
    expect(
      canManageMessages(serverFixture, textChannel, undefined, 'me'),
    ).toBe(false)
  })

  it('allows pinning but not moderating in direct messages and groups', () => {
    expect(canPinMessages(undefined, directMessage, undefined, 'me')).toBe(true)
    expect(canPinMessages(undefined, group, undefined, 'me')).toBe(true)
    expect(canManageMessages(undefined, directMessage, undefined, 'me')).toBe(
      false,
    )
    expect(canManageMessages(undefined, group, undefined, 'me')).toBe(false)
  })

  it('fails closed without a channel', () => {
    installAuthorizationForTest({ channels: { 'text-channel': 0 } })

    expect(canPinMessages(serverFixture, undefined, undefined, 'me')).toBe(false)
    expect(canManageMessages(serverFixture, undefined, undefined, 'me')).toBe(
      false,
    )
  })
})
