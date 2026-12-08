import { Effect } from 'effect'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Channel, Message, Server, User } from '@syrnike13/api-types'
import { createTranslator } from '@syrnike13/ui/i18n'

import en from '#/messages/en.json'
import {
  hasSearchPredicate,
  oldestMessageId,
  parseSearchQuery,
  searchServerMessages,
} from '#/features/search/server-message-search'
import { syncStore } from '#/features/sync/sync-store'

const mocks = vi.hoisted(() => ({
  apiRequestEffect: vi.fn(),
}))

vi.mock('#/lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/lib/api/client')>()),
  apiRequestEffect: (...args: unknown[]) => mocks.apiRequestEffect(...args),
}))

const t = createTranslator(en, 'en', 'chat')

const SERVER_ID = 'server-1'

const textChannel = (id: string, name: string): Channel => ({
  _id: id,
  channel_type: 'TextChannel',
  server: SERVER_ID,
  name,
  description: null,
  nsfw: false,
  slowmode: 0,
  default_permissions: null,
})

const user = (id: string, username: string): User => ({
  _id: id,
  username,
  discriminator: '0001',
  relationship: 'Friend',
  online: true,
})

const message = (
  id: string,
  channel: string,
  author = 'user-1',
  content = 'hello',
): Message => ({ _id: id, channel, author, content })

const alice = user('user-1', 'alice')
const bob = user('user-2', 'bob')

function seedServer() {
  const server: Server = {
    _id: SERVER_ID,
    owner: 'user-1',
    name: 'Server',
    channels: ['channel-a', 'channel-b'],
    default_permissions: 0,
  }
  syncStore.upsertServer(server)
  syncStore.upsertChannel(textChannel('channel-a', 'general'))
  syncStore.upsertChannel(textChannel('channel-b', 'random'))
  syncStore.upsertUsers([alice, bob])
}

function run(parsed: ReturnType<typeof parseSearchQuery>, options = {}) {
  return Effect.runPromise(
    searchServerMessages(
      'session-token',
      syncStore.getState(),
      SERVER_ID,
      parsed,
      'user-1',
      options,
      t,
    ),
  )
}

function requestPaths() {
  return mocks.apiRequestEffect.mock.calls.map((call) => call[0])
}

describe('parseSearchQuery', () => {
  const context = {
    scope: 'server' as const,
    serverId: SERVER_ID,
    channels: {
      'channel-a': textChannel('channel-a', 'general'),
      'channel-b': textChannel('channel-b', 'random'),
    },
    users: { 'user-1': alice, 'user-2': bob },
  }

  it('keeps plain input as free text', () => {
    expect(parseSearchQuery('hello world', context)).toEqual({
      query: 'hello world',
      hasAttachment: false,
      hasLink: false,
      terms: ['hello', 'world'],
    })
  })

  it('resolves from: to a user id', () => {
    expect(parseSearchQuery('from:alice', context)).toEqual({
      author: 'user-1',
      hasAttachment: false,
      hasLink: false,
      terms: [],
    })
  })

  it('accepts a leading @ in from:', () => {
    expect(parseSearchQuery('from:@bob', context).author).toBe('user-2')
  })

  it('keeps an unknown from: token as free text', () => {
    const parsed = parseSearchQuery('from:nobody', context)
    expect(parsed.author).toBeUndefined()
    expect(parsed.query).toBe('from:nobody')
  })

  it('resolves in:#channel on a server scope', () => {
    expect(parseSearchQuery('in:#general', context).channel).toBe('channel-a')
  })

  it('accepts in: without the hash', () => {
    expect(parseSearchQuery('in:random', context).channel).toBe('channel-b')
  })

  it('ignores in: on a channel scope', () => {
    const parsed = parseSearchQuery('in:#general', {
      ...context,
      scope: 'channel',
    })
    expect(parsed.channel).toBeUndefined()
    expect(parsed.query).toBe('in:#general')
  })

  it('reads has:file and has:attachment as attachment filters', () => {
    expect(parseSearchQuery('has:file', context).hasAttachment).toBe(true)
    expect(parseSearchQuery('has:attachment', context).hasAttachment).toBe(true)
  })

  it('reads has:link as a link filter', () => {
    expect(parseSearchQuery('has:link', context).hasLink).toBe(true)
  })

  it('keeps an unknown has: token as free text', () => {
    const parsed = parseSearchQuery('has:banana', context)
    expect(parsed.hasAttachment).toBe(false)
    expect(parsed.hasLink).toBe(false)
    expect(parsed.query).toBe('has:banana')
  })

  it('combines filters with the remaining free text', () => {
    expect(
      parseSearchQuery('from:alice in:#general has:link deploy failed', context),
    ).toEqual({
      query: 'deploy failed',
      author: 'user-1',
      channel: 'channel-a',
      hasAttachment: false,
      hasLink: true,
      terms: ['deploy', 'failed'],
    })
  })

  it('matches filter keys case-insensitively', () => {
    expect(parseSearchQuery('FROM:alice HAS:LINK', context)).toMatchObject({
      author: 'user-1',
      hasLink: true,
    })
  })

  it('clamps the free text to the API limit', () => {
    const parsed = parseSearchQuery('x'.repeat(80), context)
    expect(parsed.query).toHaveLength(64)
  })

  it('does not duplicate highlight terms', () => {
    expect(parseSearchQuery('hi Hi hi', context).terms).toEqual(['hi'])
  })
})

