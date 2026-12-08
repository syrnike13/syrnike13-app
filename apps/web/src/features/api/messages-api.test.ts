import * as ApiSchema from '@syrnike13/api-types/effect-schema'
import { Effect } from 'effect'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  editChannelMessageEffect,
  searchChannelMessagesEffect,
  searchServerMessagesEffect,
  sendChannelMessage,
} from '#/features/api/messages-api'

const mocks = vi.hoisted(() => ({
  apiRequestEffect: vi.fn(),
}))

vi.mock('#/lib/api/client', () => ({
  apiRequestEffect: (...args: Parameters<typeof mocks.apiRequestEffect>) =>
    mocks.apiRequestEffect(...args),
}))

describe('messages api', () => {
  beforeEach(() => {
    mocks.apiRequestEffect.mockReset()
    mocks.apiRequestEffect.mockReturnValue(
      Effect.succeed({ _id: 'message-1' }),
    )
  })

  it('passes the composer nonce in the message body', async () => {
    await sendChannelMessage('session-token', 'channel-1', {
      nonce: 'composer-nonce',
      content: ' Message ',
    })

    expect(mocks.apiRequestEffect).toHaveBeenCalledWith(
      '/channels/channel-1/messages',
      ApiSchema.MessageSendMessageSend200,
      {
        method: 'POST',
        token: 'session-token',
        body: { nonce: 'composer-nonce', content: 'Message' },
      },
    )
  })

  it('sends only the set filters in a channel search body', async () => {
    mocks.apiRequestEffect.mockReturnValue(Effect.succeed([]))

    await Effect.runPromise(
      searchChannelMessagesEffect('session-token', 'channel-1', {
        query: 'hello',
        has_attachment: true,
        has_link: true,
        limit: 25,
        before: 'message-cursor',
      }),
    )

    expect(mocks.apiRequestEffect).toHaveBeenCalledWith(
      '/channels/channel-1/search',
      ApiSchema.MessageSearchSearch200,
      {
        method: 'POST',
        token: 'session-token',
        body: {
          include_users: true,
          query: 'hello',
          has_attachment: true,
          has_link: true,
          limit: 25,
          before: 'message-cursor',
        },
      },
    )
  })

  it('posts a server-wide search to the server endpoint', async () => {
    mocks.apiRequestEffect.mockReturnValue(Effect.succeed([]))

    await Effect.runPromise(
      searchServerMessagesEffect('session-token', 'server-1', {
        author: 'user-1',
        channel: 'channel-1',
        has_link: true,
      }),
    )

    expect(mocks.apiRequestEffect).toHaveBeenCalledWith(
      '/servers/server-1/search',
      ApiSchema.MessageSearchSearch200,
      {
        method: 'POST',
        token: 'session-token',
        body: {
          include_users: true,
          author: 'user-1',
          channel: 'channel-1',
          has_link: true,
        },
      },
    )
  })

  it('omits the content when an edit leaves no text', async () => {
    mocks.apiRequestEffect.mockReturnValue(Effect.succeed({ _id: 'message-1' }))

    await Effect.runPromise(
      editChannelMessageEffect('session-token', 'channel-1', 'message-1', '   '),
    )

    expect(mocks.apiRequestEffect).toHaveBeenCalledWith(
      '/channels/channel-1/messages/message-1',
      ApiSchema.MessageEditEdit200,
      { method: 'PATCH', token: 'session-token', body: {} },
    )
  })
})
