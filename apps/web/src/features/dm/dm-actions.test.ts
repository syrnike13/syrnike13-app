import type { Channel } from '@syrnike13/api-types'
import { Effect } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import { ApiNetworkError } from '#/lib/api/client'

import { openDirectMessageChannel } from './dm-actions'

describe('dm actions', () => {
  it('opens a direct message channel, stores it, selects DM context, and navigates', async () => {
    const channel = {
      _id: 'dm-1',
      channel_type: 'DirectMessage',
      active: true,
      recipients: ['current-user', 'target-user'],
    } as Channel

    const deps = {
      openDirectMessage: vi.fn(() => Effect.succeed(channel)),
      upsertChannel: vi.fn(),
      setSelectedServerId: vi.fn(),
    }
    const navigateToChannel = vi.fn(async () => {})

    await expect(
      Effect.runPromise(
        openDirectMessageChannel(
          'token-1',
          'target-user',
          navigateToChannel,
          deps,
        ),
      ),
    ).resolves.toBe(channel)

    expect(deps.openDirectMessage).toHaveBeenCalledWith(
      'token-1',
      'target-user',
    )
    expect(deps.upsertChannel).toHaveBeenCalledWith(channel)
    expect(deps.setSelectedServerId).toHaveBeenCalledWith(null)
    expect(navigateToChannel).toHaveBeenCalledWith('dm-1')
  })

  it('reports a failed open through the error sink and keeps failing', async () => {
    const notifyError = vi.fn()
    const deps = {
      openDirectMessage: vi.fn(() =>
        Effect.fail(new ApiNetworkError('offline')),
      ),
      upsertChannel: vi.fn(),
      setSelectedServerId: vi.fn(),
      notifyError,
    }
    const navigateToChannel = vi.fn(async () => {})

    await expect(
      Effect.runPromise(
        openDirectMessageChannel(
          'token-1',
          'target-user',
          navigateToChannel,
          deps,
        ),
      ),
    ).rejects.toBeInstanceOf(ApiNetworkError)

    // API failures show the localized fallback, never the developer message.
    expect(notifyError).toHaveBeenCalledTimes(1)
    const [message] = notifyError.mock.calls[0] ?? []
    expect(typeof message).toBe('string')
    expect(message).not.toBe('offline')
    expect(deps.upsertChannel).not.toHaveBeenCalled()
    expect(navigateToChannel).not.toHaveBeenCalled()
  })
})
