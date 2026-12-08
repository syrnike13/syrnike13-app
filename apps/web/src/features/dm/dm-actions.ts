import type { Channel } from '@syrnike13/api-types'
import { Effect } from 'effect'
import { toast } from 'sonner'

import { openDirectMessageEffect } from '#/features/api/users-api'
import { appTranslator } from '#/features/i18n/module-translator'
import { syncStore } from '#/features/sync/sync-store'
import { apiErrorMessage } from '#/lib/api/error-message'

type NavigateToDmChannel = (channelId: string) => Promise<void> | void

export type DmActionDeps = {
  openDirectMessage: typeof openDirectMessageEffect
  upsertChannel: (channel: Channel) => void
  setSelectedServerId: (serverId: string | null) => void
  /** Error-only feedback sink; defaults to the global toast. */
  notifyError?: (message: string) => void
}

const defaultDeps: DmActionDeps = {
  openDirectMessage: openDirectMessageEffect,
  upsertChannel: syncStore.upsertChannel,
  setSelectedServerId: syncStore.setSelectedServerId,
  notifyError: (message) => {
    toast.error(message)
  },
}

const openDirectMessageChannelEffect = Effect.fn('dm.openChannel')(
  function*(
    token: string,
    userId: string,
    navigateToChannel: NavigateToDmChannel,
    deps: DmActionDeps,
  ) {
    const action = Effect.gen(function*() {
      const channel = yield* deps.openDirectMessage(token, userId)
      yield* Effect.try({
        try: () => {
          deps.upsertChannel(channel)
          deps.setSelectedServerId(null)
        },
        catch: (cause) => cause,
      })
      yield* Effect.tryPromise({
        try: () => Promise.resolve(navigateToChannel(channel._id)),
        catch: (cause) => cause,
      })
      return channel
    })

    return yield* action.pipe(
      // The failure still propagates; callers only keep their dialog state.
      Effect.tapError((error) =>
        Effect.sync(() => {
          const notifyError =
            deps.notifyError ??
            ((message: string) => {
              toast.error(message)
            })
          notifyError(
            apiErrorMessage(error, appTranslator('users')('dmOpenError')),
          )
        }),
      ),
    )
  },
)

export function openDirectMessageChannel(
  token: string,
  userId: string,
  navigateToChannel: NavigateToDmChannel,
  deps: DmActionDeps = defaultDeps,
) {
  return openDirectMessageChannelEffect(
    token,
    userId,
    navigateToChannel,
    deps,
  )
}