describe('hasSearchPredicate', () => {
  it('rejects a query made of filters that carry no predicate', () => {
    const parsed = parseSearchQuery('in:#general', {
      scope: 'server',
      serverId: SERVER_ID,
      channels: { 'channel-a': textChannel('channel-a', 'general') },
    })
    expect(hasSearchPredicate(parsed)).toBe(false)
  })

  it('accepts free text and every predicate filter', () => {
    const context = { scope: 'server' as const, users: { 'user-1': alice } }
    expect(hasSearchPredicate(parseSearchQuery('hi', context))).toBe(true)
    expect(hasSearchPredicate(parseSearchQuery('from:alice', context))).toBe(true)
    expect(hasSearchPredicate(parseSearchQuery('has:file', context))).toBe(true)
    expect(hasSearchPredicate(parseSearchQuery('has:link', context))).toBe(true)
  })
})

describe('oldestMessageId', () => {
  it('returns the smallest id of a page', () => {
    expect(
      oldestMessageId([
        message('m-3', 'channel-a'),
        message('m-1', 'channel-a'),
        message('m-2', 'channel-a'),
      ]),
    ).toBe('m-1')
  })

  it('returns nothing for an empty page', () => {
    expect(oldestMessageId([])).toBeUndefined()
  })
})

describe('searchServerMessages', () => {
  beforeEach(() => {
    syncStore.reset()
    seedServer()
    mocks.apiRequestEffect.mockReset()
  })

  it('sends a single server-wide request instead of one per channel', async () => {
    mocks.apiRequestEffect.mockReturnValue(
      Effect.succeed({ messages: [], users: [] }),
    )

    await run(parseSearchQuery('hello', { scope: 'server', serverId: SERVER_ID }))

    expect(requestPaths()).toEqual([`/servers/${SERVER_ID}/search`])
    expect(mocks.apiRequestEffect.mock.calls[0][2]).toEqual({
      method: 'POST',
      token: 'session-token',
      body: { include_users: true, query: 'hello', limit: 25 },
    })
  })

  it('forwards every parsed filter and the pagination cursor', async () => {
    mocks.apiRequestEffect.mockReturnValue(
      Effect.succeed({ messages: [], users: [] }),
    )
    const parsed = parseSearchQuery('from:alice in:#general has:file has:link oops', {
      scope: 'server',
      serverId: SERVER_ID,
      channels: { 'channel-a': textChannel('channel-a', 'general') },
      users: { 'user-1': alice },
    })

    await run(parsed, { limit: 10, before: 'm-9' })

    expect(mocks.apiRequestEffect.mock.calls[0][2]).toEqual({
      method: 'POST',
      token: 'session-token',
      body: {
        include_users: true,
        query: 'oops',
        author: 'user-1',
        channel: 'channel-a',
        has_attachment: true,
        has_link: true,
        limit: 10,
        before: 'm-9',
      },
    })
  })

  it('labels hits with the channel of the message and reports a full page', async () => {
    mocks.apiRequestEffect.mockReturnValue(
      Effect.succeed({
        messages: [message('m-2', 'channel-a'), message('m-1', 'channel-b')],
        users: [alice],
      }),
    )

    const result = await run(
      parseSearchQuery('hello', { scope: 'server', serverId: SERVER_ID }),
      { limit: 2 },
    )

    expect(result.hits).toEqual([
      { message: message('m-2', 'channel-a'), channelId: 'channel-a', channelLabel: 'general' },
      { message: message('m-1', 'channel-b'), channelId: 'channel-b', channelLabel: 'random' },
    ])
    expect(result.users).toEqual([alice])
    expect(result.hasMore).toBe(true)
  })

  it('reports no more pages for a partial page', async () => {
    mocks.apiRequestEffect.mockReturnValue(
      Effect.succeed({ messages: [message('m-1', 'channel-a')], users: [] }),
    )

    const result = await run(
      parseSearchQuery('hello', { scope: 'server', serverId: SERVER_ID }),
      { limit: 25 },
    )

    expect(result.hasMore).toBe(false)
  })

  it('skips the request when no predicate is left', async () => {
    const result = await run(
      parseSearchQuery('in:#general', {
        scope: 'server',
        serverId: SERVER_ID,
        channels: { 'channel-a': textChannel('channel-a', 'general') },
      }),
    )

    expect(mocks.apiRequestEffect).not.toHaveBeenCalled()
    expect(result).toEqual({ hits: [], users: [], hasMore: false })
  })

  it.each([404, 405])(
    'falls back to per-channel search when the server answers %i',
    async (status) => {
      const { ApiError } = await import('#/lib/api/client')
      mocks.apiRequestEffect.mockImplementation((path: string) => {
        if (path.startsWith('/servers/')) {
          return Effect.fail(new ApiError('Not found', status))
        }
        if (path === '/channels/channel-a/search') {
          return Effect.succeed({
            messages: [message('m-1', 'channel-a')],
            users: [alice],
          })
        }
        return Effect.succeed({ messages: [], users: [] })
      })

      const result = await run(
        parseSearchQuery('hello', { scope: 'server', serverId: SERVER_ID }),
      )

      expect(requestPaths()).toEqual([
        `/servers/${SERVER_ID}/search`,
        '/channels/channel-a/search',
        '/channels/channel-b/search',
      ])
      expect(result.hits.map((hit) => hit.channelId)).toEqual(['channel-a'])
      expect(result.hasMore).toBe(false)
    },
  )

  it('filters the per-channel fallback by author', async () => {
    const { ApiError } = await import('#/lib/api/client')
    mocks.apiRequestEffect.mockImplementation((path: string) => {
      if (path.startsWith('/servers/')) {
        return Effect.fail(new ApiError('Not found', 404))
      }
      return Effect.succeed({
        messages: [
          message(`m-1-${path}`, 'channel-a', 'user-1'),
          message(`m-2-${path}`, 'channel-a', 'user-2'),
        ],
        users: [],
      })
    })

    const result = await run(
      parseSearchQuery('from:bob', {
        scope: 'server',
        serverId: SERVER_ID,
        users: { 'user-2': bob },
      }),
    )

    expect(result.hits.map((hit) => hit.message.author)).toEqual([
      'user-2',
      'user-2',
    ])
  })

  it('propagates any other failure instead of fanning out', async () => {
    const { ApiError } = await import('#/lib/api/client')
    mocks.apiRequestEffect.mockReturnValue(
      Effect.fail(new ApiError('Forbidden', 403)),
    )

    await expect(
      run(parseSearchQuery('hello', { scope: 'server', serverId: SERVER_ID })),
    ).rejects.toMatchObject({ status: 403 })
    expect(requestPaths()).toEqual([`/servers/${SERVER_ID}/search`])
  })
})
